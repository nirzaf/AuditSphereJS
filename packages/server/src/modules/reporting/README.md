# Reporting

Reporting owns client statement layouts and their command receipts. The broader reporting domain includes financial statement snapshots, opinions, deliverables, release and archive. These workflows remain open. Review notes belong to fieldwork under D21 and DN-08.

## Statement layouts

- `layout-controller.ts` serves the authenticated client catalogue, detail, draft, publication and receipt routes. `layout-workspace.ts` enforces client-wide grants, membership, author ownership, session generation and independent publication.
- `StatementLayout` stores one bounded definition per client, framework, name and version. The author can correct an unpublished draft against its reviewed hash. Correctable errors retain DRAFT status. Valid lines produce VALIDATED. A separate publisher must review that hash and give a reason. PUBLISHED rows are immutable. A successor must name the latest published predecessor.
- `StatementLayoutReceipt` retains the request and result for each revision. A deferred constraint requires the receipt in the same transaction. Recovery is scoped to the firm, client, actor and session generation.
- `statement-layout.ts` validates references, cycles and duplicate taxonomy contributions. It evaluates signed amounts separately from display signs. Publication currently supports financial position, profit or loss and OCI without ratios.

Reporting uses platform services and browser-safe contracts. It may not access another module's internals or mutate another module's owned records. It publishes and consumes no events yet.

Run `bun test packages/server/tests/statement-layout.test.ts` and `bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts`. The optional live comparison uses RUN_INTAKE_BROWSER=1 and the builds described in docs/parity/handoff/CONTINUE.md. See docs/evidence/C10/handoff.md for verification limits.

Functional source is docs/requirements/CURRENT.md with decisions in docs/decisions/register.json.

## Draft financial packages

Reporting owns immutable FinancialPackageBuild requests and FinancialPackage drafts. A staff preparer queues an approved mapping and finalized plan for the same accepted dataset. Identical requests for the same preparer and input generation recover the operation ID. Only the initiator can poll the redacted status. The fieldwork public facade checks scope and freshness and reconstructs adjusted balances and mapping allocations. The worker checks authority and generation again before saving the draft, operation outcome and service audit together. An unallocated movement keeps the package in REVIEW_REQUIRED. Approved presentation, independent source review and release are separate gates.

Run `bun test packages/server/tests/package-calculation.test.ts` and the period-intake suite above. Reprovision local roles after migration 038.

## Period records and package validation

The period record uses a repeatable-read snapshot, the fieldwork period scope and the most recent completed package for an authorized engagement and exact reporting period. Its mapping comes from the same build. The API rechecks the scope before returning. The earliest non-closed retained PBC request matches the client and both reporting dates. Open and in-progress tasks match the exact period ID. Owner names require visible membership. A retained handoff confers no approval authority.

Package detail and period labels share the eleven required build checks from FinancialPackageValidationReadiness. Missing supplementary evidence or a missing, duplicate or failed required check keeps the package in REVIEW_REQUIRED. VALIDATED describes only the retained build. It confers no permission to review, approve or release.

The componentPackages facade exposes paged package headers from completed builds to an authorized group workspace. Keep the required checks in package-validation.ts and validated_component_packages aligned. Build validation cannot authorize a composition or release.

## Primary statement calculations

The pure primaryStatements function evaluates a validated layout with separately scoped current and optional comparative balances. Its caller must resolve the published client and framework layout, authorize each package, and provide only the notes and disclosures for that period. Keep canonical and note amounts at six-decimal precision. Apply whole-unit half-even rounding only to displayed primary rows. An absent comparative stays null. Draft disclosures carry no approval authority.

Run bun test packages/server/tests/primary-statements.test.ts for the .NET fixture and refusal cases. The calculator alone cannot produce a complete presentation, authorize pinning or establish artifact integrity.

## Draft presentation

GET /api/ui/accounting/packages/:packageId/presentation uses the package review scope and reads one completed worker result through a published layout of the same client and framework. An optional layoutVersionId selects a specific published version. The request, supplementary data and layout digests are checked before presentation. Source review is read again before returning the draft.

The equity statement uses the same transfer movements as request validation. The cash statement uses the same indirect cash-flow classification as the build. Missing sections, unresolved source links and absent FX review remain explicit. Cash and equity schedules preserve exact decimal strings. The client rounds displayed amounts half-even.

