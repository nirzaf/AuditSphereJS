import { arr, bool, Decoder, guid, instant, nat, nullable, obj, oneOf, str } from '../../core/decode';

const number: Decoder<string> = (value, path) => {
  if (typeof value !== 'string' || !/^\d{1,4}(\.\d{1,4})?$/.test(value)) throw new Error(`${path}: expected a number as text`);
  return value;
};
/** A map from setting to value. Unknown settings stay visible in the history under their own key. */
export const overrides: Decoder<Record<string, string>> = (value, path) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${path}: expected settings`);
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [str(60)(key, path), number(entry, `${path}.${key}`)]));
};
const level = oneOf('FIRM', 'SERVICE', 'ENGAGEMENT');
export const settingsView = obj({
  engagement: nullable(obj({ id: guid, name: str(1000), clientName: str(1000), serviceRoute: nullable(str(60)) })),
  services: arr(str(60), 20),
  categories: arr(obj({
    category: str(40), label: str(100), approver: oneOf('PARTNER', 'ADMINISTRATOR'), canApprove: bool, canApproveEngagement: bool,
    settings: arr(obj({ key: str(60), label: str(200), description: str(500), unit: str(60), kind: oneOf('percent', 'whole'), standard: number, min: number, max: number,
      levels: arr(level, 3), impact: str(500), reason: str(500) }), 100),
    scopes: arr(obj({ scopeKey: str(160), version: nat, overrides }), 30),
  }), 30),
  history: arr(obj({ id: guid, category: str(40), scopeKey: str(160), version: nat, overrides, reason: str(1000), effectiveFrom: instant, waiting: bool,
    approvedBy: str(400), approvedAt: instant }), 200),
  historyComplete: bool,
});
export type SettingsView = ReturnType<typeof settingsView>;
export type Category = SettingsView['categories'][number];
export type Setting = Category['settings'][number];
export type Revision = SettingsView['history'][number];
export type Change = { category: string; serviceRoute: string | null; engagementId: string | null; version: number; overrides: Record<string, string> };

const SERVICES: Record<string, string> = { AccountsPreparation: 'Accounts preparation', AgreedUponProcedures: 'Agreed-upon procedures',
  FinancialStatementAudit: 'Financial statement audit', InternalAudit: 'Internal audit' };
export const serviceName = (route: string) => SERVICES[route] ?? route;
export const placeName = (scopeKey: string, view: SettingsView) => scopeKey === 'FIRM' ? 'Whole firm'
  : scopeKey.startsWith('SERVICE:') ? serviceName(scopeKey.slice(8)) : view.engagement ? `${view.engagement.clientName}, ${view.engagement.name}` : 'One engagement';

/** From narrow to wide, as the server resolves them. */
export function layersOf(scopeKey: string, view: SettingsView): string[] {
  const route = view.engagement?.serviceRoute;
  return scopeKey.startsWith('ENGAGEMENT:') ? [scopeKey, ...(route ? [`SERVICE:${route}`] : []), 'FIRM'] : scopeKey === 'FIRM' ? ['FIRM'] : [scopeKey, 'FIRM'];
}
/** The value in force at a place, and where it comes from. */
export function inForce(category: Category, key: string, layers: readonly string[]): { value: string; from: string | null } {
  for (const layer of layers) {
    const value = category.scopes.find(scope => scope.scopeKey === layer)?.overrides[key];
    if (value !== undefined) return { value, from: layer };
  }
  return { value: category.settings.find(setting => setting.key === key)!.standard, from: null };
}

export const FILE_FORMAT = 'auditsphere-settings';
const settingsFile = obj({ format: oneOf(FILE_FORMAT), version: oneOf('1'), exportedAt: instant,
  sets: arr(obj({ category: str(40), scopeKey: str(160), overrides }), 200) });
/** Business settings only: the file holds no person, client, engagement, password or key. */
export function exportSettings(view: SettingsView, at: Date): string {
  const sets = view.categories.flatMap(({ category, scopes }) => scopes.filter(scope => !scope.scopeKey.startsWith('ENGAGEMENT:') && Object.keys(scope.overrides).length)
    .map(({ scopeKey, overrides }) => ({ category, scopeKey, overrides })));
  return JSON.stringify({ format: FILE_FORMAT, version: '1', exportedAt: at.toISOString(), sets }, null, 2) + '\n';
}
export type Difference = { place: string; label: string; before: string; after: string };
const text = (setting: Setting | undefined, value: string | undefined, scopeKey: string) => value === undefined ? scopeKey === 'FIRM' ? 'recommended value' : 'the wider value' : `${value} ${setting?.unit ?? ''}`.trim();
export function differences(category: Category, scopeKey: string, before: Record<string, string>, after: Record<string, string>, view: SettingsView): Difference[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => before[key] !== after[key]).map(key => {
    const setting = category.settings.find(item => item.key === key);
    return { place: `${category.label}, ${placeName(scopeKey, view)}`, label: setting?.label ?? key, before: text(setting, before[key], scopeKey), after: text(setting, after[key], scopeKey) };
  });
}
/** Reads an exported file and keeps the sets that this person may approve and that differ from what is in force. */
export function importSettings(source: string, view: SettingsView): { changes: Change[]; differences: Difference[]; skipped: string[] } {
  const file = settingsFile(JSON.parse(source), 'file'), result = { changes: [] as Change[], differences: [] as Difference[], skipped: [] as string[] };
  for (const set of file.sets) {
    const category = view.categories.find(item => item.category === set.category), scope = category?.scopes.find(item => item.scopeKey === set.scopeKey);
    if (!category || !scope || set.scopeKey.startsWith('ENGAGEMENT:')) { result.skipped.push(`${set.category}: this version does not know it.`); continue; }
    const found = differences(category, set.scopeKey, scope.overrides, set.overrides, view);
    if (!found.length) continue;
    if (!category.canApprove) { result.skipped.push(`${category.label}: another person approves it.`); continue; }
    result.changes.push({ category: set.category, ...target(set.scopeKey), version: scope.version, overrides: set.overrides });
    result.differences.push(...found);
  }
  return result;
}
export const target = (scopeKey: string) => ({ serviceRoute: scopeKey.startsWith('SERVICE:') ? scopeKey.slice(8) : null, engagementId: scopeKey.startsWith('ENGAGEMENT:') ? scopeKey.slice(11) : null });

/** Settings with a screen of their own, because they need more than a number: documents, lists, people or accounts. */
export const OTHER_SETTINGS: readonly { label: string; about: string; link: string; group: string }[] = [
  { group: 'Firm', label: 'Firm letterhead and logo', about: 'Name, address, contact details, colour, logo and standard texts of documents', link: '/app/practice/commercial-settings' },
  { group: 'Firm', label: 'Where client data is kept', about: 'Hosting place and provider named in engagement letters', link: '/app/practice/commercial-settings' },
  { group: 'Firm', label: 'Signing audit reports', about: 'Accepted certificate providers and signing Partners', link: '/app/practice/commercial-settings' },
  { group: 'Commercial', label: 'Pricing basis and limits', about: 'Lowest and highest fee, largest discount and validity of quotations, per currency', link: '/app/practice/commercial-settings' },
  { group: 'Commercial', label: 'Approval matrix', about: 'Who approves discounts and special payment terms', link: '/app/practice/commercial-settings' },
  { group: 'Audit', label: 'Audit program library', about: 'Audit programmes, procedures and templates', link: '/app/audit/library' },
  { group: 'Audit', label: 'Technical library', about: 'Reviewed firm procedures and guidance', link: '/app/library' },
  { group: 'Accounting', label: 'Currencies, exchange rates and policies', about: 'Currency policies, rates and their approval', link: '/app/accounting/currency-configuration' },
  { group: 'Accounting', label: 'Account mappings', about: 'How trial balance accounts map to statement lines', link: '/app/accounting/mappings' },
  { group: 'Work', label: 'Workflow templates', about: 'Task lists, order, evidence and due dates per service', link: '/app/practice/workflow-templates' },
  { group: 'Work', label: 'Reminder rules', about: 'When tasks remind people, and who is told', link: '/app/practice/reminder-rules' },
  { group: 'Work', label: 'Resources', about: 'Capacity, leave and planned hours per person', link: '/app/practice/resources' },
  { group: 'Finance', label: 'Charge-out rates', about: 'Hourly rates per role and activity', link: '/app/practice/rate-cards' },
  { group: 'Finance', label: 'VAT rate and ledger accounts of invoices', about: 'Tax, receivables, advances, income and write-offs by date', link: '/app/finance/invoice-accounting' },
  { group: 'Finance', label: 'Automatic fee invoice drafts', about: 'Whether advance and balance invoices are drafted automatically, and in whose name', link: '/app/finance/invoice-accounting' },
  { group: 'Finance', label: 'Practice reporting', about: 'Overhead and targets in practice reports', link: '/app/administration/practice-reporting' },
  { group: 'Finance', label: 'Firm periods and accounts', about: 'Financial years, periods and the chart of accounts of the firm', link: '/app/finance' },
  { group: 'People', label: 'Users and access', about: 'Roles, rights, end dates and client logins', link: '/app/administration/users' },
  { group: 'People', label: 'Staff grades', about: 'Who is Engagement Partner, manager or senior, and since when', link: '/app/administration/users' },
  { group: 'People', label: 'Quarterly access review', about: 'Confirming everybody’s rights', link: '/app/administration/access-review' },
  { group: 'People', label: 'Quality Partner’s list', about: 'Public-interest clients and quality reviews', link: '/app/quality-reviews' },
  { group: 'System', label: 'Microsoft 365', about: 'Tenant, SharePoint library, folders and consent', link: '/app/administration/microsoft365/tenant-connection' },
  { group: 'System', label: 'Operations', about: 'Queues, releases, restore checks and failed work', link: '/app/operations' },
];
