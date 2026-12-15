import 'dotenv/config';
import { Client } from 'pg';
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { schedulerRoleGrants } from '../src/platform/scheduler-role-grants.js';
const administrativeUrl = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL!;
const url = new URL(administrativeUrl);
if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.pathname !== '/auditsphere') throw new Error('This provisioner is restricted to the named local development database');
const client = new Client({ connectionString: administrativeUrl }); await client.connect();
const settings: Record<string, string> = { MIGRATION_DATABASE_URL: administrativeUrl };
try {
  for (const [role, variable] of [['auditsphere_api', 'DATABASE_URL'], ['auditsphere_worker', 'WORKER_DATABASE_URL'], ['auditsphere_report', 'REPORT_DATABASE_URL']] as const) {
    const existing = process.env[variable];
    const password = existing && new URL(existing).username === role ? new URL(existing).password : randomBytes(32).toString('hex');
    const found = await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role]);
    if (!found.rowCount) await client.query(`CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${password.replaceAll("'", "''")}'`);
    else await client.query(`ALTER ROLE ${role} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${password.replaceAll("'", "''")}'`);
    await client.query(`GRANT CONNECT ON DATABASE auditsphere TO ${role}`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
    const connection = new URL(administrativeUrl); connection.username = role; connection.password = password; settings[variable] = connection.toString();
  }
  await client.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC');
  // Grants are explicit per table on purpose: a new table is inaccessible until this list is
  // deliberately extended, so least privilege is not silently widened by a migration.
  await client.query('GRANT SELECT, INSERT, UPDATE, DELETE ON "Firm", "Client", "User", "Membership", "Engagement", "Document", "TbImport", "TbRow", "CommandReceipt" TO auditsphere_api');
  for (const grant of schedulerRoleGrants) await client.query(grant);
  await client.query('GRANT SELECT, INSERT ON "AuditEvent", "EngagementTransition" TO auditsphere_api');
  // API commands create durable operation intent in the same business transaction; workers
  // claim and transition it. Neither role can delete operation history.
  await client.query('GRANT SELECT, INSERT ON "background_operations" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "IdentitySessionRevocation" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "SecurityEvent" TO auditsphere_api, auditsphere_worker');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "CommercialProposal" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "RiskClearance", "EngagementLetterRecord", "EngagementInvoice", "InvoicePayment", "InvoiceReceipt", "InvoiceVoid", "InvoiceLedgerPosting", "InvoicePaymentLedgerPosting" TO auditsphere_api');
  await client.query('GRANT SELECT ON "CommercialProposal", "RiskClearance", "EngagementLetterRecord", "EngagementInvoice" TO auditsphere_report, auditsphere_worker');
  await client.query('GRANT SELECT ON "EngagementTransition" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "RoleGrant" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "PracticeAccount", "PracticePeriod", "PracticeJournal", "PracticeJournalLine" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "PracticeExpense", "PracticeExpenseSettlement" TO auditsphere_api');
  await client.query('GRANT SELECT ON "FirmRepository" TO auditsphere_api');
  await client.query('GRANT SELECT ON "FirmRepository" TO auditsphere_worker');
  await client.query('GRANT SELECT, INSERT ON "PracticeExpenseReceipt" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "PracticeExpenseReceiptUploadSession" TO auditsphere_api');
  await client.query('GRANT SELECT, UPDATE ON "PracticeExpenseReceiptUploadSession" TO auditsphere_worker');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "PracticeRateCard", "PracticeStaffGradeAssignment" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "PracticeTimeEntry" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "Notification" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "OutboundMessage" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "DeliveryAttempt" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "OutboundMessageAction" TO auditsphere_api');
  await client.query('GRANT SELECT, UPDATE ON "OutboundMessage" TO auditsphere_worker');
  await client.query('GRANT SELECT, INSERT ON "DeliveryAttempt" TO auditsphere_worker');
  await client.query('GRANT SELECT, INSERT ON "FirmPostingPolicy" TO auditsphere_api');
  await client.query('GRANT SELECT ON "FirmPostingPolicy" TO auditsphere_report');
  await client.query('GRANT SELECT ON "PracticeAccount", "PracticePeriod", "PracticeJournal", "PracticeJournalLine" TO auditsphere_report');
  await client.query('GRANT SELECT ON "AuditChainHead", "AuditChainRecord", "AuditEvent" TO auditsphere_api, auditsphere_worker, auditsphere_report');
  await client.query('GRANT SELECT ON "RoleGrant" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT ON "BalancePublication", "PublishedBalanceRow" TO auditsphere_api');
  await client.query('GRANT SELECT ON "BalancePublication", "PublishedBalanceRow" TO auditsphere_report');
  await client.query('GRANT SELECT ON "BalancePublication", "PublishedBalanceRow" TO auditsphere_worker');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "ClientRepository" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "DocumentVersion" TO auditsphere_api');
  await client.query('GRANT SELECT ON "ClientRepository", "DocumentVersion" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "ClientRepository", "DocumentVersion" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "DocumentTemplate", "FirmApprovedAsset" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "DocumentTemplateVersion", "DocumentTemplateApproval", "DocumentTemplateActivation", "DocumentTemplateVersionAsset", "FirmApprovedAssetApproval" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "FirmApprovedAssetVersion" TO auditsphere_api');
  await client.query('GRANT SELECT ON "FirmApprovedAsset" TO auditsphere_worker');
  await client.query('GRANT SELECT, UPDATE ON "FirmApprovedAssetVersion" TO auditsphere_worker');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "TaxonomyVersion", "TaxonomyLine" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "MappingApproval" TO auditsphere_api');
  await client.query('GRANT SELECT ON "TaxonomyVersion", "TaxonomyLine", "MappingApproval" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "TaxonomyVersion", "TaxonomyLine", "MappingApproval" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "MaterialityAssessment" TO auditsphere_api');
  await client.query('GRANT SELECT ON "MaterialityAssessment" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "MaterialityAssessment" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT ON "RiskItem", "RiskBandAssessment", "RiskPartnerClearance", "RiskOwnerAssignment" TO auditsphere_api');
  await client.query('GRANT SELECT ON "RiskItem", "RiskBandAssessment", "RiskPartnerClearance", "RiskOwnerAssignment" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "RiskItem", "RiskBandAssessment", "RiskPartnerClearance", "RiskOwnerAssignment" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "StoredObject" TO auditsphere_api');
  await client.query('GRANT SELECT, UPDATE ON "StoredObject" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "StoredObject" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "MappingMemoryEntry" TO auditsphere_api');
  await client.query('GRANT SELECT ON "MappingMemoryEntry" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "MappingMemoryEntry" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "ReviewNote" TO auditsphere_api');
  await client.query('GRANT SELECT ON "ReviewNote" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "ReviewNote" TO auditsphere_report');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "AdjustmentJournal", "AdjustmentJournalLine" TO auditsphere_api');
  await client.query('GRANT SELECT ON "AdjustmentJournal", "AdjustmentJournalLine" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "AdjustmentJournal", "AdjustmentJournalLine" TO auditsphere_report');
  await client.query('GRANT SELECT ON "Firm", "Client", "Document", "TbImport", "TbRow" TO auditsphere_worker');
  await client.query('GRANT UPDATE ON "TbImport" TO auditsphere_worker');
  await client.query('GRANT INSERT, UPDATE, DELETE ON "TbRow" TO auditsphere_worker');
  await client.query('GRANT INSERT ON "TbImportRowError" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "Firm", "Client", "Engagement", "TbImport", "TbRow" TO auditsphere_report');
  // Tables added after the original grant list. Privileges follow the operations the services
  // issue today: append-only records get SELECT and INSERT, versioned state also gets UPDATE.
  await client.query('GRANT SELECT, INSERT, UPDATE ON "operation_requests" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "DocumentUploadSession", "DocumentLink" TO auditsphere_api');
  await client.query('GRANT SELECT, UPDATE ON "DocumentUploadSession" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "Engagement" TO auditsphere_worker');
  await client.query('GRANT SELECT ON "TbImportRowError" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "MaterialityInvalidation" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "Lead", "AcceptanceCase" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientContact" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "EngagementInvoiceLine" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "InvoiceNumberSequence" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "PracticeTimeEntryCorrection" TO auditsphere_api');
  await client.query('GRANT SELECT, UPDATE ON "PortalUser" TO auditsphere_api');
  await client.query('GRANT SELECT ON "PortalMembership" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "PortalCredentialToken", "PortalSession" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "StaffSession" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "UserProfile" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "EngagementCreation" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientLifecycleEvent" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientContactCreation" TO auditsphere_api');
  await client.query('GRANT UPDATE ("clientPrimary") ON "ClientContact" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientContactRouting" TO auditsphere_api');
  await client.query('GRANT UPDATE ("isPrimaryForPurpose", "revokedAt", "revokedBy", "revocationReason") ON "ClientContactRouting" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientRelationship" TO auditsphere_api');
  await client.query('GRANT UPDATE ("revokedAt", "revokedBy", "revocationReason") ON "ClientRelationship" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "LeadActivity" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "UnlistedServiceRouteRequest", "UnlistedServiceRouteDecision" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "Opportunity" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "AcceptanceQuestionEvidence", "ClientAcceptanceResponse", "ClientAcceptanceDecision", "AssessmentCommandReceipt", "AcceptanceScoringRuleSetRevision", "AcceptanceScoringRuleSetDecision", "ClientWorkspace" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ON "ClientAcceptanceClearance" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ("status", "approvedByUserId", "approvedAt", "approvalReason") ON "FirmPricingPolicy" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "FirmCommercialProfile" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ("active") ON "CommercialApprovalRule" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ("status", "approvedByUserId", "approvedAt") ON "RateCardVersion" TO auditsphere_api');
  await client.query('GRANT UPDATE ("stage", "expectedFee", "currency", "practiceClientId") ON "Opportunity" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ("status", "fee", "approvedByUserId", "approvedAt", "practiceClientId", "sentAt", "sentOfferSha256", "responseAt", "responseReason", "responseOfferSha256", "respondentName", "respondentEmail", "responseEvidenceReference", "responseChannel") ON "OpportunityProposal" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT, UPDATE ("status", "approvedAt", "validUntil") ON "QuotationVersion" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "QuotationApproval", "QuotationApprovalRevocation" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "CommercialDocument" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "CommercialNotification", "ProposalResponseRecord" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "EngagementActivation" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "EngagementDirectory", "EngagementDirectoryCategory" TO auditsphere_api');
  await client.query('GRANT SELECT ON "EngagementHold" TO auditsphere_api');
  await client.query('GRANT UPDATE ("state", "activatedEngagementId", "updatedAt") ON "ClientPortalIntent" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientConversion", "ClientPortalIntent" TO auditsphere_api');
  // Fee agreements: the agreed terms are written once; only the engagement is linked later. A milestone changes only
  // to record its invoice and, once fully paid, its receipt (the migration 202612150010 guard keeps both immutable).
  await client.query('GRANT SELECT, INSERT ON "EngagementFeeAgreement", "FeeMilestone" TO auditsphere_api');
  await client.query('GRANT UPDATE ("engagementId") ON "EngagementFeeAgreement" TO auditsphere_api');
  await client.query('GRANT UPDATE ("state", "invoiceId", "receiptId", "paidAt") ON "FeeMilestone" TO auditsphere_api');
  // Billing (migration 202612150014): records are append-only apart from the profile's single approval, an invoice's
  // forward status and a reversal's single review.
  await client.query('GRANT SELECT, INSERT ON "FirmFinanceProfile", "BillingAccount", "BillingInvoice", "BillingInvoiceLine", "BillingSourceAllocation", "BillingReceipt", "BillingReceiptAllocation", "BillingCreditNote", "BillingReceiptAllocationReversal", "BillingCommandReceipt" TO auditsphere_api');
  await client.query('GRANT UPDATE ("approved", "approvedByUserId", "approvedAt", "approvedDraftRevision", "approvedDraftBasisSha256") ON "FirmFinanceProfile" TO auditsphere_api');
  await client.query('GRANT UPDATE ("status", "approvedByUserId", "approvedAt", "postedAt", "sentAt") ON "BillingInvoice" TO auditsphere_api');
  await client.query('GRANT UPDATE ("status", "reviewedByUserId", "reviewedAt", "reviewReason") ON "BillingReceiptAllocationReversal" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "SignatureSpecimen", "FirmSealSpecimen" TO auditsphere_api');
  await client.query('GRANT UPDATE ("revokedAt") ON "SignatureSpecimen" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "CorrespondenceDispatchRecord", "EngagementLetterAuthorization", "EngagementLetterAcceptance", "EngagementLetterSignedPdf", "EngagementLetterSignedPdfVerification" TO auditsphere_api');
  await client.query('GRANT UPDATE ("name", "email", "contactRole", "phone", "title", "signatoryAuthority", "approvedScope", "validFrom", "validTo", "isActive") ON "ClientContact" TO auditsphere_api');
  await client.query('GRANT SELECT, INSERT ON "ClientMaintenanceReceipt", "ClientOffboardingRecord" TO auditsphere_api');
  let environment = readFileSync('.env', 'utf8');
  for (const [key, value] of Object.entries(settings)) {
    const pattern = new RegExp(`^${key}=.*$`, 'm');
    environment = pattern.test(environment) ? environment.replace(pattern, () => `${key}=${value}`) : `${environment.trimEnd()}\n${key}=${value}\n`;
  }
  writeFileSync('.env', environment);
  console.log('Local API, worker and read-only report roles provisioned. Credentials saved only in ignored .env.');
} finally { await client.end(); }