For single-period packages with retained identities, noteSourceManifestHash covers notes, disclosures, period, book, cash, allocations, equity, transfers, FX and all cash review decisions. The scoped query preserves UTC microseconds and checks the latest decision against the review view. Older packages without retained identities still return a null hash. Only a preparer with independently approved current cash sources and the accepted period trial balance can save a draft. Comparative arithmetic tests do not authorize comparative intake. No export, approval or release relies on this draft.

Migration 202612160078 adds nullable statementSources on the immutable package. The worker assigns note, disclosure, equity, transfer and general ledger allocation IDs once, in request order. The digest sorts after binding IDs to rows. Presentation verifies the retained identities and recomputes the note digest. A null column identifies a legacy draft without these records. Never assign identities on read or expose the note digest as the complete presentation hash. Typed note lineage needs a separate accepted-ledger projection before it can be included.

### Saved statement drafts

Migration 202612160079 adds StatementPin. Saving takes the period work locks, verifies the preparer and exact published layout, and checks the accepted source in the package period, book, currency and entity. The worker package generation is part of the revision identity. A later client-wide generation alone does not invalidate a draft. Save strips canPin and stores up to 8 MiB of immutable UTF-8 JSON with the target builder, display policy and unrendered version. Repeating a revision returns its original receipt. Only the first insert adds an audit event.

History returns at most 50 summaries without snapshot bytes. A later cash review changes the source hash. Stale drafts remain visible in history but opening one fails. Reading a current draft verifies its stored bytes, package, layout, source and revision hashes. These are target snapshots. They cannot serve as migrated .NET byte evidence, reviewed content, signing candidates or rendered artifacts.

### Independent content decisions

Migration 202612160080 adds append-only StatementContentReview rows. Each decision binds a saved draft, the SHA-256 of its exact bytes and the previous decision. Require a scoped reviewer independent of the pin creator. A return requires a reason. A retry by the same authorized reviewer with the original normalized intent recovers the recorded ID even after a source change. Fresh decisions require current sources. Read permission is rechecked before returning the 50 most recent decisions.

Approval describes the latest decision on these exact bytes. Check sourceIsCurrent separately. A content decision covers NOTE_CONTENT and EQUITY_SOURCE_LINEAGE only. Preserve manual evidence labels and all mechanical failures. The draft bytes stay immutable and no content decision grants signing or release authority.

### Statement PDF and candidate checks

The worker renderer accepts a hash-checked draft or candidate snapshot and its package, layout and source identities. Use only the sandboxed Chromium path. Keep the 100-page, template, data, timeout and PDF byte limits in platform/pdf-renderer.ts. The renderer normalizes the two fixed-width Chromium document timestamps before hashing. Byte equality is tested within a pinned environment. Always retain original bytes for replay across renderer changes.

candidateContent evaluates only the content checks. It cannot authorize promotion, verify source freshness or establish the existence of an immutable PDF. A matching independent approval can satisfy note content and record reviewed manual equity evidence. It cannot clear mechanical failures. The promotion command owns the remaining gates.

For PDF, XLSX and DOCX generation the API checks current inputs and queues one render per revision and format. The worker locks one queued row, reads its snapshot through pending_statement_snapshots and records the result. The pinned draft UI calls POST on the revision's artifacts/prepare route with the format. It can repeat that call with the returned renderId to distinguish QUEUED, READY, FAILED and SAVED. Preparation never inserts an artifact. Canceling discards that user's pending save, including a late preparation response. Shared work may finish and remain available to another authorized caller. Save and download explicitly calls artifacts, which rechecks authority and freshness before retaining a receipt. Direct callers of artifacts can still wait outside the transaction for a worker. A stale result cannot become a new artifact. Package readers can retrieve previously retained bytes after the source changes. Earlier unrendered pins require a new revision for generation.

Candidate preparation uses POST on the draft's candidate/prepare route. It stages the successor and PDF without publishing a candidate. A progress check or confirmation with a renderId must match the exact successor under the current approval. A returned review or a changed source blocks promotion. The existing empty-body promotion command remains available for direct integrations. For composition, staff prepare PDF, Word and Excel in order and explicitly confirm the seal. Canceling before confirmation leaves the shared files reusable and creates no composition. It cannot interrupt an already submitted seal.

