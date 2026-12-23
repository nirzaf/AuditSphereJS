/**
 * Service routes supported by the governed commercial letter workflow (source EngagementLetterTemplates,
 * STE 4.1.4). The letter template is derived from the approved route, so a caller never chooses one; a
 * route without a template resolves to null and letter generation fails closed. Headings are the draft
 * wording pending firm approval; the template identity is what lineage relies on.
 */
export type EngagementLetterTemplate = { id: string; serviceRoute: string; heading: string; entityScopeTemplate: string };

const byRoute: ReadonlyMap<string, EngagementLetterTemplate> = new Map([
  ['AccountsPreparation', { id: 'EL-COMPILATION-ISRS4410-v1', serviceRoute: 'AccountsPreparation', heading: 'Accounts preparation engagement — ISRS 4410', entityScopeTemplate: 'Preparation of the financial statements of {clientName} from its own records.' }],
  ['FinancialStatementAudit', { id: 'EL-STATUTORY-AUDIT-ISA210-v1', serviceRoute: 'FinancialStatementAudit', heading: 'Statutory audit engagement — ISA 210', entityScopeTemplate: 'Audit of the standalone financial statements of {clientName}.' }],
  ['InternalAudit', { id: 'EL-INTERNAL-AUDIT-v1', serviceRoute: 'InternalAudit', heading: 'Internal audit engagement — agreed service terms', entityScopeTemplate: 'Internal audit services for {clientName}.' }],
  ['AgreedUponProcedures', { id: 'EL-AUP-ISRS4400-v1', serviceRoute: 'AgreedUponProcedures', heading: 'Agreed-upon procedures engagement — ISRS 4400', entityScopeTemplate: 'Agreed-upon procedures for {clientName}.' }],
]);

/** The supported routes, ordered by route name (ordinal), as the source lists them. */
export const engagementLetterTemplates: readonly EngagementLetterTemplate[] =
  Object.freeze([...byRoute.values()].sort((a, b) => (a.serviceRoute < b.serviceRoute ? -1 : a.serviceRoute > b.serviceRoute ? 1 : 0)));

export const resolveEngagementLetterTemplate = (serviceRoute: string) => byRoute.get(serviceRoute) ?? null;

/** Safe discovery wording; additional entities are never inferred from a client's name. */
export const defaultEntityScope = (serviceRoute: string, clientName: string) =>
  resolveEngagementLetterTemplate(serviceRoute)?.entityScopeTemplate.replaceAll('{clientName}', clientName) ?? '';

/** True when a name already identifies a supported route by its route name, template ID or heading (case-insensitive). */
export const isSupportedServiceName = (name: string) => {
  const wanted = name.toLowerCase();
  return engagementLetterTemplates.some(route =>
    route.serviceRoute.toLowerCase() === wanted || route.id.toLowerCase() === wanted || route.heading.toLowerCase() === wanted);
};
