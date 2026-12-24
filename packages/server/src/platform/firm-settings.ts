// The value of a business setting at a point in time (docs/parity D-P80).
import type { Prisma } from '../generated/prisma/client.js';
import { Decimal6 } from './decimal6.js';
import { settingsOf, type SettingCategory, type SettingKey, type SettingLevel } from './settings-catalogue.js';

type Client = { firmSettingRevision: Prisma.TransactionClient['firmSettingRevision'] };
type EngagementClient = Client & { engagement: Prisma.TransactionClient['engagement'] };
export type SettingScope = { serviceRoute?: string | null; engagementId?: string | null };
export type SettingOverrides = Readonly<Record<string, string>>;

export const FIRM_SCOPE = 'FIRM';
export const serviceScope = (route: string) => `SERVICE:${route}`;
export const engagementScope = (id: string) => `ENGAGEMENT:${id.toLowerCase()}`;
export const levelOf = (scopeKey: string) => scopeKey.split(':', 1)[0] as SettingLevel;
/** From narrow to wide. */
const scopeKeys = ({ serviceRoute, engagementId }: SettingScope) =>
  [...(engagementId ? [engagementScope(engagementId)] : []), ...(serviceRoute ? [serviceScope(serviceRoute)] : []), FIRM_SCOPE];

/** The newest approval of each scope that has started. A newer approval replaces one that is still waiting to start. */
export async function settingsInForce(client: Client, firmId: string, category: SettingCategory, at: Date, scopes?: readonly string[]) {
  const rows = await client.firmSettingRevision.findMany({
    where: { firmId, category, approvedAt: { lte: at }, effectiveFrom: { lte: at }, ...(scopes && { scopeKey: { in: [...scopes] } }) },
    orderBy: { version: 'desc' }, select: { scopeKey: true, overrides: true } });
  const found = new Map<string, SettingOverrides>();
  for (const row of rows) if (!found.has(row.scopeKey)) found.set(row.scopeKey, row.overrides as SettingOverrides);
  return found;
}

/** The narrowest scope that sets a value wins, then the recommended value. */
export function resolveSettings(category: SettingCategory, layers: readonly (SettingOverrides | undefined)[]): Record<string, string> {
  return Object.fromEntries(Object.entries(settingsOf(category)).map(([key, setting]) =>
    [key, layers.find(layer => layer && Object.hasOwn(layer, key))?.[key] ?? setting.standard]));
}

export async function settingsAt<C extends SettingCategory>(client: Client, firmId: string, category: C, at: Date, scope: SettingScope = {}): Promise<Record<SettingKey<C>, string>> {
  const keys = scopeKeys(scope), found = await settingsInForce(client, firmId, category, at, keys);
  return resolveSettings(category, keys.map(key => found.get(key))) as Record<SettingKey<C>, string>;
}

/** The same for one engagement: its own value, then its service, then the firm. */
export async function engagementSettingsAt<C extends SettingCategory>(client: EngagementClient, firmId: string, engagementId: string, category: C, at: Date) {
  const engagement = await client.engagement.findUnique({ where: { id: engagementId }, select: { serviceRoute: true } });
  return settingsAt(client, firmId, category, at, { engagementId, serviceRoute: engagement?.serviceRoute });
}

/**
 * Sign-in rules apply to a person before a firm is chosen, so the strictest value of the installation counts. For the
 * pause the strictest is the longest, for everything else the smallest.
 */
export async function securitySetting(client: Client, key: SettingKey<'SECURITY'>, at: Date): Promise<number> {
  const firms = await client.firmSettingRevision.findMany({ where: { category: 'SECURITY' }, distinct: ['firmId'], select: { firmId: true } });
  if (!firms.length) return Number(settingsOf('SECURITY')[key]!.standard);
  const values: number[] = [];
  for (const { firmId } of firms) values.push(Number((await settingsAt(client, firmId, 'SECURITY', at))[key]));
  return key === 'codePauseMinutes' ? Math.max(...values) : Math.min(...values);
}

export const percentSetting = (value: string) => Decimal6.from(value);