Local role provisioning grants the API SELECT and INSERT on StatementPin and StatementContentReview. Run the role provisioning step after the migrations in local setup. No worker or report write access to either table is needed.

New statement-office.v1 revisions support PDF, XLSX and DOCX. Older statement-pdf-xlsx.v1 revisions support PDF and XLSX. Existing statement-pdf.v1 revisions remain PDF-only. The worker needs column-level SELECT on StatementRender.format. Apply migration 202612160082_statement_workbooks and provision roles before starting the new worker. XLSX uses inline strings for text, Decimal6 for numeric XML and a separate exact amount text column for note schedules. Do not infer exact amounts from Excel's floating-point display. The worker caps worksheet row XML at 32 MB and the compressed workbook at 20 MB.

Apply 202612160083_statement_word before starting the Office worker. Word uses fixed-width A4 tables, repeated headings and the same Decimal6 half-even display as the other formats. It limits the main XML to 32 MB and the ZIP to 20 MB. Keep amounts and preparer references as escaped text. Never add remote relationships or executable fields.

### Signing candidates

Migration 202612160084 binds each staged successor to a draft and an independent approval. Only drafts and successors with a committed promotion receipt may appear in history, snapshot reads or artifact downloads. The worker renders outside the period lock. The API rechecks the scope, editable engagement, validated package, current source, layout, retained draft PDF and exact content decision before committing the candidate PDF receipt and audit event. The unique promotedFrom key allows one published candidate per draft. Preserve abandoned render attempts as internal records. Content review commands accept drafts only. A candidate still requires composition and formal decisions.

Upgrade the API and worker together. Do not run an older API over candidate rows. It assumes every pin is a draft. If rollback is needed after staging, keep statement routes offline until a candidate-aware reader is available. Never remove evidence to enable rollback.

A signing candidate requires current content approval through PDF generation. A returned review cannot publish a candidate receipt. Promotion preserves the draft and does not establish composition sealing or signing.

A published candidate can be sealed once. StatementComposition references the immutable candidate and its unique retained artifacts. PostgreSQL verifies the ordered statement-composition.v1 digest. Individual downloads do not constitute a composition or approval.

Formal package decisions are append-only. A staff member may record offline management evidence, followed by signed-in accounting and assigned partner decisions. A later upstream change invalidates older downstream approvals. Check the live assignment and exact composition again before relying on a decision for release. History alone never authorizes signing.

The staff review queue scans at most 100 authorized validated candidates per window plus one continuation probe. Preserve timestamp microseconds and UUID ordering. An empty page can have older candidates. Selection and preview confer no approval authority.

Client report review requires the current operational portal membership, accepted sources and a sealed candidate. Portal users see statement totals and sealed fingerprints. PDF downloads never decide. A signed-in management decision carries the portal user and membership together, with no staff actor. A receipt is private to that principal. Never substitute an older seal when the newest candidate is stale.

### Canonical package text

`package-text.ts` renders the single-period financial-package-text.v1 representation with the adjusted snapshot ID and cash movement IDs from the immutable build. Supply movement IDs in request order. The renderer pairs them with movements before sorting. The text includes internal evidence references and scope identifiers. Keep it separate from the client-facing composition PDF. Rendering alone grants no download, review or release authority.

The staff render command queues a PackageTextRender for the immutable package ID. Apply migration 202612160090 and provision roles before starting the API and worker. The API can insert only the request identity. The package worker claims one request per pass, reconstructs the approved inputs, validates the digests and records the result in one transaction. Failed requests retain no bytes and allow another attempt. The database validates SHA-256 and prohibits terminal changes. Staff package detail and text download recheck access and integrity. Office downloads use the same queue with a distinct immutable row per format.

### Portal package acknowledgement

Before sealing, an authorized portal member can inspect validated figures with current input generation and independently approved cash lineage. A signed-in acknowledgement also requires the exact retained text to pass SHA-256 verification. Internal text and evidence references stay out of the client projection. Migration 202612160091 requires exactly one decision target, either the completed text or a composition. The package sequence spans all targets, while the predecessor belongs to the specific target. A seal starts a separate report chain. Prior figure receipts remain recoverable by the same participant. All readers must support nullable composition identities before enabling package-only writes.

