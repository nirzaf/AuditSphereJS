/** What an administrator reads when the everyday database login tries to change the Microsoft 365 setup. */
export const SETUP_LOGIN_MESSAGE = 'Nothing was changed. The Microsoft 365 setup can only be changed while the operator has opened setup on the server. Ask your operator to open it.';

/** Only the login `auditsphere_setup` may write the setup (docs/decisions/D33), so PostgreSQL refuses it for the API's own login. */
export function isSetupLoginRefusal(error: unknown): boolean {
  type Cause = { originalCode?: unknown; originalMessage?: unknown };
  const { cause, meta } = (error ?? {}) as { cause?: Cause; meta?: { driverAdapterError?: { cause?: Cause } } };
  const refusal = meta?.driverAdapterError?.cause ?? cause;
  return refusal?.originalCode === '42501' && /^permission denied for table "?M365(?:SetupDraft|SetupSession|AdministratorBootstrap|TenantConsentAttempt|TenantCapabilityVerification|IntegrationVerificationEvidence|ConnectionRevision|FirmWorkspaceConfiguration|FolderTemplateVersion|AdministrationEvent|ArchiveLibrary)\b/.test(String(refusal.originalMessage));
}
