/**
 * The source AutomaticFeeInvoices policy (Enabled, FinanceUserId, ApprovingAdministratorId; docs/parity D-P16 and D-P22),
 * off by default. When switched on it names the one firm the worker drafts for, the firm-wide finance manager whose
 * authority drafts the invoices, and the different firm-wide Partner who approves that standing authority. A policy
 * that is switched on without all three, or with one person in both roles, refuses to start, as the source's worker does.
 */
export type FeeInvoiceAutomationPolicy =
  | { enabled: false }
  | { enabled: true; firmId: string; financeUserId: string; approverUserId: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function feeInvoiceAutomationPolicy(env: Record<string, string | undefined> = process.env): FeeInvoiceAutomationPolicy {
  const flag = env.AUTOMATIC_FEE_INVOICES_ENABLED ?? 'false';
  if (flag !== 'true' && flag !== 'false') throw new Error('AUTOMATIC_FEE_INVOICES_ENABLED must be true or false');
  if (flag === 'false') return { enabled: false };
  const firmId = env.AUTOMATIC_FEE_INVOICES_FIRM_ID ?? '';
  const financeUserId = env.AUTOMATIC_FEE_INVOICES_FINANCE_USER_ID ?? '';
  const approverUserId = env.AUTOMATIC_FEE_INVOICES_APPROVER_USER_ID ?? '';
  if (![firmId, financeUserId, approverUserId].every(value => UUID.test(value)) || financeUserId.toLowerCase() === approverUserId.toLowerCase())
    throw new Error('Automatic fee invoice drafts require explicit firm, finance and approving Partner identities');
  return { enabled: true, firmId: firmId.toLowerCase(), financeUserId: financeUserId.toLowerCase(), approverUserId: approverUserId.toLowerCase() };
}