### Package exports

Migration 202612160094 adds workbook, controlled workbook, Word and PDF versions to PackageTextRender. Provision roles and update the worker before enabling the API. The preparer command waits for canonical text, then the requested format, outside the enqueue transaction. A pending response after 45 seconds can be retried. The worker reconstructs the package and compares the text digest with the retained canonical row. The API rechecks the artifact digest, current inputs and authority before returning it. These staff exports include internal evidence. Only the sealed composition PDF is available to clients.

Each workbook line is literal text. Only the controlled workbook has a formula, counting the canonical range. To bound worker memory, Office exports reject over 100,000 canonical lines, PDF rejects over 10,000 and the existing PDF platform limits still apply. Workbook cells cannot exceed 32,767 UTF-16 units. Binary outputs above 20 MB fail closed. The text path retains its prior behavior.

Comparative selection uses the validated component view and timed staff grants for each engagement. Reapply worker roles before enabling comparative builds so the worker can check grant start times. The worker rechecks the selected package and binds cross-engagement revision and calculation hash. Two-period presentations use independent cash reviews. A null combined source manifest prevents pinning. Portal access to comparative packages requires an active finance grant for each engagement and approved cash evidence for both periods. The client summary exposes only current statement totals. Approval of figures never substitutes for a sealed composition.

For comparative pins, collect records for both packages ordered by package ID before applying the source hash segments. Preserve all cash decisions at database precision. Each period must still use its latest accepted source decision and have independent cash approval. A later decision changes the combined manifest even after reapproval. Saved files remain historical evidence subject to access checks on both engagements.

New comparative presentation snapshots carry the comparative basis and evidence reference together. Both fields appear in the PDF, Word and Excel basis sections. Use client-appropriate evidence references because the sealed PDF is client-visible. Earlier immutable snapshots without these fields retain the original rendering behavior. Changing either cash review invalidates the sealed presentation for client access, even after a new approval.

Comparative queue rows require current cash approval for both packages and reviewer access to both scopes. Loss of sibling access excludes the linked row while independent single-period work stays visible. See the statement-candidate fixture in period-intake-ui.integration.ts.

### Audit opinion, D08 signature approval, release and records archive

Migration `202612180190_audit_release_records_archive` adds append-only `AuditOpinionRecord`, `AuditReportSignatureApproval`, `AuditDeliverableRelease`, `RecordsArchiveManifest`, `RecordsArchiveManifestEntry` and `RecordsArchiveManifestReview`, plus monotonic-status `RecordsArchive` (`OPEN` -> `BUILT` -> `REVIEWED` -> `FROZEN`).

New opinions, signature approvals, release candidates and final deliveries require a current plan wherever an engagement has versioned approval. The completion workspace shows a stale plan warning without exposing proposal text. Existing authorized signature and release retries return their recorded results. No plan comparison can grant signing or release authority.

