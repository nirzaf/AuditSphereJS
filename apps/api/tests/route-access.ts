/**
 * Who may reach each route, as reviewed for the hardening baseline. A route that declares one of the existing guards
 * takes its class from the guard. Every other route is listed here by controller, or by controller and handler, with
 * the reason it has no guard.
 */
export type AccessClass = 'staff-session' | 'internal-identity' | 'internal-engagement' | 'portal-session'
  | 'staff-or-portal' | 'portal-upload' | 'setup' | 'public';

export const CLASS_BY_GUARD: Record<string, AccessClass> = {
  StaffSessionGuard: 'staff-session',
  InternalIdentityGuard: 'internal-identity',
  InternalGuard: 'internal-engagement',
  DownloadGuard: 'staff-or-portal',
};

const access = (kind: AccessClass, reason: string) => ({ access: kind, reason });
const portal = access('portal-session', 'The service resolves the portal session cookie and client scope itself.');

export const UNGUARDED: Record<string, { access: AccessClass; reason: string }> = {
  'HealthController.health': access('public', 'Liveness probe; reports only the service name.'),
  'HealthController.ready': access('public', 'Readiness probe; reports dependency state only.'),
  'MetricsController.metricsEndpoint': access('public', 'Checks its own scrape bearer token and answers 404 when none is configured.'),
  'SystemController.version': access('public', 'Reports the service name and version.'),
  'IdentityController.config': access('public', 'The browser reads the identity provider settings before anyone signs in.'),
  'StaffRootController.home': access('public', 'Redirects to the UI entry and reads nothing.'),
  'StaffSignInController.landing': access('public', 'Reads any session itself and redirects to the entry or the refusal page.'),
  'StaffSignInController.signIn': access('public', 'Starts staff sign-in.'),
  'StaffSignInController.signInCallback': access('public', 'Microsoft sign-in return; verifies the one-time state cookie.'),
  'StaffSignInController.accessNotAssigned': access('public', 'Static refusal page.'),
  'TenantConsentCallbackController': access('public',
    'Microsoft consent returns; each checks the staff session and consent state itself and answers with a redirect or an empty refusal.'),
  'PortalAuthController.redeem': access('public', 'Exchanges a one-time invitation for a session; same origin only.'),
  'PortalAuthController.login': access('public', 'Exchanges portal credentials for a session; same origin only.'),
  'PortalAuthController.completePasswordReset': access('public', 'Spends a one-time reset token; same origin only.'),

  'StaffSignInController.staffSignOut': access('staff-session', 'Requires the session and XSRF token in code before revoking.'),
  'StaffSessionController': access('staff-session', 'Resolves the staff session in code; sign-out also requires the XSRF token.'),

  'PortalAuthController.me': access('portal-session', 'Allows a session that still has to set its first password.'),
  'PortalAuthController.firstPassword': access('portal-session', 'Allows the first-password state; same origin and CSRF.'),
  'PortalAuthController.logout': access('portal-session', 'Same origin, session and CSRF.'),
  'PortalProposalController': portal,
  'PortalPackageController': portal,
  'PortalFinanceController': portal,
  'PortalBrandingController': portal,
  'NativePortalJournalController': portal,
  'NativeManagementLetterPortalController': portal,
  'NativeRepresentationPortalUiController': portal,
  'NativeRepresentationScanPortalUiController': portal,
  'NativeSharedPbcPortalController': portal,
  'NativePbcTextDelegationController': portal,
  'NativePbcPdfPortalController': portal,

  'NativePbcPdfTransferController.chunk': access('portal-upload',
    'The portal session cookie is not sent to this path. Same origin, CSRF, the upload transport cookie and the upload capability.'),
  'DeliverableBundlesDownloadController.download': access('staff-or-portal',
    'A staff cookie is judged as staff only; otherwise the portal session and bundle grant.'),
  'InstallationSetupController': access('setup', 'Accepts the setup ticket or a staff session and checks the approved identity.'),
};

export function accessOf(route: { controller: string; handler: string; guards: string[] }): AccessClass {
  if (route.guards.length > 1) throw new Error('Unreviewed guard stack on ' + route.controller + '.' + route.handler);
  const [guard] = route.guards;
  const found = guard ? CLASS_BY_GUARD[guard]
    : (UNGUARDED[route.controller + '.' + route.handler] ?? UNGUARDED[route.controller])?.access;
  if (!found) throw new Error('Unclassified route handler ' + route.controller + '.' + route.handler);
  return found;
}
