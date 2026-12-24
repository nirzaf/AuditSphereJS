// The settings centre: who may read and approve business settings, and their history (docs/parity D-P80).
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { firmAdministrator, hasCapability } from '../../platform/authorization.js';
import { AccountingDate, CLOCK } from '../../platform/clock.js';
import type { Clock } from '../../platform/clock.js';
import { DATABASE } from '../../platform/data.module.js';
import type { Database } from '../../platform/data.module.js';
import { Decimal6 } from '../../platform/decimal6.js';
import { engagementScope, FIRM_SCOPE, levelOf, resolveSettings, serviceScope, type SettingOverrides } from '../../platform/firm-settings.js';
import { SETTING_CATEGORIES, SETTINGS, settingPairs, settingsOf, settingText, type SettingApprover, type SettingCategory, type SettingLevel } from '../../platform/settings-catalogue.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';
import { firmPartnerAuthority } from '../../platform/ui-scope.js';
import { partnerAssignmentAt } from './partner-authority.js';

type Tx = Prisma.TransactionClient;
/** The services a firm offers (R23-D03). */
export const SETTING_SERVICES = ['AccountsPreparation', 'AgreedUponProcedures', 'FinancialStatementAudit', 'InternalAudit'] as const;
const HISTORY = 200, OPEN_STATES = { notIn: ['COMPLIANCE_COUNTDOWN', 'ARCHIVED_READ_ONLY'] };

const change = z.strictObject({
  category: z.enum(SETTING_CATEGORIES as [SettingCategory, ...SettingCategory[]]),
  serviceRoute: z.enum(SETTING_SERVICES).nullable(), engagementId: z.uuid().toLowerCase().nullable(),
  version: z.number().int().nonnegative(), overrides: z.record(z.string().max(60), z.string().max(10)),
}).refine(value => !value.serviceRoute || !value.engagementId);
const approval = z.strictObject({ changes: z.array(change).min(1).max(20), effectiveFrom: z.iso.date().nullable(),
  reason: z.string().trim().min(5).max(1000), approved: z.literal(true) });

const invalid = (message: string) => new UiError(400, 'request.invalid', message);
const scopeKeyOf = ({ serviceRoute, engagementId }: { serviceRoute: string | null; engagementId: string | null }) =>
  engagementId ? engagementScope(engagementId) : serviceRoute ? serviceScope(serviceRoute) : FIRM_SCOPE;

/** Every value within its limits, at a level where it may be set. Canonical text, so that equal values compare equal. */
function checkedOverrides(category: SettingCategory, level: SettingLevel, overrides: SettingOverrides): Record<string, string> {
  const known = settingsOf(category), checked: Record<string, string> = {};
  for (const key of Object.keys(known)) {
    const text = overrides[key], setting = known[key]!;
    if (text === undefined) continue;
    if (!setting.levels.includes(level)) throw invalid(`${setting.label} is set for the whole firm only.`);
    if (!settingText(setting).test(text)) throw invalid(`${setting.label}: enter a number${setting.kind === 'percent' ? ' with at most four decimals' : ' without decimals'}.`);
    const value = Decimal6.from(text);
    if (value.compare(Decimal6.from(setting.min)) < 0 || value.compare(Decimal6.from(setting.max)) > 0)
      throw invalid(`${setting.label} must be from ${setting.min} to ${setting.max} ${setting.unit}. The requirements do not allow more.`);
    checked[key] = setting.kind === 'percent' ? text.replace(/^0+(?=\d)/, '').replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : String(Number(text));
  }
  if (Object.keys(checked).length !== Object.keys(overrides).length) throw invalid('This version does not know one of the settings.');
  return checked;
}

/** The lowest value of a range never passes the highest one, whichever scope sets them. */
function checkPairs(category: SettingCategory, values: Record<string, string>, place: string) {
  for (const [low, high] of settingPairs(category)) if (Decimal6.from(values[low]!).compare(Decimal6.from(values[high]!)) > 0)
    throw invalid(`${settingsOf(category)[low]!.label} would be above the highest value${place}. Change both.`);
}