- `audit-release.ts` implements `recordAuditOpinion`, D08 `approveReportSignature` (binding an active unrevoked `SignatureSpecimen` and latest `FirmSealSpecimen` to exact canonical report bytes without claiming cryptographic PDF signing), and `issueAuditRelease` (binding a verified signed representation scan, `FINAL_50` invoice evidence, and portal upload freeze). `reporting/public.ts` exports `auditReportAuthorizationEvidence` and `auditFinalReleaseEvidence` for the governance lifecycle gates.
- Signing records a report date in Doha time, separate from the signature time (R23-D02). It cannot follow the signing day or precede the Partner clearance, representation letter or required quality review. The signed PDF prints it; the unsigned report has none.
- `eqr-applicability.ts` holds the quality review decision (R23-D09). Only a firm-wide `EQR_DECIDE` holder of partner grade who never led the engagement decides. It needs the client's public-interest marker and every criterion already recorded in the file. The appointment opens the engagement to the reviewer with `EQR_REVIEW`; replacement or withdrawal closes it. Signing refuses a decision by an Engagement Partner (`EQR_APPLICABILITY_MISSING`) or a "not required" decision overtaken by a later criterion (`EQR_REVIEW_MANDATORY`). Someone who prepares or prepared the client's accounts cannot be the reviewer (R23-D03). `quality-reviews-ui-controller.ts` serves the quality partner's page.
- `confirmation-opinion.ts` holds the rule for missing Critical confirmations (R23-D05). When every Critical request has a settled outcome and a usable reply is still missing, Partner clearance needs `confirmationEffect`: a qualified opinion or a disclaimer, with a reason. The clearance names the exact cases. Recording the opinion, signing, authorizing the final report, the candidate check and issue accept only that opinion, and stop with `CRITICAL_CONFIRMATIONS_PENDING` when the missing cases change. The recorded effect also makes the quality review mandatory.
- `records-archive.ts` and `records-archive-ui-controller.ts` serve `GET /api/ui/engagements/:id/archive`, `POST /api/ui/records/archives`, `GET /api/ui/records/archives/:id`, `GET /api/ui/records/archives/:id/commercial-bundles`, `POST /api/ui/records/archives/:id/build`, `POST /api/ui/records/archives/:id/review` (independent reviewer required), and `GET /api/ui/records/archives/:id/export`, plus `verifyAndRestoreArchiveExport` for isolated SHA-256 restore verification.
- See `docs/evidence/C20/audit-sign-release-archive-2026-12-18.md` and `apps/api/tests/audit-release-archive-ui.integration.ts` for bounded synthetic PostgreSQL 18.6 verification and remaining live custody/Purview/60-day scheduler limits.
- `portal-client-workspace.ts` answers the client's session and lists the released bundles (`GET /api/ui/portal/bundles`) until the engagement file closes, also when no engagement is open any more (R23-D08, D-P72).

The completion workspace dates the local freeze from the recorded
`LOCK_ARCHIVE` transition linked to the exact released package. If the
link cannot be confirmed, leave the time unknown. The archive deadline,
scheduler completion and individual profile status are separate facts.

### Layout receipt size and replay

The API and Angular editor measure the same reviewed SAVE command using the contracts package's `layout-receipt` export. Keep the original JSON byte-for-byte whenever it fits. When it exceeds 120,000 characters, omit only null optional line fields that `layoutLines` restores to null. Parse receipt lines through that schema before comparing them to stored lines. Hash the actual retained command for replay and continue hashing the full normalized lines for review and publication. Reject any command still over the limit. The 500-line and receipt limits apply independently.

## Period-based workprogram submission

For a financial-statement audit without a finalized legacy import, submission requires an unchanged versioned Partner approval. Governance rechecks the accepted worker dataset, mapping, approved materiality, terms, team, risks and procedure plan inside the locked transaction. Reporting binds the submission to that assessment and checks the adopted catalog and current procedure counts. The separate fieldwork transition revalidates the approval and submission before managerial review.

Workprogram handoff and Manager review use the newest submission in the engagement. Its catalog code, version, applicable count, submitted count and materiality must still match. Manager approval and memorandum compilation also require current independent review of all applicable planning and fieldwork procedures. A later submission needs its own approval. Procedure re-review can restore a matching basis without removing earlier events.

From migration `202612210003_workprogram_membership`, new submissions store a separate SHA-256 digest of the adoption ID and sorted applicable planning and fieldwork procedure codes. This catches same-count swaps while allowing independent reviews and later-phase work. The original submission digest remains unchanged. Historical rows and submissions by an older binary have a null membership digest and retain catalog, count, materiality and review checks. Only a fresh submission can establish their exact membership. Apply the additive migration before the new binary and retain the column during application rollback.

## Staff submission from the audit plan

When all applicable procedures are ready and the approved plan is current, assigned staff can confirm the next workprogram submission and the handoff to managerial review together. The server derives the catalog, version and counts from procedure evidence. The plan digest covers the actor, Partner approval, procedure state and proposed submission. The reporting write, lifecycle recheck, transition, audit events and replay receipt share the engagement lock and transaction. A current submission is reused. Generic lifecycle commands still require an existing submission.

### Secondary archive permission plans

