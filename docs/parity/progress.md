# Parity progress log

Append-only. Newest last. Each entry names the commit, what changed, and how it was checked.

## 2026-12-14
- `147af9e` F01: acceptance review completeness and independence fixed (`docs/evidence/F01/handoff.md`).
- Parity register `docs/parity/README.md` and generated source inventory `docs/parity/source/` (AuditSphere 693fb4d6: 108 routes, 859 operations, 1,711 schemas).
- `9179f2c` U1: source Angular UI ported unchanged as `apps/ui` (builds in the Bun workspace; `bun run test:ui` 2276/2281, five failures are a source-side spec gap in `features/accounting/presentation.spec.ts`).
- U1: server-side UI cookie session (D-P2). `StaffSession` table (token digest only), `User.displayName`, `/auth/sign-in` for the development identity with same-origin return URLs, `/api/ui/session` and `/api/ui/sign-out` in the source wire shape, `StaffSessionGuard` (session-bound XSRF on unsafe methods, revocation via `IdentitySessionRevocation`, firm from current grants), `UiErrorFilter` keeping `{ code, message }` for `/api/ui`. Checked by `apps/api/tests/staff-ui-session.integration.ts`. Microsoft sign-in answers 503 until the server-side OIDC flow is ported.
- U1: portfolio landing and menu availability. `/api/ui/workspace-availability` (destinations limited to ported, readable areas; tasks, reviews and templates `not_enabled`; `validForMs` capped by the earliest expiring grant), `/api/ui/portfolio/workspace` and `/api/ui/portfolio/export` (formula-safe CSV, 1,000-client limit) in the source wire shape. Visibility is membership plus a current `ENGAGEMENT_READ` grant inside the session firm. Checked by `apps/api/tests/portfolio-ui.integration.ts` and live through the UI proxy, where the UI's own `decodePortfolioWorkspace` accepts the response.
- U1/C04/C07: client workspace `/api/ui/clients/{id}`, engagement workspace `/api/ui/engagements/{id}` and `/api/ui/portfolio/context-choices` in the source wire shape, all inside the shared readable scope (`platform/ui-scope.ts`). Actions whose commands are not ported yet are not advertised (`canManageContacts`, `canManageArchive`, `canCreateEngagement`, `canActivate`, `canPrepareAccounting` are false). Engagement gains the source service and period fields. Checked by `apps/api/tests/workspace-ui.integration.ts` and live through the UI proxy with the UI's own `decodeClient`, `decodeEngagement` and `decodeWorkspaceContextChoices`.
- U1/C01: `/api/ui/me/profile` (read and self-service update with revision fencing, source validation rules) and `/api/ui/search` (clients, engagements, served pages; per-kind limit of 6 with `truncated`). New `UserProfile` table (migration 202612140005) and a local `auditsphere_api` grant. Checked by `apps/api/tests/ui-account.integration.ts` and live with the UI's own `decodeUserProfile` and `decodeSearch`.
- U1/C04: `/api/ui/portfolio/renewals` with the source statuses (OVERDUE, DUE_TODAY, UPCOMING, EXISTS, OVERLAP), 90-day look-ahead, .NET-compatible next-period arithmetic and a post-read authority check. Checked by `apps/api/tests/renewals-ui.integration.ts`, live for the denial message the UI matches, and with the UI's own `decodeAnnualRenewals`.
- U1/C07: reviewed engagement creation `/api/ui/clients/{id}/engagement-creation` (state, preview, execute, receipt lookup) in the source wire shape. Authority is the client preparation scope; execute creates one blocked draft and an append-only `EngagementCreation` receipt keyed by actor and request (migration 202612140006, local `auditsphere_api` grant). `Client.inputGeneration` advances on client profile and parent edits and is the client page's safety generation; `canCreateEngagement` now follows the same authority. Annual preparation stays refused until C08; first-team staffing of a new engagement is open decision D-P5. Progress and deadlines are recorded as waiting on C08. Checked by `apps/api/tests/engagement-creation-ui.integration.ts`, the updated `workspace-ui` suite, `commercial-crm`, live for the denial, and with the UI's own creation decoders.
- U1/C04: reversible client archive state `PUT /api/ui/clients/{id}/archive-state` with revision fencing (409 `generation.stale`) and append-only `ClientLifecycleEvent` history (migration 202612140007, local grant); the client page now reports `lifecycleRevision`, `lastArchivedAt` and `canManageArchive`. Contact creation is held for the model decision D-P6. Checked by `apps/api/tests/client-archive-ui.integration.ts`, `workspace-ui` (three consecutive passes), `portfolio-ui`, `commercial-crm` and `commercial-onboarding`.
- U1/C01: server-side Microsoft sign-in (`platform/staff-oidc.ts`, `platform/staff-oidc-config.ts`): authorization code flow with PKCE, signed one-time state cookie, id_token verified for issuer, audience, nonce, tenant and object ID, existing active users only, display name refreshed from the `name` claim, `/auth/access-not-assigned` page for unmapped or inactive identities. `ENTRA_WEB_*` settings are validated together at start-up; the issuer override exists only under `NODE_ENV=test`. Checked by `apps/api/tests/staff-oidc-sign-in.integration.ts` against a local issuer (a mutation that skips the nonce check fails it). Live tenant acceptance not run.
- U1/C04: reviewed client contact creation `/api/ui/clients/{id}/contact-creation` (state, preview, execute, receipt lookup) in the source wire shape (migration 202612140008, local grants incl. column `UPDATE ("clientPrimary")`). D-P6 taken as a reversible default: free-text `contactRole` and one-per-client `clientPrimary` beside the dispatch routing role, which is now optional; dispatch and its per-role primaries are untouched and the v1 contact list shows routing contacts only. The client page advertises `canManageContacts` under the preparation scope and shows the client primary. Checked by `apps/api/tests/client-contact-creation-ui.integration.ts`, `workspace-ui` and `commercial-crm`. New suites from this thread now sit in CI's lightest shard (2).
- D-P5/C07: the user chose that a client-wide preparer adds a new engagement's first approver. `assignEngagementStaff` now accepts an APPROVER assignment from someone with client preparation authority while the locked engagement has no APPROVER membership (and the preparer's own retry of that assignment), never self-assignment; it records `ENGAGEMENT_FIRST_APPROVER_ASSIGNED` with authority `CLIENT_PREPARATION`. Every other team change still needs the assigned approver. `clientPreparationScope` takes an optional transaction client. Checked by `tests/first-approver.integration.ts` and `tests/staff-access.integration.ts`.
- U1/C04: reviewed client profile maintenance `/api/ui/clients/{id}/profile-maintenance` (state, preview, execute, receipt lookup) in the source wire shape, authority the client preparation scope (migration 202612140009, local grant on `ClientMaintenanceReceipt`). The receipt table already allows the CONTACT kind for contact maintenance next. The client page now reads commercial name, registration number and jurisdiction from the new columns. Contact creation's `gate.blocked` refusals now use 400, as the source's `StatusFor` maps that code. Checked by `apps/api/tests/client-profile-maintenance-ui.integration.ts`, `client-contact-creation-ui`, `workspace-ui`, `client-archive-ui`, `commercial-crm` and `commercial-onboarding`.
- U1/C04: reviewed client contact maintenance `/api/ui/clients/{id}/contacts/{contactId}/maintenance` (state, preview, execute, receipt lookup) in the source wire shape, sharing `ClientMaintenanceReceipt` with the CONTACT kind. Contacts gain the source phone, title, signatory authority, approved scope, effective window and active flag (migration 202612140010, column-level local `UPDATE` grant). Name, email, free-text role and client primary map as in contact creation (D-P6); the dispatch routing role and its primaries never change here, and a routing contact keeps its stricter name and email rules as a `crm.invalid` refusal. Dispatch resolution and proposal acceptance now address only an active contact inside its effective window, as the source routing does. Checked by `apps/api/tests/client-contact-maintenance-ui.integration.ts`, `client-profile-maintenance-ui`, `client-contact-creation-ui`, `proposal-acceptance`, `commercial-crm`, `commercial-onboarding`, `workspace-ui` and `database`.
- U1/C04: purpose-specific correspondence routing `/api/ui/clients/{id}/routings` (list, assign, `DELETE /{routingId}` revoke with reason, `/resolve` with optional documented override) in the source wire shape (migration 202612140011, local grants). Purposes COMMERCIAL, FINANCE, AUDIT_FIELDWORK and COMPLETION; a new primary demotes the earlier one, and the database now also keeps one current primary per client and purpose (the source relies on its firm lock for that). Rows are retained history: a trigger allows only demotion and one revocation, never deletion; a routing can only name a contact of its own client. Resolution matches the source (route and contact dates, active contacts only, Resolved, NoRecipient, Ambiguous, Overridden, and a nondisclosing 403 for Denied). These routings are separate from the dispatch routing role (D-P6). Checked by `apps/api/tests/client-routing-ui.integration.ts`, `client-contact-maintenance-ui`, `workspace-ui`, `database`, `commercial-crm` and `auth-boundary`. The client relationships page still needs the hierarchy pages endpoint before it opens.
- U1/C04: client organization relationships `/api/ui/clients/{id}/hierarchy`, `/hierarchy-pages` (independent PARENT, SUBSIDIARY and AFFILIATE pages of 10, 25 or 50 with complete authorized totals), `/relationship-candidates` (other preparable clients by legal or commercial name) and `POST`/`DELETE /relationships` in the source wire shape (migration 202612140012, local grants). Creation needs preparation authority on both clients and refuses self links, duplicates of a current link and ownership cycles (the source's recursive check, serialized per firm); revocation is authorized on the primary client, keeps the row as REVOKED history and repeats safely. A counterpart the actor cannot prepare is never shown, counted or offered (source STE-REM-03). Notes and reasons are bounded at 2,000 characters and ownership at six decimal places instead of the source's silent rounding. With routings and hierarchy pages served, the client relationships page loads. Checked by `apps/api/tests/client-relationships-ui.integration.ts`.
- U1/C05: lead workbench `/api/ui/leads` (page of 25 with search, status, channel and owner filters, and matching, awaiting-qualification and qualified counts read in one repeatable-read snapshot), `POST /api/ui/leads` (idempotent by request ID; the source's validation, duplicate rule and `{ id }` answer) and `POST /api/ui/leads/{id}/qualify` (204, repeat-safe, `protected-state.denied` for other states). Authority is firm-wide commercial authority, rechecked after reads and under the per-firm lead lock. Leads gain owner and consent restrictions; `LeadActivity` is a new append-only trail (migration 202612140013, local grant). The lead status and channel checks now admit the UI's states and the in-person channel (D-P7); the v1 duplicate search treats UNQUALIFIED and LOST as closed. Owner names come only from users of the session firm, so another firm's user reads as MISSING. Checked by `apps/api/tests/leads-ui.integration.ts` and `commercial-crm`. Offboarding readiness and closeout are deferred: they aggregate tasks, PBC, receivables, invoices, approved time, fee milestones, archives and legal holds, which are not ported yet.
- U1/C05: unlisted service requests `POST /api/ui/leads/{id}/unlisted-service-requests` and their review `POST /api/ui/unlisted-service-requests/{id}/decision` in the source wire shape (migration 202612140014, local grants). The supported-route catalogue (financial statement audit, internal audit, agreed-upon procedures, with their letter template identities) is now in `commercial/service-routes.ts`. Requests are idempotent per request ID and bound to the submitting session; reviews are APPROVE_FOR_PROFILE or REJECT, one per request, never by the requester, and both tables refuse change and deletion. Checked by `apps/api/tests/unlisted-service-requests-ui.integration.ts`.
- U1/C05: discovery `POST /api/ui/leads/{id}/opportunities` and the lead workspace `GET /api/ui/leads/{id}` (migration 202612140015, local grant). `Client.commercialStatus` (D-P8) separates prospects from accepted clients. Opportunities are retained; the workspace pages opportunities and the lead's history with the source's cursors and shows its unlisted requests. Acceptance status and proposal steps wait on C06 and the proposal port. Checked by `apps/api/tests/opportunities-ui.integration.ts`.
- U1/C06: client acceptance foundation (D-P9): migration 202612140016 (responses, specialist reviews, decisions, assessment receipts, scoring rule revisions and decisions, client workspace; append-only guards, local grants), the source CE-62 and RV-32 question banks, and the source readiness, evidence, adverse-clearance and exact-decimal scoring rules with unit tests. Routes follow.
- U1/C06: client acceptance workspace `GET /api/ui/clients/{id}/acceptance` (path from stored decisions, latest answer revision per question at the current generation, previous-generation answers, newest specialist review per area, readiness blockers and firm-scored evaluation, D-P9 authority flags) and its commands: answers (generation and revision bases, answered, unanswered and not-applicable states, idempotent repeats), specialist review request and result (cleared reviews are final) and continuance (advances the client generation and opens a Pending RV decision from retained accepted evidence).
- U1/C06: the Partner's acceptance decision `POST /api/ui/clients/{id}/acceptance/decision` (source AcceptanceDecisionService: RISK_PARTNER_CLEAR, the locked generation, the readiness and Red gates with the source messages, idempotent repeats, template version and snapshot digest, PROSPECT→ACCEPTED and the primary client workspace) and the opportunity acceptance gate (current unconditional acceptance on the exact opportunity basis).
- U1/C06: reviewed assessment actions (source AssessmentCommandWorkspace, AssessmentWorkspaceQuery and AssessmentRouteQuery): preview and execute for answers, specialist review requests and results, the Partner's decision and continuance, each bound to a review basis and request hash, with immutable receipts keyed by firm, actor and request (migration 202612150001 aligns the key and adds the source shape checks); the assessment workspace with section progress, the specialist timeline from receipts, the repository row, historical decisions and target engagement or opportunity; and the route resolvers. The source labels a continuance opportunity CLIENT_CONTINUANCE, which its UI decoder rejects, so the destination serves CONTINUANCE. Checked by `apps/api/tests/client-assessment-ui.integration.ts`.
- U1/C06: firm acceptance scoring rules (source AcceptanceScoringService): the rules page per bank with the active approved revision, immutable canonical revisions per firm, bank and active questionnaire version (coverage of every question, non-overlapping Red, Amber and Green bands, values within ±1,000,000, repeat-safe per request), and the independent Partner decision (no self-approval, only the latest unreviewed revision, retirement only of the approved revision, repeat-safe by request hash). Approved rules then score the firm's evaluations; retired rules stop. Checked by `apps/api/tests/acceptance-scoring-ui.integration.ts`.
- U1/C05: lead workspace acceptance standing (source CommercialWorkspaceQuery.LeadAsync): each opportunity's process (CLIENT_ACCEPTANCE, or CONTINUANCE when the client already has an acceptance on that route) and status from the newest decision on that exact opportunity at the client's current generation, falling back to its newest at any generation (stale when the generation moved); canPrepareCommercial only on a current unconditional acceptance of the exact opportunity basis. Checked by `apps/api/tests/opportunities-ui.integration.ts`.
- U1/C05: firm pricing basis and limits (source FirmPricingPolicyService): `GET`/`POST /api/ui/commercial-settings/pricing-policy`, `POST .../{id}/submit` and `.../{id}/approve` (migration 202612150002, local grant with column-level `UPDATE` for the approval). A version per currency holds minimum and maximum fees rounded half-to-even to cents, a maximum discount below 100 percent with four decimals and a validity window of 1 to 365 days; an unchanged draft repeats, a stale expected revision is refused, submitting repeats safely and a distinct rule administrator approves (D-P10). A trigger keeps a version's terms fixed, lets the status only move forward, keeps an approval final and retains every version; the database also refuses self-approval. The approval reason is stored as evidence. Checked by `apps/api/tests/pricing-policy-ui.integration.ts`.
- U1/C05: commercial settings (source CommercialSettingsQuery, CommercialDocumentService.SaveProfileAsync, QuotationService.SaveRuleAsync and DeactivateRuleAsync): `GET /api/ui/commercial-settings`, `POST .../profile`, `POST .../rules`, `POST .../rules/{id}/deactivate` (migration 202612150003, local grants with a column `UPDATE` on the rule's active flag only). Profile versions are immutable and repeat when unchanged; the stored logo is verified by digest before branding changes, and a replacement must be a complete, decodable PNG (`platform/png.ts`, unit-tested in `tests/png.test.ts`). Rule commands echo the active rules' digest; a discount band replaces earlier versions at its threshold, a terms rule repeats for its role, and a rule can only be switched off. With these, the settings page and its pricing policy section load. Checked by `apps/api/tests/commercial-settings-ui.integration.ts`.
- U1/C23: charge-out rate cards (source RateCardWorkspaceQuery, PracticeTimeService.ReviseRateCardAsync and ApproveRateCardAsync, SteChargeOutRateBaseline): `GET`/`POST /api/ui/practice/rate-cards`, `POST .../{id}/approve` and `POST .../ste-baseline` (migration 202612150004, local grant with a column `UPDATE` for status and approval). A draft version per role, activity and currency with an exact rate of at most six decimals and a stale-version guard; a different firm-wide approver approves it and the slot's earlier approved rate is superseded; the STE QAR baseline loads once as drafts (D-P11). A trigger keeps rates fixed, moves status only forward and retains versions; the database refuses self-approval. Checked by `apps/api/tests/rate-cards-ui.integration.ts`.
- U1/C05: proposal and quotation storage (source Proposal, QuotationVersion, QuotationApproval, QuotationApprovalRevocation): migration 202612150005 with local grants (column `UPDATE` only for a proposal's status, draft fee, review and client link; a quotation's status, approval time and validity; the opportunity's stage and expected fee). The database keeps proposal terms and quotation calculations fixed, moves both statuses only forward, records a review or an approval once, keeps fee breakdowns reconciled and complexity and percentages to four decimals, refuses self-review, self-approval and self-revocation, and keeps approvals and their withdrawals append-only. The pure calculator now also refuses complexity and percentages with more than four decimals, judged on the exact typed value (the source's rule, previously missing here). The screens and commands follow in the next step. Checked by `apps/api/tests/proposal-quotation-guards.integration.ts` and `tests/quotation.test.ts`.
- U1/C05: proposals and quotations (source ProposalService.ReviseAsync and ReviewAsync, CommercialWorkspaceQuery proposal projection, QuotationService): `POST /api/ui/opportunities/{id}/proposals`, `GET /api/ui/proposals/{id}`, `POST .../review`, `GET .../quotation`, `POST .../quotation/preview`, `POST .../quotation`, `POST /api/ui/quotations/{id}/submit`, `.../{id}/approve` and `POST /api/ui/quotations/approvals/{id}/revoke`, in the source wire shape. Revisions need a current unconditional acceptance of the exact opportunity, match its scope and period, are idempotent by request ID with the source's request hash, and move the opportunity to PROPOSAL; quotations price from approved rate cards, honour the approved pricing policy and its validity window, and compute required approvals from the active matrix (D-P12). Review needs the latest quotation's approvals to stand and a reviewer other than the author. The lead workspace now names each opportunity's latest proposal. Source defect not copied: the source records a new revision's activity as moving from SUPERSEDED, because it reads the status after superseding; this records the true prior status. Deviation kept from the source: a currency is accepted only as three letters. Dispatch and documents are not ported yet, so the preview reports the artifact as NOT_GENERATED and never offers to queue. `platform/mail-address.ts` mirrors .NET MailAddress parsing for the prospect recipient. Checked by `apps/api/tests/proposals-quotations-ui.integration.ts`, `opportunities-ui`, `proposal-quotation-guards`, `rate-cards-ui` and `tests/mail-address.test.ts`.
- U1/C05: brief quotation documents (source CommercialDocumentService.GenerateBriefQuotationAsync and GetAsync, CommercialDocumentRenderer, CommercialDocumentWorkspaceQuery): `GET /api/ui/proposals/{id}/documents`, `POST .../documents/quotation` and `GET /api/commercial/documents/{id}/download` (staff branch), migration 202612150006 with local grants (`SELECT`, `INSERT` only). The approved quotation renders once per quotation version into an immutable Word file branded from the latest firm profile, with the source's sections, fee table, invariant N2 and `0.##` formatting, signed adjustments and the half-to-even 50% advance; the database checks the digest against the stored bytes and that the quotation belongs to the proposal. The dispatch preview now reports the rendered quotation as CURRENT, STALE_QUOTATION or INVALID_DIGEST and gives the offer digest when current. Deviations: the Word package is written by `platform/docx.ts` (a deterministic three-part package with elements in schema order) in place of the source's library; characters XML cannot carry become U+FFFD; downloads are staff-only until payment receipts are ported. Fail-closed until their inputs are ported: the engagement letter (dispatch, client response, Partner risk clearance, signature and seal specimens) and its terms, which the workspace reports as NOT_GENERATED with their blockers; the comprehensive proposal (tender) follows next. Checked by `apps/api/tests/commercial-documents-ui.integration.ts` and `tests/docx.test.ts`.
- U1/C05: comprehensive proposal (source GenerateTenderAsync): `POST /api/ui/proposals/{id}/documents/tender`. Five reviewed chapters from the firm profile, the reviewed team CVs and timeline, and the approved quotation's fee split, keyed to that quotation version. As in the source, the package carries a SHA-256 of its reviewed inputs (schema version 1, in the source's field order and System.Text.Json string escaping) as a custom document property; a repeat returns the stored document only when its bytes, template, profile version and input hash all still match, and is refused as stale otherwise. Fixed with it: the brief quotation now prints the proposal period as the stored yyyy-MM-dd text, as the source does (the earlier MM/dd/yyyy was a misreading of the source's string field). The input hash is compared only against documents this system wrote. Checked by `apps/api/tests/commercial-documents-ui.integration.ts` and `tests/docx.test.ts`.
- U1/C05: proposal dispatch (source PracticeCrmService.SendProposalAsync, CommercialNotification, the workspace dispatch fields and preview): `POST /api/ui/proposals/{id}/sent` (204), migration 202612150007 with local grants (`SELECT`, `INSERT` on notifications; column `UPDATE` for the proposal's sent time and offer digest). An internally reviewed proposal of a currently accepted opportunity is sent to the client's designated COMMERCIAL contact, or a prospect's primary contact, frozen as a parsed address with the authority it was chosen under; the offer identity is the SHA-256 of the current rendered quotation of the approved, unexpired quotation whose approvals still stand. The source's checks, codes and order are kept, including revision.stale for a document of an older quotation and generation.stale for an existing dispatch. Sending again succeeds only while the recorded dispatch still resolves to its exact artifact. The proposal moves to SENT, the opportunity to NEGOTIATION, and the lead trail records PROPOSAL_MARKED_SENT. The database keeps one dispatch per proposal, ties it to a quotation document of its own proposal with the same digest and to a routing of its own client and contact, lets only the delivery outcome change afterwards, and records the sent time and offer once, on the move to SENT. The workspace now reports sentAt, the offer digest and the delivery state, and the preview offers to queue under the source's conditions. As in the source, nothing enqueues the email itself yet; delivery arrives with the mail worker port. Notification kinds for receipts, vouchers and holding letters are added with their ports. Checked by `apps/api/tests/proposal-dispatch-ui.integration.ts`.
- U1/C05: client responses (source PracticeCrmService.RecordProposalResponseAsync, ProposalResponseRecord and the workspace response fields): `POST /api/ui/proposals/{id}/response` (204), migration 202612150008 with local grants (`SELECT`, `INSERT` on response records; column `UPDATE` for the proposal's response fields). The source's validation runs first and in its order (decision, decline reason, channel, cited offer SHA-256, respondent, acceptance evidence, limits and a parsed address, all crm.invalid), then authority, the firm lock and the proposal. Only a sent proposal is answered; acceptance needs a current unconditional acceptance of the opportunity, the dispatched quotation still current, approved, unexpired and with its approvals standing (crm.revoked-approval, crm.expired-offer) and the stored bytes still the dispatched offer. A cited offer other than the dispatched one is crm.stale-offer, and a respondent other than the frozen recipient is crm.unauthorized-respondent. An identical repeat succeeds and a different one is crm.conflict. The response is kept as an append-only record that the database ties to the proposal's own dispatch and its recipient, and is projected onto the proposal once; the opportunity becomes WON or LOST and the lead trail records PROPOSAL_ACCEPTED or PROPOSAL_DECLINED. The workspace reports the response, its authority basis and who recorded it. Deviation: a body without a decision is request.invalid; the source fails with a server error there. The database also refuses a decline without a reason, which the source checks only in the service. Checked by `apps/api/tests/proposal-dispatch-ui.integration.ts`.
- U1/C05: opportunity pipeline (source CommercialPipelineQuery and the /pipeline endpoint): `GET /api/ui/pipeline` (no-store) with the owner (me, unassigned or a user ID), service, currency and client filters and a per-stage continuation (stage, beforeCreatedAt, beforeId, all or none). Firm-wide commercial authority is checked before and after one repeatable-read observation, so counts, totals and cards describe one cohort. Each stage reports its complete count, expected-fee totals per well-formed currency (never combined or converted), the count left untotalled, ten cards newest first and whether more exist; a continuation returns only its stage and is refused once its last card no longer belongs to the filtered stage. Cards carry the lead, the prospect or converted client (commercial name first), the owner and its state from users of the session firm only, the latest proposal revision and the revision count, and the acceptance standing the lead workspace uses. Client choices cover up to 100 clients of the other filters. Decimals print at the column scale, as the source does. The board changes no stage. Checked by `apps/api/tests/pipeline-ui.integration.ts`.
- U1/C05: client conversion (source ClientConversionWorkspace with PracticeCrmService.ConvertToClientDraftAsync and ProposalResponseEvidence): the state, preview, execute and receipt routes under `/api/ui/proposals/{id}/client-conversion`, behind firm-wide commercial authority checked before and after every read and write. Conversion needs the proposal's acceptance to still be the immutable response record to its own dispatch, for the exact rendered quotation that is still the approved offer, with the proposal's response columns only a projection of it (`commercial/proposal-response-evidence.ts`). The preview canonicalizes the bounded legal identity and refuses an ambiguous or conflicting canonical client; execution repeats it under the firm and client locks, needs the exact reviewed request and basis, a current unconditional Partner acceptance of the opportunity, the same legal identity as the evaluated prospect and an active client primary contact. It links the proposal and opportunity to that client, appends the CLIENT_CONVERSION_LINKED lead activity and records one pending portal intent per client (migration 202612150009: insert-only receipts, one per proposal, keyed by firm, actor and request; the intent keeps its recipient and source). No client, engagement, invitation or portal access is created. The source's branch that creates a primary contact while recording the intent cannot run after its own primary-contact gate, so it is not ported. Checked by `apps/api/tests/client-conversion-ui.integration.ts`.
- U1/C07: fee agreements (source FeeAgreementService.CreateAgreementAsync, EnsureReviewedAgreementWithinTransactionAsync, LinkEngagementAsync and FeeAgreementWorkspaceQuery): `GET`/`POST /api/ui/proposals/{id}/fee-agreement` (create answers `{id}`, existing or new) and `POST /api/ui/fee-agreements/{id}/engagement` (204), migration 202612150010 with local grants (`SELECT`, `INSERT` on agreements and milestones; column `UPDATE` for the agreement's engagement only) and triggers ported from the source's commercial history guard. Refusals answer 403 for scope.denied and 400 otherwise, as in the source. The advance preparation reads NOT_APPLICABLE, AWAITING_ENGAGEMENT_LETTER or AWAITING_ENGAGEMENT_TERMS_ACCEPTANCE from stored records; the later states, invoices, payments and release wait for the billing, letter terms and completion ports. Finance flag under D-P13.
- U1/C20: signature specimens and the firm seal (source AuditDeliverableService.RegisterSignatureAsync and RegisterFirmSealAsync, UiEndpoints.Completion): multipart `POST /api/ui/signatures` and `POST /api/ui/firm-seal` answer `{value: id}`; the HTTP envelope admits multipart on exactly these two routes and rate-limits them as uploads. Migration 202612150011 with local grants (`SELECT`, `INSERT`; column `UPDATE` of a specimen's `revokedAt` only). The order of checks and every message follow the source; authority under D-P14. The engagement letter that places them is next.
- C07/C20: engagement letter generation (source CommercialDocumentService.GenerateEngagementLetterAsync, EngagementRiskEvidence, AuditDeliverableRenderer.RenderDocx): `POST /api/ui/proposals/{id}/documents/letter` answers `{id}`; the documents workspace now reports the source letter blockers. Gates follow the source order (Partner, firm lock, approved quotation and profile revision, service-route template, accepted and converted proposal, client row lock and period risk clearance, exact dispatched offer and its response record, signature and seal). The DOCX gains inline PNG pictures for the signature and seal without changing earlier documents' bytes. Migration 202612150012 adds the letter's evidence columns and extends the document guard. Signatory name under D-P15. Terms authorization, dispatch, acceptance and the signed PDF are next.
- C07: engagement letter terms (source EngagementLetterTermsService, EngagementLetterTermsService.SignedPdf and UiEndpoints.CommercialDocuments): `POST .../documents/{documentId}/authorization`, `/dispatch`, `/acceptance`, multipart `/acceptance/{acceptanceEvidenceId}/signed-pdf` (file plus `letterSha256`, 10 MB, rate-limited as an upload) and `/acceptance/{id}/signed-pdfs/{pdfId}/verification` answer `{id}`; `GET .../signed-pdfs/{pdfId}` downloads the retained PDF. Each write rechecks firm-wide Partner authority after the firm lock and again before commit, resolves the letter against the newest approved quotation, the current accepted response and the risk clearance the letter cites, and is idempotent on its request hash. Migration 202612150013 adds CorrespondenceDispatchRecord and the four evidence tables, append-only, with local grants. `hasAcceptedTermsForFeeAgreement` reports accepted terms for a fee agreement; fee advance preparation does not use it yet. Tests: `engagement-letter-terms-ui.integration` (sabotaged once: accepting an unverified signed-letter response fails it).
- C07: fee advance preparation now reads accepted engagement letter terms (source AdvancePreparationAsync with HasAcceptedTermsForAgreementAsync): without them AWAITING_ENGAGEMENT_TERMS_ACCEPTANCE, with them PENDING_AUTOMATION_DISABLED (D-P16: the automatic drafting worker is not ported). Asserted in `engagement-letter-terms-ui.integration`.
- C07/C22: billing core and fee milestone invoices (source BillingService, FinanceProfileService and FeeAgreementService invoice issuance): migration 202612150014 adds FirmFinanceProfile, BillingAccount, BillingInvoice and its lines, source allocations, receipts, receipt allocations, credit notes, allocation reversals and command receipts, with append-only and state guards and local grants. Served: the maker/checker finance profile, invoice submit, approve, post and send, and the advance and balance invoice routes on a fee agreement (balance stays gate.blocked until release is ported). Finance authority under D-P17; advance preparation's official state under D-P18. Tests: `billing-fee-invoices-ui.integration`.
- C07/C22: receipts, receipt allocations, credit notes and billing command receipts (source RecordReceiptAsync, AllocateReceiptCommandAsync, IssueCreditNoteAsync and BillingCommandWorkspace, `practice/billing-commands.ts`): `POST /api/ui/finance/billing-accounts/{id}/receipts`, `/finance/receipts/{id}/allocations`, `/finance/invoices/{id}/credit-notes` and `GET /api/ui/finance/commands/receipts/{requestId}`. Each command is keyed by the actor's request id and an intent hash: a replay returns the retained outcome and a changed intent is 409 idempotency.conflict. Allocations need a posted invoice in the account currency and stay within the receipt and invoice balances; credit notes are finance-manager only and stay within the unsettled value. Retained amounts are written without trailing zeros and never in exponent form (the source's G29 format can produce exponent form for very small values). The fee workspace shows allocated and outstanding amounts. Tests: `billing-fee-invoices-ui.integration`. Payment vouchers and the fee payment routes are next.
- C07/C22: fee milestone payments (source FeeAgreementService.RecordMilestonePaymentAsync, ResolveMilestoneReceiptAsync, EnsurePaymentVoucherAsync and EnsureReceiptDocumentAndEmailAsync, `commercial/fee-payments-ui.ts` over `practice/fee-milestone-billing.ts`): `POST /api/ui/fee-agreements/{id}/advance-payment` and `/balance-payment` answer `{id, paid, receiptDocumentId, emailQueued, voucherDocumentId, voucherEmailQueued}`. Migration 202612150015 links commercial documents and notifications to a fee milestone or receipt, with one settlement receipt per milestone, one voucher per receipt, one email each, and guards that the linked payment belongs to the agreement's client. The receipt and allocation commands now also run inside a caller's transaction (`recordReceiptIn`, `allocateReceiptIn`). Recipients follow the source: the current FINANCE routing, then the client primary contact, then the lead's contact email. Decisions under D-P19. Tests: `fee-payments-ui.integration` (partial and full payment, replay, concurrent retries, reference conflict, over-payment, recipient bases, document and email text, protected history).
- 2026-12-15: allocation reversals (source ReceiptAllocationReversalService) — maker/checker request and review routes under api/ui/finance, revision-numbered with one pending reversal per allocation; only approved reversals change balances. Covered in billing-fee-invoices-ui integration.
- 2026-12-15: invoice payment terms (source InvoicePaymentTermsService, migration 202612150016) — maker/checker proposal and review routes under api/ui/finance with numbered revisions and one pending at a time (D-P20). Covered in billing-fee-invoices-ui integration.
- 2026-12-15: firm invoice workbench and invoice workspace reads (source BillingWorkbenchQuery and BillingInvoiceWorkspaceQuery) — `GET /api/ui/finance/invoices` and `/finance/invoices/{id}` (D-P21). Covered in billing-fee-invoices-ui integration.
- 2026-12-15: finance fee-settlement queue and workspace reads served (commercial/fee-settlements-ui.ts), checked by fee-payments-ui.integration.
- 2026-12-15: automatic fee invoice drafting (source AutomaticFeeInvoiceHandler and AutomaticFeeInvoiceDiscovery, migration 202612150017) — worker policy off by default, durable `FeeInvoiceDraftOperation`, advance preparation states AWAITING_AUTOMATION/QUEUED/BLOCKED (D-P16, D-P22). Covered in fee-payments-ui integration.

- 2026-12-15: Firm receivables ageing (C22) ported: report and CSV export routes in `practice/receivables-aging.ts`, behaviour as the source (UTC as-of cutoff, approved-terms due dates, buckets, ambiguous milestone binding refuses, CSV formula guard). The financial-package release was examined first: it needs the workpaper, financial-package and approval models from Phases 3 to 5, so it moves with them.

- 2026-12-15: Approved unbilled time (C22) ported: `GET /api/ui/finance/unbilled-time` in `practice/unbilled-time.ts`, mapped to this application's time model by D-P23. With ageing, the firm receivables page in apps/ui now has both of its reads.

## Hand-off: what is next (kept current at each push)
- C07 remainder: financial-package **release** (source ReleaseService / FeeAgreementService.HasFinancialPackageReleaseAsync). Until it lands, `releaseRecorded` reads false, the balance invoice is gate.blocked and automatic drafting never queues a balance.
- Release depends on models that do not exist yet (source Workpaper, FinancialPackage, Approval, ReleaseCandidate, Release), so port it with Phases 3 to 5, then wire `hasFinancialPackageRelease` in `commercial/fee-invoice-drafting.ts`, the balance gate in `draftFeeMilestoneInvoice`, and `releaseRecorded` in both fee workspaces.
- Next in finance: the portal finance reads that use approved payment terms (source ClientPortalFinanceQuery, which reuses `agingBucket` from `practice/receivables-aging.ts`), and C08 offboarding readiness, which reads ageing per client (`agingForSnapshot`).
- Remaining finance reads the UI calls and the server does not serve yet: `/finance` (workspace), `/finance/accounts`, `/finance/books` (expenses, trial balance and its export), `/finance/journals`, `/finance/periods`, `/finance/end-of-service` (accruals, treatment). Several have older equivalents under `/api/v1` (`practice/ledger*.ts`, `trial-balance.ts`, `expense-receipts.ts`) to build on.
- Then C08 offboarding, Phases 3 to 7, and retiring apps/web (see the capability table above for each row's status).
- Conventions for new work: integration tests go in CI shard 2 (`bun scripts/verify-ci-workflow.mjs`); keep each integration test under the 180 requests/minute UI rate limit by calling server functions directly for invalid-input loops; never run `prisma format`; money stays Decimal or decimal strings; audit and evidence tables are append-only with database guards.

## 2026-12-15 • Discovery and acceptance recheck

- Source master `4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c`, destination main `4f1511dff46f6ce4da1c79912edaf62fd49400ab`. Source later moved to `3dc784f4cbfd233b4c8bb28d7e7d13edc195a7d6` with release workflow and test changes only.
- [Inventory](matrix.tsv) now lists 862 operations and 108 routes. [Crosswalk](requirements-crosswalk.md) maps the 50 controls, 20 workprogram areas and 54 acceptance scenarios. Only 134 operations have literal handler candidates. Check aliases, authority, response contracts and persistence individually before classifying them.
- C05 and C06 remain partial. [Handoff](../evidence/C06/handoff.md) records questionnaire revisions, evidence uploads and deferrals, integration and screenshot results, migration implications and verification limitations. No external acceptance, release or migration approval is implied.
- Next exit criterion is a fresh engagement activated from current independent evidence through the actual UI and API. Review activation, client portal intent, access and workflow prerequisites before relying on downstream accounting, fieldwork, reporting or archive operations.

## 2026-12-15 · Partner activation and CI

- C07 remains partial. The [evidence](../evidence/C07/handoff.md) covers creation, assignment, activation review, two concurrent submissions, lost-response recovery, a retained activation, portal intent, an active hold and revoked authority. The browser check uses both Angular builds against one isolated NestJS service.
- The [matrix](matrix.tsv) now points to 139 literal HTTP candidates across 862 source operations and to verification for the Angular activation review. The 108 route rows are separate. The original 134 count above predates activation.
- [Run 49476431240](https://github.com/nirzaf/AuditSphereJS/actions/runs/49476431240) failed in static, integration shard 2 and image. The local changes preserve strict proposal dispatch comparison including absent billing links, compare TypedSQL exports independently of introspection order and include the committed snapshot in Docker builds and their source fingerprints. Hosted results still refer to the baseline commit.

## 2026-12-15 · C09 intake rules

- The source uses PeriodCode, legal entity, currency and account identity, with either signed net balances or independent debit and credit. The target's earlier code/name/current/prior format remains separate.
- `packages/server/src/modules/fieldwork/period-intake.ts` and `period-review.ts` implement per-period CSV grouping, exact six-place parsing, canonical source bytes, .NET length-prefixed v3 digests and review of scoped period metadata. Review excludes advancing validation state from the assent hash and recognizes only the same engagement's exact split source.
- `bun test --tsconfig-override=tsconfig.tests.json ./packages/server/tests/period-intake.test.ts` passed 7 tests and 43 assertions. The reference digest was measured independently using .NET BinaryWriter on the signed-net fixture. Ambiguous duplicate columns, unlabelled data and malformed grouping fail closed. Nonzero sub-cent totals stay visible.
- No C09 HTTP candidate was added. Period records, durable dataset provenance, authorized worker invocation, workbook handling for this source layout, import, recovery and a cross-runtime differential run remain outstanding.

The standard PostgreSQL and Chromium rerun passed the AC-04 one-cent boundary, duplicate activation, lost-response recovery and a reviewed AC-05 reversal. [C07 evidence](../evidence/C07/handoff.md) includes current results, hashes and limitations. A separate two-user AC-05 race then passed with one retained allocation, one over-allocation refusal and a reviewed reversal. Approval roles and full portal flows need additional coverage.

## 2026-12-15 · CI verification follow-up

The three failures in [the baseline workflow](https://github.com/nirzaf/AuditSphereJS/actions/runs/49476431240) were checked separately in the local working tree. The [reproduction steps](../runbooks/github-actions.md) and [database evidence](../evidence/C07/handoff.md) describe their scope.

| Failing job | Result after local changes |
| --- | --- |
| [Static](https://github.com/nirzaf/AuditSphereJS/actions/runs/49476431240/job/152309033202) | The migrated PostgreSQL 18.6 TypedSQL comparison passed. The Bun snapshot test rejects changed SQL, duplicate or missing exports and changed module paths. Workflow and install policy checks passed again. |
| [Integration shard 2](https://github.com/nirzaf/AuditSphereJS/actions/runs/49476431240/job/152309033412) | The strict proposal dispatch integration test passed against PostgreSQL 18.6 in 187.25 seconds. The full shard was not rerun locally. |
| [Image](https://github.com/nirzaf/AuditSphereJS/actions/runs/49476431240/job/152309033147) | The six committed TypedSQL files survived Docker context filtering. A targeted Linux BuildKit build passed the previously failing server compile and all subsequent COPY steps. |

For the Linux check, WSL Docker ran `docker buildx build -f - --output type=cacheonly --progress=plain .` with the project Dockerfile supplied on stdin. The in-memory variant omitted Chromium installation, used tmpfs for /tmp, /app/.angular and /app/dist, and ran `bun --bun run build:server` in place of the combined build. The locked dependency install, Prisma generation and server TypeScript build used the pinned Bun image. BuildKit step 23 completed in 420.4 seconds and the command exited 0. Both Angular production builds passed separately on Windows. The unmodified image build had stopped at the disk reserve during browser installation. Full image export, T035, runtime smoke and a hosted run on the changes remain outstanding. No branch was pushed or artifact published.

## 2026-12-15 · C07 onboarding readiness

- The [matrix](matrix.tsv) has 140 literal target HTTP candidates for 862 source operations, plus 108 Angular routes. Forty-four rows have scenario notes. A note may describe partial coverage or a limitation.
- The [readiness handoff](../evidence/C07/handoff.md#wf-03--unobstructed-panel-and-portal-membership-follow-up) records two passing PostgreSQL integration scenarios and four matching Chromium image pairs. Both Angular builds used the same API. The readiness panel now distinguishes independent approvals, acceptance of verified letter terms, allocation, an active hold and the retained activation after a recall.
- The client status checks an operational membership for the activated engagement. The provider recovery and unactivated sign-in scenario is still outstanding. The engagement workflow, progress and planning panels are still separate work. No hosted CI result, provider acceptance or readiness for production is inferred.

## 2026-12-15 · Hosted verification on main

- [2cca038](https://github.com/nirzaf/AuditSphereJS/actions/runs/49498477544) and [67d4b0a](https://github.com/nirzaf/AuditSphereJS/actions/runs/49498928581) each passed all ten jobs, including static checks, unit tests, all five integration shards, browser E2E, image build and non-production web asset publication. The earlier TypedSQL, dispatch assertion and image failures did not recur. Neither workflow deploys the application.
- [T064](../evidence/T064/handoff.md) covers private directories on risk clearance. The matrix links draft creation and reviewed activation to this evidence. The outstanding work includes remote provider reconciliation, portal provisioning and reusable templates.

## 2026-12-15 · CRM scope

The [CRM check](../evidence/T053/handoff.md) exercises engagement and firm grants for the client directory, nested contacts, profile changes, parent links, contact routing and the lead list. These are protections for the engagement API. The reference UI routes and live dispatch require independent evidence.

## 2026-12-15 · Portal scope and payment recall

- [81533c3](https://github.com/nirzaf/AuditSphereJS/actions/runs/49501921404) passed all ten jobs including publication on main.
- [Portal checks](../evidence/T020/handoff.md) cover the membership and current payment gate for invitation issuance, redemption, upload authorization and realtime joins. M1-05 and SEC-01 have partial evidence. Microsoft identity and site provisioning, retries and the full PBC portal remain open.

## 2026-12-15 · Planning admission and current approval checks

- The legacy lifecycle [T073 checks](../evidence/T073/handoff.md) reject a changed Partner review after full settlement and require the advance to match the issued letter's contract. A duplicate command returns one retained outcome. The separate reviewed UI activation remains covered under C07. No new literal UI operation was added.
- [ce841a1](https://github.com/nirzaf/AuditSphereJS/actions/runs/49503658224) passed ten hosted jobs and published its development web assets. The CRM and portal checks address specific authorization cases. Production recovery is still unverified.

## 2026-12-15 · Matrix verification

`bun --bun run parity:check` is part of static CI through lint. It checks both source inventories against the source summary and compares all generated rows to the committed file without rewriting evidence. Three focused tests cover mismatches, duplicate keys, the empty Angular redirect and Windows line endings. The combined affected check passed 215 tests across 42 files. The inventory remains 862 HTTP operations and 108 routes. No status is promoted based on these checks.

## 2026-12-15 · Isolated migration rehearsal

- [57ab41b](https://github.com/nirzaf/AuditSphereJS/actions/runs/49504005400) and [4d52560](https://github.com/nirzaf/AuditSphereJS/actions/runs/49504832989) passed all ten jobs, including the image build and web publication. The latter includes `fbb6f1c` and the static parity check.
- [Upgrade and restore](../evidence/C26/handoff.md) verified migrations 108 to 111 on PostgreSQL 18.6, replay, grants for four tables and restore of the original synthetic records into a second database. The remaining deployment and .NET migration work stays open.

## 2026-12-15 · C04 client offboarding

- [d2643b1](https://github.com/nirzaf/AuditSphereJS/actions/runs/49506224308) passed all ten jobs on main, including web publication. The local upgrade rehearsal now covers 112 migrations and five privilege checks.
- [Offboarding evidence](../evidence/C04/handoff.md) covers three source HTTP operations, the blocked review, concurrent replay, recovery, one-cent payment reversal and two Chromium widths. The matrix now has 143 matching literal HTTP patterns out of 862 source operations and 108 Angular routes. Missing task, PBC, time, access and retention evidence remains unknown.

## 2026-12-15 · C09 workbook reader and review identity

[4079a76](https://github.com/nirzaf/AuditSphereJS/actions/runs/49510070132) passed all ten jobs including publication. [Workbook evidence](../evidence/T045/handoff.md) adds the multi-period XLSX worker, exact XML amounts, D14 cached formula handling, a System.Text.Json revision comparison and PostgreSQL regression results. The matrix still has 143 HTTP candidates. The worker alone does not serve a trial-balance intake screen.

## 2026-12-15 · Coordination: firm ledger (C22) in progress

- Claude is porting the source firm ledger behind `/api/ui/finance` (workspace, accounts, periods, journals with evidence, submit, review, post, close, reopen, posting reversal), then firm books (expenses, trial balance) and end-of-service. It adds migration `202612150022_firm_ledger` with source-shaped `FirmAccount`, `FirmPeriod`, `FirmJournal`, `FirmJournalLine`, `FirmPosting`, `FirmPostingLine`, `LedgerSourceLink`, `LedgerPostingReceipt` and `PeriodCloseDecision`, and code in `packages/server/src/modules/practice/firm-ledger*.ts`. Codex work on C04 to C09 is not touched. If you take a later migration number, rebase onto this one first.
- `50f2cc9` regenerated `docs/parity/matrix.tsv` for the served unbilled time route, so `bun run parity:check` passes again. Each new UI route needs the same regeneration before push.

## 2026-12-15 · C22 firm ledger

- The source firm ledger is served behind `/api/ui/finance`: the workspace read, accounts, periods, manual journals with an optional supporting document, the evidence download, submit, review, post, posting reversal, and period close and reopen (`packages/server/src/modules/practice/firm-ledger.ts` and `firm-ledger-input.ts`).
- Migration `202612150022_firm_ledger` adds the source tables beside the existing practice ledger (D-P24). Database triggers keep posted journals, postings, source links, receipts and close decisions immutable, and refuse any posting whose debits and credits differ.
- `apps/api/tests/firm-ledger-ui.integration.ts` (CI shard 2) covers the source's validation messages, maker and checker, replay and conflict, the evidence hash, reversal, close and reopen, and direct database tampering. `POST /api/ui/finance/journals` is allowed multipart and uses the upload rate budget.
- Next: firm books (expenses, trial balance and its export), then end-of-service treatment and accruals. The next migration, `202612150023`, is used below for client periods.

## 2026-12-15 · C09 reviewed periods

[522f087](https://github.com/nirzaf/AuditSphereJS/actions/runs/49513015061) passed all ten jobs including the image and web asset publication. [Intake evidence](../evidence/C09/handoff.md) covers the next five staff UI routes. The inventory now identifies 160 HTTP path candidates across 862 operations plus 108 Angular routes. Client period creation is shared with C12. GL, approval and release evidence remain separate.

## 2026-12-15 · Coordination with the cloud checkout

- Codex has integrated the C22 work through `dc4c74f`. `7e05602` adds the local API grants for the nine firm-ledger tables, the ledger integration suite in the local runner, and C09 client intake migration `202612150023_client_period_intake`. Keep the firm journal and trial balance multipart paths together.
- Codex is working on C09 under `modules/fieldwork`, including planning-stage ingestion, `/api/ui/datasets/{id}/source`, its CSV export and then independent source acceptance. The inspection and export change needs no migration. C22 firm books, ledger and end-of-service work remain with the cloud checkout. The two ledgers have distinct period identities.
- For coordination, the next number `202612150024` is available for C22. Codex plans `202612150025` for client source acceptance, subject to the next shared-head check. Refresh `origin/main` before adding a migration, keep IDs unique, and regenerate `docs/parity/matrix.tsv` from the combined routes with `bun scripts/parity/matrix.mjs`.

## 2026-12-15 · C22 firm expenses

- Firm expenses are served behind `/api/ui/finance/books`: the workspace read, recording an expense with its source document (multipart, upload rate budget), the creation receipt, and submit, review and post (`packages/server/src/modules/practice/firm-books.ts` and `firm-books-input.ts`). Each submitted expense drafts its own balanced EXPENSE journal; the generic journal commands refuse it.
- Migration `202612150024_firm_expenses` adds `FirmExpense` with a retention trigger (D-P25), and the local API role gets `SELECT, INSERT` and column `UPDATE` grants on it. The firm-ledger core now also runs inside a caller's transaction so the expense commands stay in one transaction.
- `apps/api/tests/firm-books-ui.integration.ts` (CI shard 2) covers the source's messages, the browser creation fingerprint, replay and conflict, independent review, rejection, posting replay, the closed period, the workspace and database tampering.
- Next: the firm trial balance and its CSV export, then end-of-service treatment and accruals. Codex holds `202612150025`, so the next C22 migration is `202612150026`, after a shared-head check.

## 2026-12-15 · Planning and sealed source inspection

[7e05602](https://github.com/nirzaf/AuditSphereJS/actions/runs/49518109437) passed all ten hosted jobs including the integration shard with the intake test and publication. [T043 staging](../evidence/T043/handoff.md) now exercises planning before fieldwork. [C09](../evidence/C09/handoff.md) adds scoped source inspection and revision-checked CSV export. The inventory identifies 168 HTTP candidates and 108 Angular route entries. Validation alone cannot establish source acceptance or approved mapping.

## 2026-12-15 · C22 firm trial balance

- The source firm trial balance is served: `GET /api/ui/finance/books/trial-balance` with opening, movement and closing balances, operating P&L (year-end close, opening balances and reversals of closing postings excluded), the monthly series with prior-year comparatives and 100-line activity pages, and `POST /api/ui/finance/books/trial-balance/export` for the whole report as formula-safe CSV (`packages/server/src/modules/practice/firm-trial-balance.ts`, D-P26). Each read is one repeatable-read snapshot with access checked again afterwards; later pages and the export must present the first page's report identity.
- `apps/api/tests/firm-trial-balance-ui.integration.ts` (CI shard 2 and `test:integration`) covers the balances, the series, paging, identity changes after a reversal, the 1200-month limit, Partner and reviewer access, and the CSV. No migration.
- Next: end-of-service treatment, confirmation, accruals and workspace. The next free C22 migration is `202612150026`, after a shared-head check.

## 2026-12-15 · C09 independent source acceptance

- Synced through [cd3b08d](https://github.com/nirzaf/AuditSphereJS/commit/cd3b08dec38a602aaab3d063ee5aea6bd6502353) including C22 firm expenses and trial balance. `202612150025_period_source_acceptance` follows `202612150024_firm_expenses`. C22 retains `202612150026` for the end-of-service work.
- [C09 verification](../evidence/C09/handoff.md) includes separate importer and reviewer identities, concurrent acceptance, refusal cases and the retained receipt in both Angular builds. The combined inventory has 172 HTTP candidates and 108 route entries. Technical validation, independent source acceptance and mapping approval remain distinct.
- Codex is continuing the C09 client GL profile and its C12 chart and dimension prerequisites under fieldwork. No migration is required for the parser. The next client accounting migration is planned as `202612150027` after a shared-head check. Client accounting is isolated from C22 firm books.

## 2026-12-15 · C09 GL parser and source refresh

- [External client ledger parser tests](../evidence/C09/handoff.md) pass. The matrix marks only parser evidence on preview and import. No new endpoint or schema change. C22 can continue on `202612150026`.
- The source advanced to `583595d6e5177eb8818f7283083c1e1c895f937e` while target main was `3ed771cbb9d342369eab2981feb6bff497971e76`. Codex is applying its C06 acceptance policy and Angular contract change before continuing the C09 chart prerequisite.

## C22 end-of-service provision

- Done: `GET /api/ui/finance/end-of-service`, the treatment record and confirm commands and the multipart accrual command (`practice/firm-end-of-service.ts`, `practice/firm-end-of-service-input.ts`), with the draft, replay and posting gates in `practice/firm-ledger.ts` and migration `202612150026_firm_end_of_service` (treatment and accrual tables with append-only triggers and the posting guard on `FirmPosting`). Checked by `apps/api/tests/firm-end-of-service-ui.integration.ts` in CI shard 2. Deviations are D-P27.
- Next: portal finance reads (C24). Codex plans `202612150027` for client accounting, so the next free C22 migration is `202612150028`, after a shared-head check.

## 2026-12-15 · C06 Partner policy decision

- Synced Claude's `dbcd3de` C22 end-of-service changes and migration `202612150026`. Cloud development paused after this commit. Codex now owns C24 portal finance reads and the remaining phases until the owner resumes parallel development. The next migration is `202612150027`.
- [C06 tests](../evidence/C06/handoff.md) cover the latest source policy at `583595d6`. Amber continues to be visible through preview. The reviewed Partner command succeeded for the sole pending policy after evidence was supplied.
- [3ed771c CI](https://github.com/nirzaf/AuditSphereJS/actions/runs/49522153138) passed all jobs including publication. GitHub superseded the queued `e96ca29` run when `dbcd3de` arrived. The parser remains included in the combined build.

## 2026-12-15 · CI timing and C24 portal billing

- [Combined end-of-service and GL parser run](https://github.com/nirzaf/AuditSphereJS/actions/runs/49523393201) and [acceptance and rebalanced CI run](https://github.com/nirzaf/AuditSphereJS/actions/runs/49524314793) each passed all ten jobs including web asset publication. The latter ran 100 integration files in five jobs lasting 153, 135, 204, 130 and 151 seconds, compared with the previous 369-second longest job on [cd3b08d](https://github.com/nirzaf/AuditSphereJS/actions/runs/49521229541).
- [C24 finance](../evidence/T020/handoff.md) adds the agreement and receipt pages and the client branch of the official settlement download. 178 HTTP candidates. The target's current release, advance, session and membership checks apply even to direct download requests. No screenshots claimed for the portal.

## 2026-12-15 · Client chart publication

- [Portal finance](https://github.com/nirzaf/AuditSphereJS/actions/runs/49526697680) passed all ten hosted jobs including web publication at `20c119e`.
- [C12 prerequisites](../evidence/C09/handoff.md) on migration `202612150027` cover account hierarchies, source aliases, active dimension codes and independent chart publication. The client GL remains distinct from practice accounting. The matrix now includes 188 HTTP candidates. The next change is scoped external ledger intake and inspection.

## 2026-12-15 · External general ledger import and inspection

- [Chart publication](https://github.com/nirzaf/AuditSphereJS/actions/runs/49528532093) passed all ten hosted jobs including asset publication at `3c63b29`.
- [C09 evidence](../evidence/C09/handoff.md) adds six HTTP scenarios and two Angular journeys. The matrix lists 194 candidate handlers across 970 tracked HTTP and Angular entries. Two Angular builds compared equal at both tested widths for the external GL preview and individual journal. The retained batch remains separate from any reviewer decision or conclusion on completeness.

## 2026-12-15 · External GL decisions and publication recovery

- [Run 49531004249](https://github.com/nirzaf/AuditSphereJS/actions/runs/49531004249) for `ac73e15` passed the nine verification jobs. GitHub returned HTTP 500 during publication. A publisher-only rerun succeeded and the resulting tag and both asset digests were checked. [Recovery notes](../runbooks/github-actions.md) cover the bounded retry in `096f164`.
- [C09](../evidence/C09/handoff.md) now covers independent external GL acceptance, receipt immutability, separate TB and GL selections and cross-source stale decisions. The matrix lists 196 candidate HTTP handlers. The GL receipt matched in two Angular builds at both widths. Period books and opening evidence remain prerequisites for completeness work.

## 2026-12-15 · Reporting books and evidence

- [CI recovery](https://github.com/nirzaf/AuditSphereJS/actions/runs/49532251286) passed all jobs and reported the newer main commit. [The next run](https://github.com/nirzaf/AuditSphereJS/actions/runs/49532485016) passed all ten jobs. The updated publisher confirmed both assets for `955f549` on GitHub.
- [C09 and C12](../evidence/C09/handoff.md) add reviewed book creation and four period evidence pages, bringing the matrix to 201 HTTP candidates. The GL completeness v2 calculator matches an independent .NET decimal fixture. The next workflow needs a durable operation, reviewable proof and separate decision.

## 2026-12-15 · GL completeness and independent review

- [Reporting book CI](https://github.com/nirzaf/AuditSphereJS/actions/runs/49534157122) passed all ten jobs, including the non-production web publisher.
- [C09](../evidence/C09/handoff.md) adds durable external v2 proof generation, review, approval and rejection, an optional book for single-period TB submissions and the period completeness evidence page. The matrix now identifies 207 HTTP candidates. Approved review screenshots matched in both Angular builds at 390 px and 1440 px. Later work still needs native sources, historical evidence and an independent backend differential.

## 2026-12-15 · Client evaluation and deferred evidence

- [GL completeness CI](https://github.com/nirzaf/AuditSphereJS/actions/runs/49538755825) passed all ten jobs for `0ef9bdd`. That run predates this evaluation change.
- [C06](../evidence/C06/handoff.md) reconciles all 94 existing questions with the two policy tabs. It adds an atomic answer and deferral, later scoped PDF, DOCX, JPEG or PNG evidence, one outcome review and a retained scoring revision for finalized decisions. RV-016 is still pending for authorized Partner resolution. The matrix retains 207 HTTP candidates across 970 rows. Production acceptance remains open.

## 2026-12-15 · Continuance baseline

Verified source master `cc146bdf4ff9c03e74a6d7a5c76453063ddd6092` in a separate read-only reference checkout. Target has no remote master. Fast-forwarded the default main to `96bd23cc3cfa449dc60a0f5396f96a1bf838e049` before changes. Source AcceptanceJourneyTests.cs lines 170–189 exercise a second continuance after Partner review. The target HTTP test stopped at the adverse answer in generation two.

Handoff recheck on 2026-12-15 confirmed source master `cc146bdf4ff9c03e74a6d7a5c76453063ddd6092` dated 2026-12-15 and target main `1f5e3a68167a20df14d2b300bf93737727cdd069` dated 2026-12-15. Only CONTINUE.md and two experimental mapping drafts changed since the preceding baseline. All ten jobs for 96bd23c succeeded in run 49546812910.

## 2026-12-15 · C10 mapping calculations

[Run 49548090144](https://github.com/nirzaf/AuditSphereJS/actions/runs/49548090144) passed all ten jobs and verified both published assets for 1f5e3a6 before the local changes. [C10](../evidence/C10/handoff.md) records six mapping tests, 18 .NET comparison rows and the T049 rerun. [C06](../evidence/C06/handoff.md) records the next continuance. No new candidate handlers. Next bind accepted period datasets to immutable mapping versions and exact chart and taxonomy revisions, then verify editor, preview, creation and receipt recovery.

## 2026-12-15 · Mapping history and independent review

[Hosted run 49551471667](https://github.com/nirzaf/AuditSphereJS/actions/runs/49551471667) succeeded for 585764f, including verification of both published assets. Migration 202612150032 and [C10](../evidence/C10/handoff.md) add four period mapping operations. The register now tracks 211 HTTP candidates in 970 rows. [Activation](../evidence/C07/handoff.md) and intake comparisons passed at 390 and 1440 pixels. Remaining work includes the split editor, exact version receipt recovery, chart and taxonomy disambiguation, package construction and independent backend comparisons.

## 2026-12-15 · Reviewed split drafts

[Hosted run 49553415818](https://github.com/nirzaf/AuditSphereJS/actions/runs/49553415818) passed ten jobs and verified both published assets for b4710e009fb8d10a05308bde62ae2ad412f0b575. The [split editor](../evidence/C10/handoff.md) adds four operations, bringing the register to 215 HTTP candidates in 970 rows. Next verify the scoped mapping queue, prior comparison, destination impacts and versioned approval command against the source.

## 2026-12-15 · Mapping workbench

[Hosted run 49554669717](https://github.com/nirzaf/AuditSphereJS/actions/runs/49554669717) passed all ten jobs and verified both assets for 471e9cf6d1cdfd65dc1b99ca608471666050eaa8. Source master still resolves to cc146bdf4ff9c03e74a6d7a5c76453063ddd6092. The [workbench](../evidence/C10/handoff.md) adds three handlers and brings the register to 218 HTTP candidates across 970 rows. The next C10 dependency is statement layout validation, reviewed authoring and independent publication before package composition.

## 2026-12-15 · Statement layouts

[Hosted run 49555927086](https://github.com/nirzaf/AuditSphereJS/actions/runs/49555927086) passed all ten jobs and verified both published assets for 085c5133e0147aee1ccae7a5cd8d805aa4aa5825. Five [C10 layout](../evidence/C10/handoff.md) handlers bring the inventory to 223 HTTP candidates across 970 rows. FinancialPackageBuildInputsQuery and the Angular build form require a finalized adjustment plan on the exact approved mapping dataset. The next package prerequisite is therefore C11 adjustment plan creation and finalization, including journal eligibility and reconciliation.

## 2026-12-15 · Adjustment reversal correction

[Hosted run 49557760994](https://github.com/nirzaf/AuditSphereJS/actions/runs/49557760994) passed all ten jobs and verified both assets for ccc3057dbb6ee4c40d60de2985f8e7abb3cb362a. [C11](../evidence/C11/handoff.md) corrects the balance projection after reversal and retains both references. The inventory is unchanged. Next bind client adjustments to an exact accepted source before plan selection and finalization.

## 2026-12-15 · Exact-source journal drafts

[Hosted run 49558728058](https://github.com/nirzaf/AuditSphereJS/actions/runs/49558728058) passed all ten jobs and verified both assets for 182e2a700923bd6f58bfdb44971c58acb054b8f4. [C11](../evidence/C11/handoff.md) adds the draft context, preview, save, receipt, queue, workspace and creation history, bringing the inventory to 230 HTTP candidates across 970 rows. Next implement immutable revision history for journal edits, submission, return, independent posting and source reflection before finalizing plans.

[Hosted run 49560198185](https://github.com/nirzaf/AuditSphereJS/actions/runs/49560198185) passed all ten jobs and verified both assets for 9e70d22f689add7e0f4819e30f74255b6f52c6f5. [C11 journal actions](../evidence/C11/handoff.md) add four candidate routes for a total of 234 across 970 rows. Source-bound reversal drafts, management decisions, eligibility and final plan snapshots remain open before C10 package assembly.

[Hosted run 49562087041](https://github.com/nirzaf/AuditSphereJS/actions/runs/49562087041) passed all ten jobs and verified both assets for b092814b8acdbad014e1f4d9af03cad0d620b795. [Linked reversal drafts](../evidence/C11/handoff.md) use the existing journal action routes. The 234 candidate routes remain partial inventory. Next verify the adjustment plan calculator against .NET 11 and retain the exact contributing journal revisions and balances for C10.

[Hosted run 49563033531](https://github.com/nirzaf/AuditSphereJS/actions/runs/49563033531) passed all ten jobs and verified both published assets for 69e75349b30a9fd1474f03b0037be9cfd87bd641. [C11 adjustment plans](../evidence/C11/handoff.md) add ten HTTP candidates, bringing the inventory to 244 across 970 rows. The next C10 step is to bind the approved mapping and a still-applicable finalized snapshot to one financial package build. Client management responses and differences remain open in C11.

[Hosted run 49564757086](https://github.com/nirzaf/AuditSphereJS/actions/runs/49564757086) passed all ten jobs and verified both assets for f43e0ca0a61207c18d8c01b6f9b8f115274cab53. [C10 package input and GL source discovery](../evidence/C10/handoff.md) brings the inventory to 246 HTTP candidates across 970 rows. Next implement the calculation, durable build request, worker authority recheck and redacted status. Comparative packages, specialist schedule components and line identity equivalence remain outstanding.

[Hosted run 49565949135](https://github.com/nirzaf/AuditSphereJS/actions/runs/49565949135) passed all ten jobs and verified both assets for 7623d0f973e2b95978c647795119e744ed013737. [C10 calculations](../evidence/C10/handoff.md) matched 25 .NET 11 digest pairs. No route changes. Next bind the complete request to an immutable build receipt, recheck scope in the worker and expose redacted status.

[Hosted run 49567738396](https://github.com/nirzaf/AuditSphereJS/actions/runs/49567738396) passed and verified both assets for e87b8df0113fbb7ca40d3ca2a3eb361cdfc1876a. [C10 draft packages](../evidence/C10/handoff.md) bring the inventory to 249 HTTP candidates across 970 rows. Next verify accepted GL counterpart projection, event completeness, retained source links and independent review. Presentation, approval and release remain open.

## 2026-12-15 · Workflow templates

C08 workflow templates are served at `/api/ui/practice/workflow-templates` (list, revision, draft, edit, review, publish, archive) from migration `202612150039_workflow_templates`, behind `WORKFLOW_EXPERIENCE_ENABLED` as in the source. A firm Partner drafts, a different Partner reviews the exact saved digest, and publication supersedes the previous revision; triggers lock reviewed content, keep templates and revisions retained and decisions append-only. D-P28 records the source defects not copied. Checked by `workflow-templates-ui.integration` (CI shard 2) and `workflow-templates.test`. Next: reminder rules, then resources and time (C23).

## 2026-12-15 · Workflow reminder rules

C08/C23 reminder rules are served at `/api/ui/practice/reminder-rules` (catalog, revision, draft, draft receipt, review, publish, suspend, resume, history) from migration `202612150040_workflow_reminder_rules`, behind `WORKFLOW_EXPERIENCE_ENABLED`. A Partner drafts with a request key that makes creation replayable, a different Partner reviews the exact saved digest (hashed as the source's System.Text.Json definition), publication supersedes the current revision, and suspension names the exact published revision. Triggers seal reviewed content, retain rules and revisions and keep decisions append-only. Reminder execution waits on engagement workflow tasks and is not served (D-P29). Checked by `workflow-reminder-rules-ui.integration` (CI shard 2) and `workflow-reminder-rules.test`. Next: resources and time (C23).

## 2026-12-15 · Resource planning

C23 resource planning is served at `/api/ui/practice/resources` (grid, profiles, certifications, availability, allocations, preview, commands, receipts, certification review) from migration `202612150041_resource_planning`. A firm-wide Partner plans; a reviewed command runs once against the exact basis it was previewed on and leaves an append-only receipt that the actor recovers by request hash; a firm-wide Administrator who neither holds nor recorded a certification publishes an append-only decision bound to the source digest. Triggers check every receipt against its resulting resource and current authority, and keep certifications retained. D-P30 records the reversible defaults. Checked by `resource-planning-ui.integration` (CI shard 6) and `resource-planning.test`. Next: time and practice insights (C23).

## 2026-12-15 · C10 cash source review

On 2b9be7a, added accepted general ledger allocations, cash event reconciliation and independent package review. See docs/evidence/C10/handoff.md for the tested scope and remaining differences. The matrix now reports 274 HTTP candidates across 970 inventory rows.

## 2026-12-15 · C10 cash review browser states

On a2ef8ec, extended the live intake fixture to retain unlinked coverage and compare pending and returned cash source reviews. All 52 screenshot pairs matched across 390 and 1440 px against the shared test API. See docs/evidence/C10/handoff.md for limitations.

## 2026-12-15 · C10 independent cash decisions

On 86e9f28, corrected a reproduced cross-reviewer request collision and added recovery of prior JS receipts. Independent browser decisions and the PostgreSQL upgrade rehearsal passed. [C10 evidence](../evidence/C10/handoff.md) records the 58 screenshot pairs, replay checks and outstanding digest work.

## 2026-12-15 · C10 retained FX evidence

On 6173940, added immutable FX identities and source digest recomputation. Six .NET 11 values matched and the PostgreSQL/browser and migration rehearsals passed. [C10 evidence](../evidence/C10/handoff.md) describes the tested inputs and specialist schedule gap.

## 2026-12-15 · C10 specialist preparation

On 2ab426a, implemented seven specialist profiles with actor-scoped immutable preparation receipts and corrected the displayed reporting period. Eight calculation examples matched .NET and four browser journeys passed. The matrix reports 279 HTTP candidates across 970 rows. [C10 evidence](../evidence/C10/handoff.md) distinguishes preparation from review.

## 2026-12-15 · C10 retained specialist inputs

Added read-only inspection on a7c4d86. The two Angular builds matched on amounts, provenance and blockers. [C10 evidence](../evidence/C10/handoff.md) tracks the missing audit procedure lifecycle and independent actions. The generic evidence route remains unverified across kinds.

## 2026-12-15 · C09 specialist history

On 097f00a, added the scoped period specialist schedule page and shared its retained identity checks with C10 inspection. The matrix lists 280 HTTP candidates across 970 rows. [C09 evidence](../evidence/C09/handoff.md) records API scope, tests and missing period navigation.

## 2026-12-15 · C09 period detail and C10 validation

On b20affe, implemented the [period record](../evidence/C09/handoff.md) and [shared validation status](../evidence/C10/handoff.md). The matrix records 281 HTTP candidates across 970 rows. Remaining work includes the nine-category evidence index, PBC and task records, independent decisions and source-backed package approval.

## 2026-12-15 · C09 evidence index and retained handoffs

On 8ebb9dd, added the period evidence index and three missing read routes. The matrix now reports 285 HTTP candidates over 970 rows. [C09 evidence](../evidence/C09/handoff.md) distinguishes the read-only history from source ingestion and live reconciliation, request and task workflows.

## 2026-12-15 · C09 reconciliation detail

On 14fc627, linked retained period evidence to scoped reconciliation inspection. [C09 evidence](../evidence/C09/handoff.md) records both source types, population limits, browser comparisons and remaining workflow gaps. Matrix inventory is 286 HTTP candidates across 970 rows.

## 2026-12-15 · C09 generic reconciliation preparation

On d8b98e3, implemented source selection, mandatory independent-control refusal and actor-specific historical lookup. The matrix lists 291 HTTP candidates across 970 rows. [C09 evidence](../evidence/C09/handoff.md) records the reference selection defect and separate native workflow gaps.

## 2026-12-15 · C13 valuation preparation

From 4db7b53 against cc146bdf, four partial operations bring the matrix to 295 HTTP candidates across 970 rows. [C09 evidence](../evidence/C09/handoff.md) distinguishes decimal preview and historical replay from independent control, new evidence creation and approval.

## 2026-12-15 · C13 retained valuation inspection

Target main 88423d9a06574493c1769cf0865beec6d5b869f8 and source master 6213c33cc9b7ce82fc17ce6837830517d51fb7c6. The source changes since cc146bdf did not touch accounting. The shared analysis route now inspects ECL, inventory and specialist schedules. The matrix records 296 HTTP candidates across 970 rows. [C09 evidence](../evidence/C09/handoff.md) distinguishes historical inspection from independent review. Analytical reviews and journal risk remain open.

## 2026-12-15 · C13 accounting evidence queue

Target a6799b64a83c87c178920e527427d7d6383a0f29 and source 6213c33cc9b7ce82fc17ce6837830517d51fb7c6. The matrix lists 297 HTTP candidates across 970 rows. The queue exposes four kinds of retained evidence. Analytical review, journal risk flags and audit-result links remain open. See [C09 evidence](../evidence/C09/handoff.md).

## 2026-12-15 · C13 journal-risk inspection

Target c709a4c305f0a32d8f540efa0bf7883613d7340f against source 6213c33cc9b7ce82fc17ce6837830517d51fb7c6. The existing queue and analysis endpoints now include historical journal-risk flags. The matrix remains partial pending analytical reviews, procedure links and independent decisions. See [C09 checks](../evidence/C09/handoff.md).

## 2026-12-15 · C13 analytical review inspection

Target 24da1b1ecba14dbfe09255bb06ca7a998610a91e against source 6213c33cc9b7ce82fc17ce6837830517d51fb7c6. Retained analytical reviews join the existing queue and inspection route. The matrix remains partial pending independent procedure review and historical conversion. See [C09 evidence](../evidence/C09/handoff.md).

## 2026-12-15 · C13 procedure links and eligible results

Target 975498ca54456ed9c1a02f99248a94041f9f6305 against source 6213c33cc9b7ce82fc17ce6837830517d51fb7c6. The matrix lists 298 HTTP candidates across 970 rows. [C09 evidence](../evidence/C09/handoff.md) covers reading historical links and scoped candidate selection. New links, native procedure lifecycle and accounting decisions remain open.

## 2026-12-15 · C13 accounting evidence actions

Target 094614ee6fd3b2d91fc2186ade90b8462b7a576b against source 6213c33cc9b7ce82fc17ce6837830517d51fb7c6. Four partial operations bring the matrix to 302 HTTP candidates across 970 rows. [C09 checks](../evidence/C09/handoff.md) distinguish native links and decisions from retained procedure metadata. Native workpaper and procedure lifecycle and historical conversion remain open.

## 2026-12-15 · C13 linked workpaper inspection

Target f325fac852283c1a932492e21dd7ec148b25fde6 against source 6213c33cc9b7ce82fc17ce6837830517d51fb7c6. The matrix lists 303 HTTP candidates across 970 rows. [C17 evidence](../evidence/C17/handoff.md) covers retained workpaper records and draft isolation. Native editing and submission remain open.

## 2026-12-15 · C17 workpaper commands

Target 9b675ae260805825bcaf01e57f792c1832f7affd against source 6213c33cc9b7ce82fc17ce6837830517d51fb7c6. Six command routes bring the matrix to 309 HTTP candidates across 970 rows. [Tests and gaps](../evidence/C17/handoff.md) include browser autosave, confirmation, submission and reload. Procedure advancement and legacy callers remain open.

## 2026-12-15 · C13/C17 procedure workpapers

Target 1ec6668414c58bba6e7e15c0306af8259998e3ff against source 6213c33cc9b7ce82fc17ce6837830517d51fb7c6. The 312 HTTP candidates in 970 rows include two deliberate direct-write refusals. [C17 evidence](../evidence/C17/handoff.md) distinguishes native workpaper creation and advancement from procedure result submission and independent review.

## 2026-12-15 · C16 current planning basis

Target 76a9baa against source 433671ac1c75954eae3d2bdac0cfd3413705529a, ProcedureRiskBandEvaluator and AuditPlanningService. Governance and commercial readiness now select the latest assessment before checking independent approval, currency, mapping, finalized publication, row count and zero Decimal sum. Risk assessment reads published balances. Replacement drafts suspend reliance and old risk decisions require reassessment. No migration or contract change.

Bun 1.4.5 on macOS with disposable PostgreSQL passed verify:task T087 and T088, including replacement and self-approval cases. The tb-supersession integration initially hit ECONNREFUSED on local port 9000 and passed after starting isolated RustFS and Redis. The staged snapshot passed frozen install, verify:affected (296 Bun tests), lint, contracts:check and workflow validation. No browser or live-provider acceptance. Full policy equivalence and C17 procedure commands remain open. Roll back this slice by reverting its commit.

## 2026-12-15 · C16 materiality policy replay

Target 027c985863be2325d0652da964fbe1f5051c21ee against source 433671ac1c75954eae3d2bdac0cfd3413705529a. [T088 evidence](../evidence/T088/handoff.md) covers current-policy checks before approval, risk reliance and fieldwork. No routes changed. A separately recorded manager rounding decision, historical authority verification and paired application journeys remain open.

## 2026-12-15 · C16 historical approval authority

Target 44181499a4f9a15f83787fc7b7c0f35d9d2b52cb against source 433671ac1c75954eae3d2bdac0cfd3413705529a, MaterialityEngineService.HasIndependentPartnerApprovalAsync. New and historical approvals check the target scoped MATERIALITY_APPROVE grant at the decision instant. PostgreSQL tests cover missing, future, expired, sibling and revoked authority. The initial fixture checked full readiness on a superseded import. The corrected test checks approval separately and requires readiness on the active import.

On macOS arm64, Bun 1.4.5, bun --bun run verify:task -- T086, T087 and T088 passed. The tracked snapshot passed bun --bun run verify:affected (316 Bun tests, both Angular builds), lint, contracts:check and bun scripts/verify-ci-workflow.ts. The T086 evidence records a .NET 11 comparison of the separate rounding evaluator. No schema or route change. Reverting removes the historical grant gate, so prevent approval and reliance until equivalent controls are restored. Actual historical grant migration, separate rounding decisions and browser parity remain unverified.

## 2026-12-16 · C16 persisted practical rounding

Target 83177bfe04a8e99d6523bedc4592bd7793f122f9 against source 433671ac1c75954eae3d2bdac0cfd3413705529a. [T086 evidence](../evidence/T086/handoff.md) covers the native engagement-scoped POST, migration 058, retained history and independent approval. The source UI command state, preview, actions and receipts still require their own transport and browser comparisons. The source route inventory remains unchanged.

## 2026-12-16 · C16 staff decisions and recovery

Target 98d1d7ea95086fb23a1d66f5380daea694b44b2d at 00:09 +03 against source 433671ac1c75954eae3d2bdac0cfd3413705529a. The source moved to a4bbafa0c5ab2568253fb2d74de1727f8c56166a at 00:17 +03 with three documentation changes only. The [baseline CI run](https://github.com/nirzaf/AuditSphereJS/actions/runs/49647971140) passed in 253 seconds including publication. Four shared planning routes bring the inventory to 316 HTTP candidates in 970 rows. Only rounding and approval have staff command implementations here. See [T086](../evidence/T086/handoff.md) for verification and limitations. Next connect the plan read model and source selection, then exercise calculation, risk actions and browser recovery against independent backends.

## 2026-12-16 · C16 / C17 staff audit plan

Baseline b9e08c67a820f591a8fedd06cfb9387218d130b6 (00:21 +03) passed all 15 jobs in [49650532625](https://github.com/nirzaf/AuditSphereJS/actions/runs/49650532625) including 107 integration files and 14 Playwright tests. Source master a4bbafa0c5ab2568253fb2d74de1727f8c56166a (00:17 +03). Compared AuditPlanWorkspaceQuery, MaterialityEngineService and the Angular plan. The matrix now has 318 HTTP candidates in 970 rows. The fieldwork response covers the procedure association needed by planning only. See [T086](../evidence/T086/handoff.md) and [C17](../evidence/C17/handoff.md).

Next persist calculations directly against the reviewed PeriodMapping and PeriodDataset with exact context, input digest and rationale. Carry that lineage through policy replay, practical rounding, approval, invalidation and risk routing. Keep earlier BalancePublication assessments distinguishable. Missing planning registers, full fieldwork, independent backend comparison and live operational acceptance remain open.

### 2026-12-16 · C16 mapped calculations and reliance

[Local evidence and rollback](../evidence/T086/handoff.md#2026-12-16--c16-reviewed-reporting-period) covers calculation through independent approval, routing and supersession. Baseline 45b6be0 passed all 15 hosted jobs in 284 seconds. The selector comparison and two previews share a NestJS API. Next compare the independent source workflow and implement remaining staff risk commands with reviewed inputs and receipts. Keep D18 fieldwork gating, full visual parity, migration and production acceptance open.

### 2026-12-16 · C16 staff risk identification

[Reviewed creation](../evidence/T087/handoff.md#2026-12-16--c16-staff-risk-identification) now persists the source risk narrative and significance separately from any later band. Baseline e50dcca passed all 15 hosted jobs. Both forms matched at 390 and 1440 pixels against one Nest API. Next reconcile the source assessment fields with the approved balance-based policy. Require an exact account for TE and PM comparisons, preserve significant and critical overrides, and carry the assessment ID into owner and independent Partner commands.

### 2026-12-16 · Independent C16 source run

[Reference and target API evidence](../evidence/T087/handoff.md#2026-12-16--independent-planning-api-comparison) covers source a4bbafa and target baseline 4c7aa1e. Both APIs preserved the same maximum-length multiline risk input. Source tests identified missing context on target previews. The target now includes available mapping and staff options and invalidates reviewed commands on changed accounting inputs. Four of eight staff planning actions have target execution paths. Next implement reviewed risk assessment with explicit account selection, qualitative inputs, critical override and no regression to score multiplication.

### 2026-12-16 · C16 reviewed risk decisions

Seven of eight planning commands now execute on the target. [Risk verification](../evidence/T087/handoff.md#2026-12-16--reviewed-assessment-independent-clearance-and-assignment) covers balance-based bands, clearance and staffing. Next verify procedure ownership, revision binding and LINK_PROCEDURE_RISK. Explicit account selection and D05 remain differences from the source.

### 2026-12-16 · C16 and C17 procedure risk links

All eight staff planning actions now have target execution paths. [Procedure link evidence](../evidence/C17/handoff.md#2026-12-16--reviewed-procedure-risk-links) covers stale decisions, scope, receipts, link replacement and removal. The full fieldwork workspace, controlled programme adoption, independent procedure review and comparison with migrated records remain open.

## 2026-12-16 · C14 configuration

Eight currency operations and review panel checks passed locally. See docs/evidence/C14/handoff.md for revisions, migration rehearsal, permissions and visual coverage. Remeasurement and full replacement acceptance remain open.

## 2026-12-16 · C14 remeasurement calculation

The two source hash vectors and both midpoint directions match. See docs/evidence/C14/handoff.md. The HTTP matrix remains unchanged pending scoped workflow integration.

## 2026-12-16 · Client accounting profiles and FX choices

Four new operations, 330 HTTP candidates. See docs/evidence/C14/handoff.md for exact revisions, concurrent edits, migration rehearsal, scoped choices and remaining acceptance. The remeasurement workspace, submission, inspection and approval remain open.

## 2026-12-16 · C14 retained FX workpapers

Workspace, submission, inspection and independent decision bring the matrix to 334 HTTP candidates. See docs/evidence/C14/handoff.md for concurrent reviews, migration rehearsal, exact visual comparisons, semver remediation and open acceptance.

## 2026-12-16 · Assigned accounting task owners

The accounting workspace now reads scoped task counts. See docs/evidence/C14/handoff.md for the exact profile revision journey, owner summary comparisons and authorization limits. The matrix records 335 HTTP candidates.

## 2026-12-16 · C15 group creation and membership

From main 180ef13, four consolidation operations bring the matrix to 339 HTTP candidates. See docs/evidence/C15/handoff.md for two reference cases, migration and restore, the isolated NestJS suite, 17 Angular tests and exact Chromium perimeter comparisons. D-P34 is provisional. Scope options and version creation are next.

## 2026-12-16 · C15 scope options and initial drafts

From main 32d94fd, two more operations bring the matrix to 341 HTTP candidates. See docs/evidence/C15/handoff.md for reference and target testing, exact picker screenshots, stale submission recovery, migration and rollback. Next verify the draft scope workspace and deliverable history after successful creation.

## 2026-12-16 · C15 scope workspace and ownership

From main 63f7cb6 the matrix covers 347 HTTP candidates. The staged checkout passed bun --bun run verify:affected (320 Bun tests and both Angular builds), lint, contracts:check, bun scripts/verify-ci-workflow.ts and bun audit (992 packages). See docs/evidence/C15/handoff.md for the PostgreSQL race, migration and restore, three reference cases, browser journey and limits of draft-only histories. External pack intake is next.

## 2026-12-16 · C15 retained pack review

From e455885 against a4bbafa, six external pack operations bring C15 to 18/42 partial candidates. See docs/evidence/C15/handoff.md for D-P37, migration 161, reference test, 205-line race and browser evidence. Local verify:affected, lint, contracts and audit passed. Pinning, migration of legacy digests, hosted verification and parity remain open.

## 2026-12-16 · C15 external component submission and approval

From 6cacdb6 against a4bbafa, C15 has 20/42 partial operation candidates and the matrix has 355 HTTP candidates across 970 entries. See docs/evidence/C15/handoff.md for migration 162, independent approval, stale perimeter and visual checks. Local verify:affected, lint, contracts and audit passed. Internal package validation, operational acceptance and full parity remain open.

## 2026-12-16 · C15 intercompany matching

Baseline 3900741 against a4bbafa. Submission, independent approval, paged history, unresolved exposure and approved external taxonomy suggestions bring C15 to 22/42 partial operation candidates and the matrix to 357 HTTP candidates across 970 entries. See docs/evidence/C15/handoff.md for migration 163, source and target checks, browser comparisons and limitations. Journals, runs, internal packages, acceptance and full parity remain open.

## 2026-12-16 · C15 restricted perimeter and elimination journals

Baseline 6293911 against a4bbafa. Approval, journal creation, return, resubmission and independent approval bring C15 to 27/42 partial operation candidates and the matrix to 362 HTTP candidates across 970 entries. See docs/evidence/C15/handoff.md for migration 164, exact balancing, transactional reservations, browser evidence and D-P40 differences. Translated scope approval, internal packages, calculation runs, operational acceptance and full parity remain open.

## 2026-12-16 · C15 restricted calculations and reports

Baseline e8f1738 against a4bbafa. Calculation and independent review bring C15 to 29/42 partial operation candidates and the matrix to 364 HTTP candidates across 970 entries. See docs/evidence/C15/handoff.md for migration 165, the reference hash, currentness checks and D-P41. Internal packages, translation, deliverables, migration equivalence and operational acceptance remain open.

## 2026-12-16 · C15 retained group deliverables

Baseline 1ea6339 against a4bbafa. Build, issue, archive, by-ID and latest-issued detail and download bring C15 to 36/42 partial operation candidates and the matrix to 371 HTTP candidates across 970 entries. The list reads retained summaries. See docs/evidence/C15/handoff.md and D-P42 for authority, byte integrity, replay and acceptance limits. Internal package pinning and five advanced operations still lack handlers.

## 2026-12-16 · C15 advanced schedule and execution evidence

Baseline b5c0d96 against a4bbafa. The advanced workspace, schedule submission and approval, execution and separate execution approval bring C15 to 41/42 partial operation candidates and the matrix to 376 HTTP candidates across 970 entries. See docs/evidence/C15/handoff.md and D-P43. Internal component registration, approved FX evidence, ownership hierarchies, oversight and operational acceptance remain open.

## 2026-12-16 · C15 validated package intake

6118ed8 against a4bbafa. All 42 consolidation operations now have candidate handlers (377 HTTP candidates across 970 matrix rows). The worker-backed QAR submission and missing-composition denial passed, including concurrent submission, database rejection and a two-width Chromium panel comparison. Four integration suites, 83 Angular tests, 329 Bun tests and the 108 to 168 migration rehearsal passed. See docs/evidence/C15/handoff.md. Next verify exact composition and independent review authority before allowing internal approval or downstream calculations. C15 remains partial.

## 2026-12-16 · C10 primary statement calculations

Base dfe46b3 versus a4bbafa. The two primary statements and six notes match compiled .NET synthetic output. Five focused Bun tests, 334 total Bun tests and 29 source presentation tests passed. See docs/evidence/C10/handoff.md. No change to the 377 HTTP candidates. The draft presentation still needs supplementary statements, authorized source binding, immutable revisions, artifact composition and review.

## 2026-12-16 · C10 statement draft presentation

Base c7db3c7 against a4bbafa. The worker-backed single-period draft now presents four statements and notes using an authorized published layout. The two supplementary statements matched compiled reference fixtures. The financial position table matched at 390 and 1440 pixels. See docs/evidence/C10/handoff.md for the half-even rounding correction and test coverage. There are 378 HTTP candidates across 970 rows. Next verify source identities and review chronology for the v8 builder before persisting revisions. Pin history, comparative package binding, export and approval remain open.

## 2026-12-16 · C10 source identities

Base 9546b7f versus a4bbafa. New packages persist immutable statement row identities. The v1 note digest matched both compiled .NET vectors. The worker, draft browser check and 108 to 169 migration rehearsal passed. See docs/evidence/C10/handoff.md. Next bind the full package and uncapped review history at PostgreSQL timestamp precision. The draft remains unpinnable.

## 2026-12-16 · C10 presentation source hashes

Base 133238b versus a4bbafa. Five single-period .NET manifest vectors matched, including 51 decisions and microsecond timestamps. The worker-backed draft comparison and review replay passed. See docs/evidence/C10/handoff.md. Pinning remains disabled pending verified snapshot and authority checks.

## 2026-12-16 · C10 immutable single-period drafts

Base b1199ee versus a4bbafa. Save, history and exact snapshot retrieval bring the matrix to 381 HTTP candidates across 970 rows. Concurrent save, audit, review invalidation, reload and the 108 to 170 migration rehearsal passed. See docs/evidence/C10/handoff.md. Independent content review and artifact rendering remain open.

## 2026-12-16 · C10 content review

Base dfb86dd versus a4bbafa. Independent content review adds two handlers, now 383 HTTP candidates across 970 rows. The worker-backed PostgreSQL and Chromium fixture verified return, approval, replay, preparer exclusion and historical state. The migration rehearsal passed through 171 migrations. See docs/evidence/C10/handoff.md. Candidate readiness and pinned artifacts remain open.

## 2026-12-16 · C10 draft PDF and local role correction

Base 7af07d3 against a4bbafa. A synthetic six-page statement rendered twice with identical bytes. Independent content checks leave mechanical failures unresolved. Fixed missing API grants on both retained statement tables and verified them through the 171-migration rehearsal. See docs/evidence/C10/handoff.md. Worker dispatch, immutable artifact retention and download remain open.

## 2026-12-16 · C10 worker PDF receipts

Base 75bef48 against a4bbafa. The isolated 172-migration rehearsal, affected checks, contracts, lint and synthetic browser integration passed. Concurrent downloads retained one audited PDF. Returning the source before completion blocked retention. See docs/evidence/C10/handoff.md for role provisioning, limits and open format and promotion checks.

## 2026-12-16 · C10 Excel downloads

From e6dd792 against 785f442, the worker produced a workbook matching all 89 cells in one compiled reference fixture. Open XML validation, Chromium downloads, historical retrieval, affected checks and the 173-migration rehearsal passed. See docs/evidence/C10/handoff.md for scope and rollback. Desktop Office verification remains open.

## 2026-12-16 · C10 Word downloads

Base 412bb86 against 785f442. The 174-migration rehearsal and Chromium download checks passed. One Word fixture matched the complete .NET XML tree. A second corrected one amount to the declared half-even policy. See docs/evidence/C10/handoff.md for reference versions and remaining limits.

## 2026-12-16 · C10 candidate command

Base 75bd91b against 785f442. Added staged candidate rendering and a unique PDF receipt. The 175-migration rehearsal, browser refusal, database refusal of incorrect checks and separate candidate rendering passed. Successful promotion through the full API and worker remains open. See docs/evidence/C10/handoff.md for rollback limits.

### 2026-12-16 — C10

[Approved OCI classification and candidate promotion](../evidence/C10/handoff.md) passed with a reconciled QAR fixture. Next verify composition sealing and artifact binding.

### 2026-12-16 — C10 composition

[CP-18](../evidence/C10/handoff.md) now binds three worker-rendered files to one immutable candidate. Next implement scoped formal review stages, decision history and exact composition binding in package detail and reviews.

### 2026-12-16 — C10 staff decisions

[Staff review chain](../evidence/C10/handoff.md) covers the sealed single-period composition. Next compare the reference staff review queue and client management routes, including exact scope, pagination and stale approval handling.

### 2026-12-16 — C10 staff review queue

[Staff queue](../evidence/C10/handoff.md) passed the synthetic 101-package window and browser preview checks. Next inspect signed-in client management approvals, retained composition downloads and portal access boundaries.

### 2026-12-16 — C10 and C24 client management

[CP-19](../evidence/C10/handoff.md) covers a sealed single-period client report including response loss and receipt recovery. Next compare the source package-only deterministic artifact, signing prerequisites and portal discovery. Keep signed-in decisions distinct from offline staff evidence.

### 2026-12-16 — C10 package text

[CP-20](../evidence/C10/handoff.md) matches two .NET 11 reference digests for single-period text. The next step is the durable render operation and immutable artifact read path. No HTTP inventory row changed.

### 2026-12-16 — C08 engagement workflow tasks

Engagement workflow tasks are served behind `WORKFLOW_EXPERIENCE_ENABLED`: the workspace, mapping and assignee options, creation, assignment, completion, due dates, cancellation, hold, reopening and the activity timeline, checked by `workflow-tasks-ui.integration` (D-P46). Next port task dependencies, evidence prerequisites and applicability, then the template task plan, portfolio deadlines and progress.

### 2026-12-16 — C10 staff package export

[CP-21](../evidence/C10/handoff.md) adds durable single-period canonical text rendering and scoped download. 406 HTTP candidates in 970 inventory rows. Office versions and package-only portal acknowledgement remain open.

### 2026-12-16 — C10 and C24 package acknowledgement

[CP-22](../evidence/C10/handoff.md) records a client decision on validated figures and verifies that a later sealed report starts pending. Matrix evidence now covers both branches of the existing portal routes. Office exports and comparative reporting remain open.

### 2026-12-16 — C08 statutory milestones and deadlines

Statutory milestones (read, preview and save), the portfolio deadline calendar and engagement deadline reminders are served, checked by `statutory-milestones-ui.integration` and `statutory-milestones.test` (D-P47). The calendar and reminders answer `scope.denied` while `WORKFLOW_EXPERIENCE_ENABLED` is off, as in the source. Next port task dependencies, evidence prerequisites and the template task plan.

### 2026-12-16 — C08 workflow task dependencies

- Served the dependency workspace, the receipt and the change command under `/api/ui/engagements/{id}/workflow/tasks/{taskId}/dependencies` (`practice/workflow-dependencies.ts`), with migration `202612160093_workflow_task_dependencies`.
- Completion is refused while a required predecessor is not currently complete, and reopening while a completed task requires the task. The task workspace counts unmet prerequisites for one exact task.
- Database guards keep amendments append-only and toggling, bind both saved task revisions and keep the graph acyclic and bounded. Recorded as D-P48.
- Checked by `workflow-dependencies-ui.integration` (CI shard 6) and the `workflow-dependencies` unit tests.

### 2026-12-16 — C10 staff Office exports

[CP-23](../evidence/C10/handoff.md) extends the existing artifact operation to workbook, controlled workbook, Word and PDF. The reference Open XML comparison covers all canonical lines in the sample. Comparative reporting and exact PDF visual equivalence remain open.

### 2026-12-16 — C07 annual engagement preparation

- Served `GET /api/ui/clients/{id}/annual-engagement/{sourceEngagementId}` (`commercial/annual-engagement-preparation.ts`) and the annual fields on engagement creation preview and execute, which now validate the annual reference (execute locks it).
- Milestone suggestions project the source's current statutory plan; the cutoff is never reused. Task template suggestions stay empty until the task plan lands (D-P49).
- Checked by `annual-engagement-ui.integration` (CI shard 6), the updated `engagement-creation-ui.integration` and the `annual-engagement-preparation` unit tests.

### 2026-12-16 — C10 comparative packages

[CP-24](../evidence/C10/handoff.md) verifies a 2029 package against validated 2025 figures within one engagement. Cross-engagement book compatibility has unit coverage. Full sibling-engagement journeys, combined source manifests, client approval and release remain open.

### 2026-12-16 — C10 combined source manifest and pins

[CP-25](../evidence/C10/handoff.md) binds both periods and their review histories into the staff draft. Reapproval creates a distinct revision. Sibling-engagement journeys, portal approval of comparative reports and release remain open.

### 2026-12-16 — C08 engagement budgets

- Served budget preparation and approval: the plain `budgets` and `approve` routes and the reviewed `budget-preparation` and `budget-approval` previews, commands and receipt lookups (`practice/engagement-budgets.ts`, `practice/budget-workspaces.ts`, migration `202612160095_engagement_budgets`).
- Lines are priced from approved rate cards (with STE role aliases); approval needs a different authorized practitioner. Versions, lines and receipts are append-only in the database. Recorded as D-P50.
- Checked by `engagement-budgets-ui.integration` (CI shard 6) and the `engagement-budgets` unit tests. The planning workspace read and staffing come next.

### 2026-12-16 — C08 engagement planning read

- Served `GET /api/ui/engagements/{id}/planning` (`practice/engagement-planning.ts`), so the planning tab and budget screen load: team by staffing grade, approved budget against retained time, draft and candidates for managers. Recorded as D-P51.
- Checked by the extended `engagement-budgets-ui.integration` and the `engagement-budgets` unit tests. Staffing commands stay open for a staffing-model decision.

### 2026-12-16 — C10 comparative figures in the client portal

[CP-26](../evidence/C10/handoff.md) permits current totals after both cash approvals. Internal source identities stay private. The prior review can block access again. The tested fixture uses one engagement, with sibling engagement access and sealed comparative report approval still open.

### 2026-12-16 — C25 technical library

- Served the technical library under `/api/ui/library`: catalogue, search with snippets, entry and version history, create, draft and second-approver publish (`practice/technical-library.ts`, migration `202612160096_technical_library`). Recorded as D-P52.
- Partner-and-manager entries stay hidden from other staff; entries and versions are retained and guarded in the database.
- Checked by `technical-library-ui.integration` (CI shard 6) and the `technical-library` unit tests.

### 2026-12-16 — C10 sealed comparative reports

[CP-27](../evidence/C10/handoff.md) adds the comparative basis and evidence reference to newly generated presentation snapshots and verifies the same-engagement report from linked periods through the client receipt. Exact visual comparison, sibling engagement grants and final release remain open.

### 2026-12-16 — C08 communications register

- Served the engagement communications register under `/api/ui/engagements/{id}/communication-register`: the newest-first page with follow-up staff choices, the append-only record command under the author's request key and the receipt lookup (`practice/communication-register.ts`, migration `202612160097_engagement_communication_register`). Recorded as D-P53.
- Checked by `communication-register-ui.integration` (CI shard 6) and the `communication-register` unit tests. Closing the register while a file is frozen waits on file freeze.

- C10 [CP-28](../evidence/C10/handoff.md) on abf81bd checks both cash approvals in the review queue. Verified sibling access and revocation using PostgreSQL, the worker and Chromium. Single-period work remains accessible.

### 2026-12-16 — C07 plain client contact and engagement routes

- `POST /api/ui/clients/{id}/contacts` and `POST /api/ui/clients/{id}/engagements` served beside the reviewed workspaces, sharing their authority, locks and receipt writes (`commercial/client-contact-creation-ui.ts`, `commercial/engagement-creation-ui.ts`, D-P54). Checked by `client-plain-creation-ui.integration`, with `client-contact-creation-ui.integration` and `engagement-creation-ui.integration` still passing.

- C10 [CP-29](../evidence/C10/handoff.md) on 5e8e308 verifies exact decision recovery and refusal of new comparative decisions after prior access loss.

- C10 [CP-30](../evidence/C10/handoff.md) on 7321ab6 reproduces the executed .NET nine-decision sequence and verifies stored composition links.

- C02/C10 [CP-31](../evidence/C10/handoff.md) on abc7982 closes premature access through shared capability checks and verifies the cash review boundary.

### 2026-12-16 — C03 initial installation setup

- Served `GET /api/setup/session` and `POST /api/setup/bootstrap`. The deployment-approved Microsoft identity signs in to a setup ticket and binds the first firm-wide administrator with the installation proof, once (`microsoft365/installation.ts`, migration `202612160098`, D-P55).
- Checked by `m365-installation-bootstrap.integration` (CI shard 6) against a local Microsoft sign-in stand-in. Live acceptance against a real tenant is not performed.

- C02/C08 on 192ae5c. [T021](../evidence/T021/handoff.md) verified scheduled grants against workflow tasks, partner template permissions and the fee settlement client limit.

### 2026-12-16 — C03 tenant administration workspace and connection preparation

- Served `GET /api/ui/administration/microsoft365`, `POST …/prepare`, `POST …/setup/preview`, `POST …/setup/commands` and `GET …/setup/receipts/{requestId}`. The firm-wide Administrator sees the permission matrix, the draft and setup progress; the approved installation administrator records the configured tenant and a consent-required connection; reviewed local setup labels save once per request with an append-only receipt (`microsoft365/tenant-administration.ts`, migration `202612160099`, D-P56).
- Served `POST …/connect`, `POST …/verify`, `GET /auth/m365-consent/callback` and `GET /auth/m365-consent/identity-callback`. A reviewed request starts consent at the configured tenant's admin-consent endpoint; the returned claim is followed by a nonce-bound sign-in, and consent counts as verified only for a work or school administrator of that tenant (`microsoft365/tenant-consent.ts`, D-P56).
- Checked by `m365-tenant-connection.integration` (CI shard 6) against a local Microsoft sign-in stand-in. Live acceptance against a real tenant is not performed.

### 2026-12-16 — C03 selected working site and folder templates

- Served `GET /api/ui/administration/microsoft365/resources`, `POST …/resources/save`, `POST …/templates/save`, `POST …/templates/approve`, `POST …/resources/verify` and `POST …/resources/activate`. The firm-wide Administrator saves the exact SharePoint site, library and root, saves and approves immutable folder templates, checks the exact resources plus a refused unrelated site, and activates the verified site with an approved client template (`microsoft365/selected-resources.ts`, migration `202612160100`, D-P57). Setup progress now reports the approved template and the active workspace.
- Checked by `m365-selected-resources.integration` (CI shard 6) against local Microsoft sign-in and Graph stand-ins. Live acceptance against a real tenant is not performed.

### 2026-12-16 — C03 workspace provisioning on engagement activation

- The worker now queues one `ProvisionEngagementWorkspace.v1` operation for each Partner-activated engagement while the firm has an active working site, creates the client folder and the engagement tree from the approved templates in the selected SharePoint library, tests the PBC intake folder with a disposable upload, read-back and delete, and records the client workspace as READY and the engagement repository binding with its test result (`microsoft365/workspace-provisioning.ts`, `microsoft365/selected-site-drive.ts`, migration `202612160101`, D-P58). Microsoft throttling waits five minutes and retries; refusals are kept on the operation and the client workspace.
- Checked by `m365-workspace-provisioning.integration` (CI shard 6) against an in-memory Graph library. Live acceptance against a real tenant is not performed.
- Served `GET /api/ui/administration/microsoft365/workspaces`, `GET …/workspaces/{clients|engagements}/{id}/review` and `POST …/workspaces/{clients|engagements}/provision`. The firm-wide Administrator sees each accepted client's workspace and engagement repositories, reviews one exact target against its current inputs, and provisions it with a reason; the outcome is recorded only after the same review holds again under the library lock (`microsoft365/workspace-administration.ts`, D-P58). Checked by `m365-workspace-provisioning.integration` and `m365-selected-resources.integration` (CI shard 6).

### 2026-12-16 — C03 dedicated client sites

- Served `GET /api/ui/administration/microsoft365/client-sites`. Dedicated per-client SharePoint sites are not provided (D-P59): the panel reports the policy as switched off, and every client stays in the selected working site. Checked by `m365-selected-resources.integration` (CI shard 6).

### 2026-12-16 — C03 one-command setup and outbound mail gate

- Added `bun run setup:m365` (`scripts/m365/setup.ts`, `scripts/m365/setup-lib.ts`). It signs a tenant administrator in, shows every change, and after confirmation registers the sign-in, SharePoint and mail apps with only the permissions they need, grants write on the one chosen site, writes the environment lines and secrets to the private environment file, and prints the Exchange commands that scope mail to the one sender (D-P60). Re-running it changes nothing.
- Outbound mail now refuses, before `sendMail`, a token for another tenant or app or one that carries any application role (`platform/notifications.ts`, D-P60).
- Checked by `tests/m365-setup.test.ts` against an in-memory Graph stand-in and by `notifications.integration`. Live acceptance against a real tenant is not performed.

### 2026-12-16 � C01, C02, C03 and C26 administration reads

The [administration evidence](../evidence/C02/platform-2026-12-16.md) records six new reads on the existing Angular routes, with current firm-wide administrator and session checks. The matrix counts 455 HTTP candidates across 970 rows. Full platform parity remains open.

### 2026-12-16 � C02 reviewed local grant revocation

[Administration](../evidence/C02/platform-2026-12-16.md) now covers reviewed local firm and client grant revocation, retained reasons and session invalidation on scope loss. The matrix identifies 456 HTTP candidates. Group management and new assignments are still open.

## 2026-12-16 C02 local access review

[Reviewed assignment](../evidence/C02/platform-2026-12-16.md) adds preview and assignment to the existing role dialog. The matrix records 458 HTTP candidates and 970 total rows. Full administration parity remains open.

### Local progress verification

Run `bun --bun run parity:report /path/to/read-only-dotnet-checkout` for the local commit and worktree status, exact HTTP identity comparison against that checkout, and per-area counts of mapped and unmapped operations. Without a checkout argument, it checks only the pinned inventory, not a fresh reference. It does not change either checkout or treat a route mapping as end-to-end verification or deployment.

### 2026-12-16 · C05/C06 — reviewed decline blocks proposal preparation

Compared the source `PracticeCrmService.ReviseProposalAsync` and `OpportunityAcceptanceGate.IsCurrentUnconditionalAsync` at .NET `0f5b1fbe7d8bb40e0639ce0dd763d04e47db26a9` with JS `1be726e881250a7b35df3b235386759b85bbb662`. Both require a current unconditional Partner decision on the exact opportunity. JS now gives the same actionable explanation for this refusal; the HTTP 400 and `gate.blocked` code and decision policy are unchanged.

The existing `proposals-quotations-ui.integration.ts` suite exercises reviewed decline through the real NestJS HTTP preview and command endpoints: a commercial grant alone cannot preview the Partner decision, the scoped Partner can record it, the lead shows `DECLINED` with preparation disabled, and a valid proposal request creates no record or stage change. The separate accepted-opportunity pricing case remains in the suite. This is synthetic scenario evidence, not a .NET runtime comparison, complete C05/C06 parity or a rollout. No new route mapping.

Verification: Bun 1.4.5 frozen install, `verify:affected` (401 tests, both Angular production builds), `lint`, and `verify-ci-workflow.ts` passed. The proposal/quotation suite passed locally against disposable PostgreSQL 18.6 in 6.32 seconds. Only Testcontainers startup was substituted with the loopback PostgreSQL process; the actual migrations, API, HTTP test body and assertions were unchanged. Standard CI still uses Testcontainers.

### 2026-12-16 · C06 — full questionnaire seed contract

The [reference contract checks](../evidence/C06/dotnet-questionnaire-contract-2026-12-16.md) cover every acquisition and continuance question in the domain and scoped HTTP responses against the pinned .NET seed. No route or capability status changed.

### 2026-12-16 · C08 — engagement task-plan template choices

The [scoped published-template catalog](../evidence/C08/engagement-workflow-templates-2026-12-16.md) now serves the existing plan picker. Preview, execution and PBC drafting remain open. One new mapped HTTP operation; no complete capability group.

### 2026-12-17 · C08 — engagement staffing commands

The source staffing routes are served: the plain `POST staffing` and `POST staffing/{assignmentId}/revoke`, and the reviewed `staffing-change` preview, command and receipt lookup that the existing planning page already calls (D-P61). Assignments use the four source levels; the engagement membership and engagement-scoped grants carry the access, and revocation ends the person's sessions. `engagement-staffing-ui.integration.ts` (CI shard 6) checks rank, self-staffing, identity ceiling, certification, one Engagement Partner, stale review, receipts, revocation and the database guards; `engagement-budgets-ui.integration.ts` still passes. Under Bun, `tsc -p tsconfig.tests.json` overflows its call stack on main before and after this change; it passes under Node with `--stack-size=8000`.

### 2026-12-17 · C02 — copyable access invitations

The source invitation routes are served: `POST administration/access/assign-invitation`, `GET administration/access/invitations/{id}` and `POST administration/access/invitations/{id}/copied`, which the existing role dialog and access page already call. They reuse the reviewed local assignment, so the digest, replay and grant rules are the same. Each grant gets one retained `UserAccessInvitation`, the landing link uses `WEB_ORIGIN`, copies are recorded as `ROLE_INVITATION_COPIED`, and the first signed-in request stamps first access. Differences are recorded as D-P62.

`access-invitations-ui.integration.ts` (CI shard 6) covers refusals, the atomic grant and invitation, replay, the copyable link, copy evidence, first access, revocation and the table guard. The engagement staffing and Microsoft 365 tenant connection suites still pass.

### 2026-12-17 · C02 — manual identity binding

`POST administration/access/bind-manual`, which the access page's roster form already calls, is served. It records one exact staff identity in an append-only `FirmIdentityBinding`, grants nothing, and makes the identity reviewable for assignment. The access workspace now lists unassigned identities as NO_ACCESS and splits its two views as the source does. Differences are recorded as D-P63. The access invitation integration suite covers binding refusals, creation, rebinding, workspace listing, assignment of the bound identity, self-binding, authority and the table guard.

### 2026-12-17 · C02 — administrator oversight access history

`GET administration/oversight-access`, which the administration page's oversight access panel already calls, is served. It pages an immutable `AdministratorOversightAccessEvent` table, 25 rows newest first with the source's cursor and refusals, for firm-wide administrators only. `recordOversightAccess` records one row per request before an oversight read discloses anything and refuses a conflicting retry. No oversight read records yet, because those reads are not ported; differences are recorded as D-P64. The access invitation integration suite covers recording, idempotency, conflicts, paging, cursor refusals, authority and the table guard.

### 2026-12-17 · C02 — directory and group administration decision

Microsoft directory search and binding, tenant user creation, guest invitation, managed groups and the external operation pipeline stay unported, recorded as D-P65. This deployment keeps their capabilities switched off (D-P56) and the pages already show them blocked, so serving refusal-only routes would add nothing. Staff identities reach review through manual binding (D-P63).

## 2026-12-17 · C23 — practice analytics

- Served `GET /api/ui/practice/analytics` from source `PracticeAnalyticsQuery.GetAsync` and its paging partial (`practice/practice-analytics.ts`, `practice/practice-analytics-ui-controller.ts`).
- Kept the source order of checks: missing or invalid dates (`request.invalid`), then the engagement page size and cursor (`analytics.invalid-page`), then a period of at most 800 days (`analytics.invalid`), then firm-wide Partner, Administrator or finance manager authority (`scope.denied`).
- Engagement pages select approved period time, fee agreements and posted time- and milestone-billed engagements in identity order; economics keep money as decimals, refuse mixed or unknown currencies and use the source's pro-rata billed and collected figures, the latest approved budget and the contract contribution calculator.
- Department utilization uses the resource grid's working-day capacity less recorded unavailability; task, workload and phase counts and the source definitions are served as written.
- Recorded staff cost, review chronology and client wait follow the data held here, as D-P66 records.
- Checked by `practice-analytics-ui.integration` in CI shard 6.


## 2026-12-17 · C06 — acceptance evidence formats (source 10018fb, 0f927e4)

- Question uploads now admit legacy Word (.doc) files. The server parses the compound file and refuses VBA storage, templates, encrypted files, embedded objects and a missing table stream.
- Every PDF upload is screened for active content (JavaScript, launch, submit, import, remote go-to and URI actions, embedded files, rich media, XFA and forms), including inside compressed object streams. Anything it cannot read is refused.
- Screened PDFs preview inline beside images; Word files stay downloads. Any question accepts an optional upload.
- Kept: required evidence still blocks approval, with the deferral flow, per the stakeholder changes (D-P67).
- Checks: 19 new unit tests; client-acceptance-ui and client-assessment-ui integration tests; unit 505/505; UI 2432/2432; tsc, lint and contracts clean.


## 2026-12-17 · Acceptance checklist evidence journeys (Duet task 1)

- Component tests now cover the three evidence requirements, deferral with a saved answer, a later attachment clearing the outstanding state, and keyboard return from the summary to the file input.
- The deferral help text and the unsupported-file alert are announced with their controls. Claim and handoff: docs/parity/handoff/2026-12-17-acceptance-evidence-checklist.md.
- Not performed: real-browser comparison at 390 px and 1440 px (no browser in this checkout).


## 2026-12-17 · Global search and client hierarchy checks (Duet tasks 2 and 3)

- Search shortcut and out-of-order responses are covered by component tests; no change to search.ts was needed.
- Client hierarchy now drops previously authorized rows when a page or workspace read is refused (401 or 403) and keeps the last page on a transient failure. Handoff: docs/parity/handoff/2026-12-17-search-and-hierarchy.md.
- Not performed: real-browser layout at 390 px and 1440 px.


## 2026-12-18 · Operator commands for background operations (D-P68)

- Administrators can preview, review and then re-arm, cancel, approve a recovery restart or lift quarantine, each with an immutable command event and receipt; the same request replays its receipt and changed intent is refused.
- Firm safety state is now persisted for every firm, the runtime page reports it, and a quarantined firm makes no provisioning calls.
- Re-arm and cancel cover Microsoft 365 workspace provisioning only; other kinds show why they are handled in their own workspace.
- Checks: new unit and PostgreSQL integration tests; tenant connection, workspace provisioning and access invitation integration tests; unit 528/528; tsc, lint and contracts clean.
- Not performed: real-browser layout at 390 px and 1440 px.

## 2026-12-19 · Bun 1.5.0 runtime upgrade

- Pinned `packageManager`, `engines.bun`, `bun-types` and the lockfile to Bun 1.5.0; all six CI setup steps and the Docker image digest now use 1.5.0. `bun-types@1.5.0` is an explicit `minimumReleaseAge` exception because the runtime and its types were published on 2026-12-18 inside the 24-hour age floor.
- Bun 1.5's rewritten DEFLATE codec changes compressed bytes. Regenerated the three TB XLSX fixtures and their manifest digests only; the decompressed ZIP parts, CSV files, entry order and non-digest manifest fields are unchanged. See [the upgrade evidence](../evidence/T017/bun-1.5-upgrade-2026-12-19.md) and [T042](../evidence/T042/handoff.md).
- Local macOS arm64 verification: `verify:affected` 566/566 tests and both Angular production builds, `test:unit` 566 Bun + 97 web tests, fixture `--check` 10 files / 5,171,052 bytes, CI-policy and install-policy checks, lint and `bun audit` (992 packages, no findings) passed. Hosted verification follows on the pushed commit.

## 2026-12-19 · Outbound mail authority gap
- Gap recorded: outbound mail does not recheck recipient or requester authority at delivery, where the source mail handlers do (`docs/parity/handoff/2026-12-19-outbound-mail-send-time-authority-gap.md`). Affects AC-32 and AC-50.
- Commercial mail delivery (source CommercialMailDeliveryHandler): queued proposal, receipt and voucher emails are now sent by the worker with the retained artifact attached and the recipient rechecked at dispatch; attempts are retained in `CommercialMailDeliveryAttempt` (migration 202612190001). Checked by `apps/api/tests/commercial-mail-delivery.integration.ts` (passes; fails when the recheck is removed).
- Release now requires the Partner-verified signed scan of the current representation letter (the latest draft version, by deliverable and content hash), as the source bundle check does; before, a scan of a replaced letter still allowed release. Checked in `apps/api/tests/audit-release-archive-ui.integration.ts` (fails without the fix); the other four release suites still pass.

## 2026-12-19 · AC-16 opening-bridge residual

- `ClientPeriodRollforwardReceipt` now stores `residual` and `status` (`RECONCILED`/`UNEXPLAINED`, with database checks) and no longer refuses a differing opening. Independent bridge approval refuses an unexplained residual with `409 gate.blocked`. Both the period-maintenance roll-forward and the external reporting-period roll-forward persist the residual; the receipt response exposes it.
- Extended the [AC-16] maintenance integration test (residual 25.500000 → UNEXPLAINED, approval refused, no review row) and revised the external lifecycle test's expected 0.000001 difference to UNEXPLAINED instead of 400. See [the claim](handoff/2026-12-19-opening-bridge-residual-claim.md) and [evidence](../evidence/C17/opening-bridge-residual-2026-12-19.md).
- Checks: build:server; both period integration suites 1/1; `verify:affected` 566/566; migration applied from 290 migrations on Testcontainers PostgreSQL 18.6. Still open for AC-16: package/comparative evidence and the accounting-workspace bridge read.

## 2026-12-19 · AC-35 stored-byte tamper visibility

- The existing [AC-35] deliverable suite now corrupts the retained report bytes/digest (temporarily disabling the append-only trigger), verifies that the staff signature route reports ALTERED, restores the exact bytes and confirms the valid state again. See [the claim](handoff/2026-12-19-ac35-stored-tamper-claim.md).
- Checks: AC-35 PostgreSQL/Fastify suite 1/1 pass. Still open: object-storage tamper visibility and linked reissue/supplementary history.

## 2026-12-19 · AC-07 and AC-11 evidence closed

- Client relationship create/revoke now advances both clients' input generation inside the locked command. AC-07 coverage uses the real ownership command, checks CURRENT→STALE onboarding risk, renewals content, fresh continuance/annual-preparation requirements and unchanged prior-year sign-offs.
- AC-11 coverage now includes a recorded public holiday, two-engagement conflicting allocations and a changed statutory deadline with both revisions and earlier planning receipts retained.
- Evidence: [handoff](handoff/2026-12-19-ac-07-ac-11-ownership-calendar-gap.md); tagged tests passed locally (acceptance-commercial, client-relationships, resource-planning, statutory-milestones).

## 2026-12-19 · AC-14, AC-13, AC-43 and AC-46 evidence

- AC-14 is now implemented and verified through the HTTP upload/queued-validation path (repeat raw and normalized duplicates, independent acceptance at the next generation, immutable accepted decision, pending validation count); the earlier DB-level evidence remains. AC-13 adds HTTP preview refusal messages and source lineage, but the older single-file upload remains a decision question.
- AC-43 adds five cross-firm download-route swaps (deliverable bundle, PBC PDF, management letter, representation, representation scan) with no leaked headers or bytes. AC-46 adds wrong-tenant consent/token and unassigned-site provisioning refusals and documents the ADR-0006 staff Full-Control residual boundary. Both remain Partial pending live provider acceptance; the AC-43 swaps do not use seeded other-firm artifacts.
- See the [AC-13/14 handoff](handoff/2026-12-19-ac13-ac14-http-evidence.md) and [AC-43/46 handoff](handoff/2026-12-19-ac-43-ac-46-download-tenant-boundary.md).

## 2026-12-19 · AC-24 SRM staleness and AC-52 unavailable completion

- Completion reads and Manager review now project explicit Summary Review Memorandum staleness (materiality/workprogram/source/mapping reasons) and mark affected gates STALE; the procedure-amendment and source/mapping-change paths, rework/recompile/approval recovery, retained SRM versions and stale release blockers are covered by the [AC-24] suite. AC-24 is recorded Implemented and verified.
- Unsupported service routes now receive an explicit serviceRouteAvailability UNAVAILABLE response and a single UNAVAILABLE completion gate with no opinion types, signing readiness or deliverables. AC-52 remains Partial pending a dedicated Angular/browser assertion.

## 2026-12-19 · AC-18, AC-20 and AC-21 evidence closed

- AC-18 now has a real concurrent period-activation race: one ACTIVE winner, one 409 generation.stale loser, one event/receipt and a replay. AC-20 adds bank, payables, fixed-asset and inventory schedules and preserves a one-micro-unit unresolved payables difference through review while approval is refused. AC-21 adds changed-population TB sampling staleness/refusal and duplicate sampling-unit refusal through the API/database. All three are recorded Implemented and verified.

## 2026-12-19 · AC-39 no-charge time and unavailable metrics

- Approved non-billable native time now counts in actual/total hours and budget variance but not utilization or standard value; priced-time snapshots can be null together so missing-rate entries yield null standard value, realization and contract contribution rather than zero; time-entry list days/weeks/totals propagate null and the contracts/OpenAPI are updated. Migration 202612190003 adds the nullable snapshot pair and guards.
- AC-39 is recorded Implemented and verified via [acceptance-practice-economics-ui.integration.ts] and the [AC-39 handoff](handoff/2026-12-19-ac-39-no-charge-missing-rate.md). D07 revenue policy remains pending.

## 2026-12-19 · AC-54 forged role/gate and worker approval proof

- The existing [AC-54] commercial onboarding suite now drives one protected LOCK_ARCHIVE operation through the early-lock UI controller (real staff session + XSRF), the lifecycle API and the real scheduled-deadline worker chain. Forged role/capability/gate/actor keys, missing authority, wrong staff role, missing Partner assignment and stale digests are all refused; the worker uses the recorded release transition and actor and cannot invent approval. 71 assertions; 14 domain-boundary tests stay green. See [the claim](handoff/2026-12-19-ac54-forged-access-worker-proof.md). AC-54 is recorded Implemented and verified, with controller-level interface and seeded-release-transition limits noted.

## 2026-12-19 · AC-03, AC-30, AC-45 evidence; AC-16 read and AC-44 recipient recheck

- AC-03: linked immutable engagement-letter amendment, renewed acceptance and START_FIELDWORK terms gate are implemented and tested; AC-03 is recorded Implemented and verified.
- AC-30: report opinions are now PDF bytes; signing resolves configured certificate/video mode, fails closed for unusable required certificates, signs and verifies the PDF, and completion/verification reflect the certificate state; recorded Implemented and verified (D06/PAdES/LTV limits noted).
- AC-45: authorized reconciliation of UNKNOWN command/background operations with evidence and audit is implemented and tested; recorded Implemented and verified. AC-44 recipient snapshot recheck is added; AC-44 stays Partial for stale publication leases/M365. AC-16 now exposes retained opening bridges in the workspace read but stays Partial for package/comparative proof and a UI revalidation mismatch.

### 2026-12-19 · AC-03 index follow-up

- Migration 202612190004 recreated the quotation-document unique index with a broader predicate than the old index, which made payment vouchers/receipts unique per quotation version and caused a second fee payment to fail as idempotency.conflict. Migration 202612190005 restores the original scope (QUOTATION, COMPREHENSIVE_PROPOSAL) while the letter-root index remains; the AC-04/05/21/32/50 fee-payment suite passes again (1/1).

## 2026-12-19 · Goal round 1: AC-32, AC-36 and AC-34 progress

- AC-32 is recorded Implemented and verified: release issue queues a portal-link DELIVERABLES notice in the release transaction; dispatch rechecks current recipient authority, ambiguous sends stay UNKNOWN and reconcile only with evidence. AC-36 is recorded Implemented and verified: component period/framework/basis alignment is enforced at pin and run (HTTP + DB trigger) and a precise runBlocker disables the Angular Run action.
- AC-34 now exposes OVERDUE, failed-deadline rearm, and a validated rearm-to-freeze path; it stays Partial for the scheduler hold edge and missing Angular OVERDUE/rearm display. AC-16 gains comparative restatement/opening-bridge selection refusals and bindings; it stays Partial because no completed package was built from them and the UI revalidation branch still mismatches RECONCILED status.
- Migration 202612190007 adds worker SELECT grants for ClientPeriodRestatement, ClientPeriodRestatementApproval and ClientPeriodRollforwardReceipt; the period-intake suite passes again after the comparative worker read.

### 2026-12-19 · AC-36 CI isolation fix

- The new AC-36 incompatible-period test was extracted to its own `consolidation-period-alignment-ui.integration.ts` (the consolidated fixture creates a fresh database per test, and the second fixture call reused the first call's cached DB URL under bun test). Registered it in package.json test:integration and CI shard 3; both consolidation files pass.

### 2026-12-20 · M3-08 reviewed consolidation

- `59d9fbcb` replays domestic internal allocations. Its original CI run was superseded. The containing [run 50622004310](https://github.com/nirzaf/AuditSphereJS/actions/runs/50622004310) passed.
- `8408b966` retains and restores internal group reports with current source access. [Run 50622629807](https://github.com/nirzaf/AuditSphereJS/actions/runs/50622629807) passed.
- `200e1778` checks aligned mixed-source group execution and unchanged component records. `bb228b83` enforces signed exposure, residuals and access for mixed matching. The individual CI runs were superseded.
- `f9a4252f` binds approved zero closing reserves to adjacent foreign openings. [Run 50624941009](https://github.com/nirzaf/AuditSphereJS/actions/runs/50624941009) contains all three changes. See the [C15 evidence](../evidence/C15/handoff.md) for local PostgreSQL, browser, migration and regression results.

M3-08 stays partial. The qualified group-reporting owner must confirm how to account for a nonzero opening against complete current balances and how to allocate translated amounts under partial ownership. Preserve the current refusals. D01–D10 interim boundaries remain in force. Live delivery, retention and custody still need their own acceptance records. The 42 route candidates do not change the 283/314 verified count.

## 2026-12-21 — M2-05

- From `292f82f1` with upstream `68150d41`, [complete published firm templates](../evidence/T093/handoff.md#2026-12-21--m2-05-complete-firm-templates) supplement the mandatory programme. Verified on synthetic data with PostgreSQL and Chromium. Industry variations and live workspace checks remain open.

## 2026-12-23 — M4-08 restricted worker freeze

- From `6e17248`, the local worker role can read only the release columns the [automatic archive freeze](../evidence/T131/handoff.md#2026-12-23--restricted-worker-final-freeze) needs. The PostgreSQL deadline suite now runs the final freeze under that role. M4-08 stays partial and the 283 of 314 count is unchanged.

## 2026-12-23 — Administrator access under the restricted API login

- From `c3ac373`, [administrator access review, binding, invitations and oversight history](../microsoft365/permission-matrix.md#2026-12-23-administrator-access-under-the-api-login) pass under the provisioned `auditsphere_api` password login. Lifecycle step A stays partial and the count is unchanged.
- A static comparison of service database calls with the provisioned grants found further refusals outside the administrator screens, including budgets, engagement staffing, the technical library and invoice payment terms. Most integration suites connect as the database owner and cannot detect this. Each needs verification under the API or worker login.

## 2026-12-23 — Library and communication register under the API login

- From `1090210`, the [technical library and communication register](../evidence/T156/handoff.md#2026-12-23--restricted-api-login-library-and-communication-register) work under the `auditsphere_api` password login. Other refusals listed there remain open. The count is unchanged.

## 2026-12-23: Revision 2.3 decision adoption recorded

- [D02 to D10 are recorded as adopted](../decisions/R23-owner-adoption-2026-12-23.md) under `R23-` ids in the decision register. D01 is `PENDING_SIGNATURE`: both of its approver blocks still read Pending. Five legal and firm checks stay open.
- Adoption changed the rules the software must meet. D01 to D07, D09 and D10, plus M2-03, M2-06, M4-06, M5-02 and M5-04, move to Partial until implemented or confirmed. D08 was already Partial. The verified count is 269 of 314, down from 283.
- D04: [every new sample states a tolerable misstatement](../evidence/T088/handoff.md). The partner-approved profit normalisation workflow remains open, so D04 and M2-06 stay partial.

## 2026-12-23: R23-D09 quality partner

- From `096541f0`, [the quality partner decides on quality reviews and appoints the reviewer](../evidence/C19/quality-partner-2026-12-23.md). D09 and M2-03 are verified locally.
- M2-06 returns to verified. Its remaining condition, the partner-approved profit normalisation under D04, was completed on 2026-12-23 but the crosswalk had not been updated.
- The verified count is 275 of 314.

## 2026-12-23 — Suites under the deployed logins

- From `0f07ad35`, every integration suite serves requests and runs worker jobs with the [rights of the deployed logins](../evidence/T156/handoff.md#2026-12-23--restricted-logins-remaining-refusals). That exposed refused flows, among them client portal terms, issuing a completed release and queued mail, which now work.
- Open: Microsoft 365 setup under the API login is an owner decision, and automatic fee-invoice drafting (off by default) waits for D01.
- The verified count is unchanged at 275 of 314.

## 2026-12-23 — Four services and independence (D03)

- From `7fc05504`, accounts preparation is the fourth contracted service, and [another service to an audit client is checked](../evidence/C06/service-independence-2026-12-23.md) at activation, staffing, reviewer appointment, signing and report authorization. D03 stays Partial: the firm has not approved report wording for the three services without an opinion.

## 2026-12-23 — Missing Critical confirmation replies (D05)

- CI run 51413756566 for `aa10dd6e` failed the screen check: the new independence panel was wider than a phone. [Corrected](../evidence/C06/service-independence-2026-12-23.md#correction-the-panel-was-too-wide-for-a-phone) in `61551008`, with a stricter width check.
- From `61551008`, [a missing Critical reply blocks only an unmodified opinion](../evidence/C17/d05-missing-critical-reply-2026-12-23.md). The Partner records a qualified opinion or a disclaimer for the exact missing cases, and nothing is signed before the quality review. Bank, custodian and lawyer cases start as Critical and cannot be lowered once approved for sending.
- D05 is verified locally. M3-06 stays Partial because no confirmation has been sent to a real third party. The verified count is 276 of 314.

## 2026-12-23 — Staff limited to assigned engagements (D08, first part)

- From `4f8f1fa3`, [staff open only the engagements they are assigned to](../evidence/C02/d08-assigned-engagements-2026-12-23.md). A new test asks every engagement route in four roles as a person who is not on the team, first with rights on their own engagement and then on the whole firm.
- Leaving the team now ends access even when a notification was sent. No staff right on SharePoint can be configured from the application.
- A place in a group for group accounts no longer opens a member's approved package. Its engagement team offers it.
- The whole test pack was replayed as an unassigned colleague; what stayed open is listed in the evidence for the firm to confirm.
- D08 stays Partial. Next: closed files read-only everywhere, a second sign-in step for client contacts and the quarterly access review. The verified count is unchanged at 276 of 314.

## 2026-12-24 — Closed files are read-only (D08, second part)

- CI run 51476880520 for `af2f0c7d` passed on `main`.
- [The database refuses every change to a closed engagement file](../evidence/C20/d08-closed-files-2026-12-24.md), for every command, worker job and login. 203 tables are protected. The others stay open for a listed reason, and a test fails when a new table has neither.
- A person reads why the change was refused. Client downloads end when the file closes.
- D08 stays Partial. Next: creating a client contact's login, a second sign-in step and the released bundle in the client portal, then the quarterly access review. The verified count is unchanged at 276 of 314.

## 2026-12-24 — A client's first engagement and the one of the next year

- [A new client can now get its first engagement in the application](../evidence/C07/first-and-next-engagement-2026-12-24.md). Preparing a client needed a place on its team, which a client without engagements does not have.
- Another partner chooses the Engagement Partner on a new page, because nobody may choose themself. A firm with one partner still cannot; that is a question for the firm.
- The second engagement of a returning client opens for work. Every accepted proposal has its own portal record; the migration adds the missing ones.
- A new test takes one client from the lead to an active engagement for two years through the complete application.
- AC-06 stays Partial. Next: starting next year's evaluation must not block the engagement that is still open, then client logins created by staff and a portal for several engagements. The verified count is unchanged at 276 of 314.

## 2026-12-24 — Next year's evaluation and this year's audit

- [Evaluating or accepting a client for a later year no longer stops the engagements that are still open](../evidence/C06/next-year-evaluation-2026-12-24.md). A decision against the client still does, and so does a changed fact, until the Partner accepts the work again.
- Open question for the firm: whether a new or changed contact should count as such a fact.
- AC-06 stays Partial. Next: a client portal for several engagements, then client logins created by staff. The verified count is unchanged at 276 of 314.

## 2026-12-24 — A client with two open engagements

- CI run 51507722655 for `182cd1d0` passed on `main`.
- [A contact with several open engagements chooses between them in the portal](../evidence/C24/portal-engagement-choice-2026-12-24.md). Until now the portal closed completely as soon as the second one opened.
- The new browser test found two older faults, both fixed. The client's request list failed when uploads were on. [Every check read and parsed the signed letter again](../evidence/PERF-01/signed-letter-check-2026-12-24.md); the client's start page now takes 0.6 instead of 2.7 seconds.
- AC-06 stays Partial. Next: client logins created by staff, then the second sign-in step. The verified count is unchanged at 276 of 314.

## 2026-12-24 — Logins of client contacts

- [A client contact now gets a login in the application](../evidence/T073/client-logins-2026-12-24.md). Until now it had to be written into the database. The paid advance opens the login of the audit liaison and asks for a sign-in link by e-mail; administrators open, renew and end logins on the page Users & Access.
- One login opens one company. It stops with its contact, and ends when the contact gets another address.
- No e-mail was sent to a real mailbox: the tenant has no consent and no sender for it yet.
- AC-06 stays Partial for the live Microsoft 365 checks. Next: the second sign-in step of client contacts, then the released bundle in the client portal. The verified count is unchanged at 276 of 314.

## 2026-12-24 — Client contacts sign in with a second step, and get their final documents

- [A client contact signs in with a password and a code from an app on their phone](../evidence/T073/client-second-step-2026-12-24.md). The e-mailed link alone no longer opens a login.
- [The portal lists the released final documents until the engagement file closes](../evidence/C20/client-final-documents-2026-12-24.md). Until now nothing in the portal led to them, and after the last release the portal turned the client away.
- Every existing client contact needs a new link after the update, and the API needs the secret `PORTAL_SECOND_STEP_KEY`.
- AC-06 and AC-32 stay Partial for the live Microsoft 365 checks. Next: the quarterly review of access rights. The verified count is unchanged at 276 of 314.

## 2026-12-24 — Access rights every quarter, and where client data is kept

- [An administrator confirms everybody's rights once a quarter](../evidence/C02/access-review-2026-12-24.md), never their own. A quarter without a review stays visible.
- [A firm-wide Partner records where client data is kept](../evidence/C02/client-data-place-2026-12-24.md) before any engagement letter is written. Outside Qatar, the letter tells the client.
- The adopted operating targets are recorded: 25 staff and 20 client users, 99.5% availability a month, 15 minutes of data loss, 4 hours to recover. None is proven, because there is no staging environment yet.
- D08 stays Partial for that proof, the hosting place and the tenant checks. Next: D07, dated VAT settings and revenue on release. The verified count is unchanged at 276 of 314.

## 2026-12-24 — VAT with a start date, and fees that become income on release

- [Finance records a dated VAT rate and the ledger accounts, and a Partner confirms them](../evidence/C22/r23-d07-invoice-accounting-2026-12-24.md). Fee invoices show net, VAT and total.
- The fee stays an advance, a liability, until the final documents are released. Finance then books it as income and names the clause of the letter.
- Credit notes, write-offs and refunds need a Partner who did not ask for them. Only a Partner approves time that is not charged.
- D07, M5-02 and M5-04 are verified. Next: D01, the balance invoice after release. The verified count is 279 of 314.

## 2026-12-24 — The released report drafts the balance invoice

- [The Engagement Partner's authorization of the report drafts the balance invoice](../evidence/C20/r23-d01-balance-invoice-2026-12-24.md) when the advance is paid. Finance posts it and the final bundle ships with it. Before this, a client of the fee-agreement flow could not receive the final bundle.
- A signed letter that names another day wins. Finance records its clause.
- Overdue fees of earlier work need the Partner's assessment before the next report.
- M4-06 is verified. D01 stays open, as a pending owner decision, until the engagement partner and the finance owner sign the rule. Next: D06, certificate signatures. The verified count is 280 of 314.

## 2026-12-24 — Audit reports signed with the Partner's own certificate

- [In live use the Partner signs each report personally](../evidence/C20/r23-d06-report-certificates-2026-12-24.md) with a provider's certificate and a trusted timestamp, after a multi-factor confirmation. The server asks the provider whether the certificate is cancelled. Until the first certificate is live, the signed and stamped paper original is recorded.
- The report now names the client, the period, the opinion and the Partner. Before, it held record numbers only.
- D06 is verified against a test provider. M4-05 stays Partial until a file of the firm's real provider is tested. Next: the remaining partial entries. The verified count is 281 of 314.

## 2026-12-24 — Foreign subsidiaries keep their translation reserve

- [The next year continues the approved reserve](../evidence/C15/m3-08-translation-reserve-2026-12-24.md) of each foreign subsidiary. Before, a second year was possible only if exchange rates had not moved. Equity keeps its earlier translated amounts and only its changes use a dated rate.
- The database and the offline restore check the carried reserve. Three consecutive years are tested, one of them on the screen.
- M3-08 is verified. Partial ownership, acquisitions and nested groups stay closed under D10. Next: the remaining partial entries. The verified count is 282 of 314.

## 2026-12-24 — The Partner can send work back to fieldwork

- [A plan change after the manager's approval no longer strands the engagement](../evidence/T088/m2-07-return-from-partner-2026-12-24.md). The Partner returns it, renews the plan, and records the opinion and signature again after the new review.
- M2-07 is verified. Every other partial entry now waits on Microsoft 365, e-mail, staging, the certificate provider or a professional sign-off. The verified count is 283 of 314.

## 2026-12-24 — The Partner can withdraw a report before delivery

- [A plan change after the report is authorized no longer blocks delivery for good](../evidence/T088/m2-07-withdraw-report-2026-12-24.md). The Partner withdraws the report, and plan, review, opinion and signature are given again.
- [Product choices left to the implementer](../decisions/D33-delegated-product-choices.md) are recorded, with what still needs a named person. The verified count stays 283 of 314.

## 2026-12-24 — Installation and Microsoft 365 setup with real database rights

- [A separate setup login](../evidence/C17/setup-login-2026-12-24.md) makes installation and setup changes possible on a server. `db:grants` applies the database rights there.
- Archive copies can be registered and requested with the everyday login. The verified count stays 283 of 314; lifecycle A waits on a live tenant.

## 2026-12-24 — Settings centre

- [Business rules change in the application](../evidence/C02/settings-centre-2026-12-24.md), per firm, service or engagement, within the requirements, with history, restore, export and import. A checklist shows what the firm still has to fill in. The verified count stays 283 of 314.
- [Automatic fee invoice drafts](../evidence/C07/automatic-invoices-2026-12-24.md) are switched on and off by a Partner in the application, without server variables or a restart.
- [An installation serves its own interfaces](../evidence/C02/web-files-2026-12-24.md). Before, nothing served the main workspace, and the security headers would have blocked its styles.
- The forms of the earlier workspace that saved nothing are replaced by links to the screens that do ([module coverage](../evidence/UI-MODULES.md)).
- [What a live installation needs](../evidence/C02/live-installation-2026-12-24.md): administrators give people their role, a Partner approves the portal terms, and the workflow parts are on by default. A walk through one whole audit on the real routes found these gaps. It goes on, and it shows that some suites had used rights and records that no installation can create.
- [One audit from the enquiry to the closed file](../evidence/C17/whole-audit-2026-12-24.md) now runs through the real routes and screens as a permanent suite. On the way the representation letter, the steps after fieldwork, the stage panel, the progress lists and the release page became usable, and a report can no longer be signed without approved statements and the checked letter. The count stays 283 of 314: line 122 of the checklist had been claimed before it was fully true.
