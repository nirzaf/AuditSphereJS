/**
 * The reviewed lists of routes that no authentication guard protects. A change here is an access change: review it.
 */

/** Routes anyone may call. */
export const PUBLIC_HANDLERS = [
  'HealthController.health',
  'HealthController.ready',
  'IdentityController.config',
  'MetricsController.metricsEndpoint',
  'PortalAuthController.completePasswordReset',
  'PortalAuthController.login',
  'PortalAuthController.redeem',
  'StaffRootController.home',
  'StaffSignInController.accessNotAssigned',
  'StaffSignInController.landing',
  'StaffSignInController.signIn',
  'StaffSignInController.signInCallback',
  'SystemController.version',
  'TenantConsentCallbackController.callback',
  'TenantConsentCallbackController.identityCallback',
];

/**
 * Restricted routes whose handler or service makes the check itself. Each keeps an answer a guard would change; the
 * refusal suite proves none of them serves a caller it must refuse.
 */
export const SELF_CHECKED_HANDLERS = [
  'CommercialDocumentDownloadController.download',
  'DeliverableBundlesDownloadController.download',
  'InstallationSetupController.bootstrap',
  'InstallationSetupController.session',
  'NativeManagementLetterPortalController.ack',
  'NativeManagementLetterPortalController.binary',
  'NativeManagementLetterPortalController.comment',
  'NativeManagementLetterPortalController.list',
  'NativeManagementLetterPortalController.receipt',
  'NativePbcPdfTransferController.chunk',
  'NativePbcTextDelegationController.recover',
  'NativePortalJournalController.detail',
  'NativePortalJournalController.queue',
  'NativePortalJournalController.receipt',
  'NativeRepresentationPortalUiController.ack',
  'NativeRepresentationPortalUiController.download',
  'NativeRepresentationPortalUiController.list',
  'NativeRepresentationScanPortalUiController.state',
  'NativeRepresentationScanPortalUiController.upload',
  'NativeSharedPbcPortalController.detail',
  'NativeSharedPbcPortalController.history',
  'NativeSharedPbcPortalController.receipt',
  'PortalAuthController.firstPassword',
  'PortalAuthController.logout',
  'PortalAuthController.me',
  'PortalAuthController.secondStep',
  'PortalBrandingController.branding',
  'PortalBrandingController.logo',
  'PortalFinanceController.activity',
  'PortalFinanceController.consent',
  'PortalFinanceController.finance',
  'PortalFinanceController.receipts',
  'PortalFinanceController.terms',
  'PortalPackageController.workspace',
  'PortalProposalController.accept',
  'PortalProposalController.read',
  'StaffSessionController.session',
  'StaffSessionController.signOut',
  'StaffSignInController.confirmIdentity',
  'StaffSignInController.staffSignOut',
];