`records-archive-copies.ts` registers target revisions per firm and client. Registration requires an explicit client ID and serializes revision allocation on that client. New local requests and verification-plan reads require the latest target for the archived client and recompute its configuration digest. The staff digest covers active preparer, reviewer and approver memberships on the archived engagement with current engagement-specific read grants and distinct Entra object IDs in the target tenant. A wider read grant alone is insufficient evidence of an explicit assignment for a secondary copy. A plan needs 1–200 eligible identities. Do not substitute local user IDs for missing directory identities.

The stored operation must match the destination fields, revision, authorized staff and expected permissions. A stale operation retains its historical evidence. This check makes no provider calls. The operation stays `BLOCKED_EXTERNAL` pending external verification. Never use a prior local plan as authority for provider writes.

Each client target pins the exact secondary Microsoft 365 activation in its configuration digest. Registration, copy requests and plan reads acquire a shared firm lock before the session and client locks, then use the Microsoft 365 facade to recheck the locked draft and connection and the current proof. Historical targets without an activation link require a new revision. See [activation binding](../../../../../docs/microsoft365/verification-and-troubleshooting.md#copy-target-activation-binding).

### Candidate issuance and retry

`audit-release-candidates.ts` derives the v1 manifest in a fixed property order. A partner checkpoints the exact bytes and a trimmed, case-sensitive reference. Each checkpoint advances the candidate revision. A retry must supply the original pre-issue revision, digest and reference, even after issue. Only the issued candidate can return its existing release.

The candidate lock precedes the engagement lock. `issueAuditRelease` joins that transaction for candidate issues and retains its own transaction for direct calls. The release, invoice link, upload freeze, routed notice when applicable, candidate update and audit events commit together. Operational portal access checks the committed release before countdown. Released-bundle access retains its own authorization.

New references persist as SHA-256 digests. A firm-wide unique index protects issued references. Historical checkpoints and events remain immutable. PostgreSQL compares pre-migration references against their recorded evidence without returning the original values. An incomplete or ambiguous historical binding requires review.

Copy verification plans also recompute the records profile and version, released artifact and archive/manifest checkpoint references. The workspace reference must still match the archived client's primary workspace, including when no workspace existed at request time. A change requires a new request. Local references are deterministic identifiers only.

The local copy register contains requests without provider receipts. Neither an operation status nor a result digest proves remote custody. Unverified results appear blocked on the archive and workflow summaries. Exact result and plan reads return `archive.copy-result-unverified` after authorization. Preserve those rows for investigation. Adding provider observations requires checking the file and permission receipts before exposing success.

## Signing the audit report

`report-signers.ts` decides how a firm signs (`reportSigningMethod`): with the Partner's certificate once the first one is confirmed, otherwise with the paper original in live use, and with the signature image or a certificate file on test systems. `ReportCertificateAuthority` and `ReportSigner` are append-only apart from one confirmation and one end.

`audit-release.ts` holds every condition for signing in `signingBasis`. `reportToSign` returns the dated report; `approveSignedReport` checks the uploaded file outside a transaction, because it asks the certificate provider, and `approveReportSignature` then repeats all conditions and compares the regenerated report under the engagement lock. Renderer output must stay reproducible: a change of `audit-report-pdf.ts` makes unsigned opinions stale, and they must be recorded again. See [the evidence](../../../../../docs/evidence/C20/r23-d06-report-certificates-2026-12-24.md).

## Nest composition

`reporting.module.ts` registers this module's controllers. Providers belong there too; `AppModule` only imports the module.

## Evidence for the report

`report-evidence.ts` says what the report still needs: statements that the client's management approved and a signed representation
letter that the Partner checked. Signing, authorization, the release candidate and the release all ask it. `releaseCandidateManifest`
returns the exact manifest that the Partner authorizes. In the statements a part that a company does not have is stated with zero
(D-P91).

`standardLayout` builds a first statement layout from the mapped lines. Profit and other comprehensive income of the year are part of
equity there, because the books of the year are not closed yet. Tests: `packages/server/tests/standard-layout.test.ts`.

## Final documents and archive

`release-documents.ts` writes the parts of the final bundle with the release (docs/parity D-P104); a later download gives the same bytes. The
points of the management letter, the confirmations and the client requests come through the public files of the fieldwork, commercial and
practice modules. `archive-records.ts` turns the working papers into tables for the records archive (D-P105). Evidence files are listed with
checksum and place, not copied.