@Injectable()
export class FirmSettingsService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** The list of settings, the values in force and the history of the firm, its services and, if asked, one engagement. */
  async read(actor: StaffSessionActor, engagementInput?: unknown) {
    const engagementId = engagementInput === undefined ? null : z.uuid().toLowerCase().safeParse(engagementInput).data;
    if (engagementId === undefined) throw invalid('Choose an engagement.');
    return this.database.$transaction(async tx => {
      const now = this.clock.now(), rights = await this.rights(actor, tx, now);
      const engagement = engagementId ? await this.engagement(actor, tx, engagementId, now) : null;
      if (!engagement && !rights.PARTNER && !rights.ADMINISTRATOR) throw new UiError(403, 'scope.denied', 'Only firm-wide Partners and administrators open the settings.');
      const scopes = [FIRM_SCOPE, ...SETTING_SERVICES.map(serviceScope), ...(engagement ? [engagementScope(engagement.id)] : [])];
      const rows = await tx.firmSettingRevision.findMany({ where: { firmId: actor.firmId, scopeKey: { in: scopes } }, orderBy: [{ approvedAt: 'desc' }, { version: 'desc' }],
        include: { approver: { select: { displayName: true, email: true } } } });
      const inForce = (category: string, scopeKey: string) => {
        const row = rows.filter(item => item.category === category && item.scopeKey === scopeKey && item.effectiveFrom <= now).sort((a, b) => b.version - a.version)[0];
        return (row?.overrides ?? {}) as SettingOverrides;
      };
      return {
        engagement: engagement && { id: engagement.id, name: engagement.name, clientName: engagement.client.name, serviceRoute: engagement.serviceRoute },
        services: [...SETTING_SERVICES],
        categories: SETTING_CATEGORIES.map(category => ({
          category, label: SETTINGS[category].label, approver: SETTINGS[category].approver,
          canApprove: rights[SETTINGS[category].approver], canApproveEngagement: !!engagement?.partner && SETTINGS[category].approver === 'PARTNER',
          settings: Object.entries(settingsOf(category)).map(([key, { levels, ...setting }]) => ({ key, ...setting, levels: [...levels] })),
          scopes: scopes.map(scopeKey => ({ scopeKey, version: Math.max(0, ...rows.filter(row => row.category === category && row.scopeKey === scopeKey).map(row => row.version)),
            overrides: inForce(category, scopeKey) })),
        })),
        history: rows.slice(0, HISTORY).map(row => ({ id: row.id, category: row.category, scopeKey: row.scopeKey, version: row.version, overrides: row.overrides as SettingOverrides,
          reason: row.reason, effectiveFrom: row.effectiveFrom.toISOString(), waiting: row.effectiveFrom > now, approvedBy: row.approver.displayName ?? row.approver.email, approvedAt: row.approvedAt.toISOString() })),
        historyComplete: rows.length <= HISTORY,
      };
    }, { isolationLevel: 'RepeatableRead' });
  }

  /** Approves complete sets of changed values. The same command edits, restores the recommended values, goes back to an earlier version and imports. */
  async approve(actor: StaffSessionActor, input: unknown) {
    const parsed = approval.safeParse(input);
    if (!parsed.success) throw invalid('Review the values, the start date and the reason.');
    const { changes, effectiveFrom, reason } = parsed.data;
    if (new Set(changes.map(item => `${item.category} ${scopeKeyOf(item)}`)).size !== changes.length) throw invalid('Each set of settings can be changed once.');
    return this.database.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${actor.firmId}::uuid FOR UPDATE`;
      const now = this.clock.now(), rights = await this.rights(actor, tx, now), today = AccountingDate.fromDohaInstant(now);
      const start = effectiveFrom === null ? null : AccountingDate.fromISO(effectiveFrom);
      if (start?.isBefore(today)) throw invalid('Settings cannot start in the past.');
      const from = start?.isAfter(today) ? start.startOfDohaDay() : now, saved: { category: SettingCategory; scopeKey: string; version: number }[] = [];
      for (const item of changes) {
        const { category } = item, scopeKey = scopeKeyOf(item), level = levelOf(scopeKey);
        await this.requireApprover(actor, tx, item, rights, now);
        const overrides = checkedOverrides(category, level, item.overrides);
        const rows = await tx.firmSettingRevision.findMany({ where: { firmId: actor.firmId, category }, orderBy: { version: 'desc' }, select: { scopeKey: true, version: true, overrides: true, effectiveFrom: true } });
        const latest = rows.find(row => row.scopeKey === scopeKey);
        if ((latest?.version ?? 0) !== item.version) throw new UiError(409, 'revision.stale', 'These settings changed. Review them again.');
        await this.checkOtherScopes(tx, category, scopeKey, overrides, rows);
        if (latest && latest.effectiveFrom <= now && start === null && JSON.stringify(latest.overrides) === JSON.stringify(overrides)) { saved.push({ category, scopeKey, version: item.version }); continue; }
        const created = await tx.firmSettingRevision.create({ data: { id: randomUUID(), firmId: actor.firmId, category, scopeKey, version: item.version + 1, overrides, effectiveFrom: from,
          reason, approvedBy: actor.userId, approvedAt: now } });
        const detail = { firmId: actor.firmId, firmSettingRevisionId: created.id, category, scopeKey, version: created.version };
        await recordSecurityEvent(tx, { actorId: actor.userId, action: 'FIRM_SETTINGS_APPROVED', detail });
        if (item.engagementId) await tx.auditEvent.create({ data: { engagementId: item.engagementId, actorId: actor.userId, action: 'ENGAGEMENT_SETTINGS_APPROVED', payload: detail } });
        saved.push({ category, scopeKey, version: created.version });
      }
      return { saved };
    });
  }

  /** Ranges must also work together with what the other scopes set now. */
  private async checkOtherScopes(tx: Tx, category: SettingCategory, scopeKey: string, overrides: SettingOverrides, rows: readonly { scopeKey: string; overrides: unknown }[]) {
    if (!settingPairs(category).length) return;
    const newest = new Map<string, SettingOverrides>();
    for (const row of rows) if (!newest.has(row.scopeKey)) newest.set(row.scopeKey, row.overrides as SettingOverrides);
    newest.set(scopeKey, overrides);
    const firm = newest.get(FIRM_SCOPE), engagementIds = [...newest.keys()].filter(key => levelOf(key) === 'ENGAGEMENT').map(key => key.slice('ENGAGEMENT:'.length));
    const engagements = await tx.engagement.findMany({ where: { id: { in: engagementIds }, ...(levelOf(scopeKey) === 'ENGAGEMENT' ? {} : { state: OPEN_STATES }) }, select: { id: true, name: true, serviceRoute: true } });
    checkPairs(category, resolveSettings(category, [firm]), '');
    for (const route of SETTING_SERVICES) checkPairs(category, resolveSettings(category, [newest.get(serviceScope(route)), firm]), ` for the service ${route}`);
    for (const { id, name, serviceRoute } of engagements)
      checkPairs(category, resolveSettings(category, [newest.get(engagementScope(id)), serviceRoute ? newest.get(serviceScope(serviceRoute)) : undefined, firm]), ` for the engagement ${name}`);
  }

  private async rights(actor: StaffSessionActor, tx: Tx, now: Date): Promise<Record<SettingApprover, boolean>> {
    return { PARTNER: await firmPartnerAuthority(actor, true, now, tx), ADMINISTRATOR: await firmAdministrator(actor, tx) };
  }

  private async engagement(actor: StaffSessionActor, tx: Tx, id: string, now: Date) {
    const engagement = await tx.engagement.findFirst({ where: { id, firmId: actor.firmId }, select: { id: true, name: true, clientId: true, state: true, serviceRoute: true, client: { select: { name: true } } } });
    const scope = engagement && { firmId: actor.firmId, clientId: engagement.clientId, engagementId: id };
    if (!scope || !await hasCapability(tx, actor.userId, 'ENGAGEMENT_READ', scope)) throw new UiError(403, 'scope.denied', 'This engagement is not available to you.');
    const open = !['COMPLIANCE_COUNTDOWN', 'ARCHIVED_READ_ONLY'].includes(engagement.state);
    return { ...engagement, partner: open && !!await partnerAssignmentAt(tx, scope, actor.userId, now), open };
  }

  /** The firm and its services: the approver of the category. One engagement: its Engagement Partner, while the file is open. */
  private async requireApprover(actor: StaffSessionActor, tx: Tx, item: z.infer<typeof change>, rights: Record<SettingApprover, boolean>, now: Date) {
    const { approver, label } = SETTINGS[item.category];
    if (item.engagementId) {
      const engagement = await this.engagement(actor, tx, item.engagementId, now);
      if (!engagement.open) throw new UiError(400, 'state.conflict', 'The report was released. Its settings can no longer change.');
      if (!engagement.partner || approver !== 'PARTNER') throw new UiError(403, 'scope.denied', 'Only the Engagement Partner approves settings of one engagement.');
    } else if (!rights[approver])
      throw new UiError(403, 'scope.denied', approver === 'PARTNER' ? `Only a firm-wide Partner approves: ${label}.` : `Only a firm-wide administrator approves: ${label}.`);
  }
}
