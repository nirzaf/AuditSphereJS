# Fieldwork
Purpose: own the fieldwork domain described in the architecture plan.

Review notes (D21, moved here from reporting): anchored notes with grant-based review authority and a no-self-review rule. Owned table: ReviewNote (frozen once resolved). Public services: raiseReviewNote, resolveReviewNote, listReviewNotes, reviewSummary (review-notes.ts, review-notes-controller.ts). A note is OPEN, then RESOLVED exactly once, by a different user holding REVIEW_RESOLVE; a resolved note is immutable and notes are never deleted. Critical invariants: lock the engagement and re-check scoped authorization inside the write transaction; persist each transition and its audit atomically; append-only audit; a resolved note frozen by database trigger and check constraints. Relevant tests: tests/review-notes.integration.ts. Other modules reach these services only through a fieldwork public facade, created when a consumer first needs it.
Owned use cases: staged CSV import, mapping against a versioned taxonomy with approved-mapping memory, immutable finalization/aggregation, deterministic sampling, and publication of accepted balance versions.
Owned tables: TbImport, TbRow, BalancePublication, PublishedBalanceRow, TaxonomyVersion, TaxonomyLine, MappingApproval, MappingMemoryEntry, AdjustmentJournal, AdjustmentJournalLine. Platform-owned ClientRepository, Document, DocumentVersion, DocumentLink, DocumentUploadSession and StoredObject records are accessed only through platform services. Taxonomy versions reference a real firm; imports, approvals, publications, documents and taxonomies expose composite keys for scope-safe module references. PostgreSQL binds every mapping approval to an import in its exact firm/client/engagement and to a taxonomy version owned by that firm; publications bind to the exact scoped import and, when present, an approval from the same engagement. Documents, immutable document versions, document links, upload sessions, trial-balance imports and tracked storage objects are linked to the same engagement in the database; each import pins the exact version that its worker parses. Document categories match the five source folders, provider references are server-side only, and version rows are append-only. Document links pin exact versions and permit only one reasoned revocation; PBC request targets are deferred until their owning PBC model is implemented. Mapping memory belongs to a real firm/client and its source approval must be for that same client.
Public services: service.ts (import/mapping/finalize/aggregate), document-uploads.ts (staff-bound short-lived upload sessions, content checks, streaming ClamAV malware screening, bounded PDF inspection, and finalize-time scope/state recheck), document-links.ts (authorized engagement/TB evidence list, link and revocation), uploads.ts (`UploadSweepService`, the claimed unreferenced-object sweep), publication.ts, sampling.ts, taxonomy.ts (taxonomy, approval, suggestions), adjustments.ts (client audit adjustment journals). The generic upload endpoint accepts PDF and CSV only, streams multipart input through a 15 MB validating transform into a private temporary file, then streams that file to the server-side SharePoint/OneDrive Graph or S3-compatible adapter only after ClamAV reports clean. PDF bytes are additionally parsed in a resource-limited worker whose startup is bounded to 10 seconds and whose file reading and inspection are bounded to five seconds; the worker has a 128 MB memory cap plus 500-page and 10,000-annotation limits before any stored-object metadata or provider write; encrypted/malformed files and parser-visible active features are rejected. Tests verify compressed catalog JavaScript plus compressed indirect JavaScript actions and Link annotations, while retaining a passive compressed-text control. The lexical active-name check is defense in depth, not a complete PDF grammar or viewer-safety proof; broader compressed-object, malformed-cross-reference and viewer-specific behavior remains unverified. Scanner/inspection outages fail closed and rejected files permanently fail their upload session before storage metadata or provider writes. It retains only a five-byte signature prefix, incremental hash, and UTF-8 validator in memory. The six-state `StoredObject` protocol (UPLOADING, PENDING, REFERENCED, DUPLICATE, CLEANING, CLEANED) makes cleanup claims atomic with finalization; stale unreferenced Graph objects are verified by client folder, current version, etag, size and digest before Graph's recoverable recycle-bin delete. The compiled long-running worker and the actual `sweepUnreferencedUploads` function passed live against designated synthetic SharePoint and OneDrive folders using ephemeral PostgreSQL 18.6 and Redis; production database, backup, retention and legal-hold behavior remain outside acceptance. Malware signatures provide screening evidence, not a safety guarantee. T075 owns portal/PBC upload sessions and release-freeze checks; this staff pipeline is its reusable transport and screening boundary. Trial-balance CSV validation uses the shared `csv-parse` parser with explicit UTF-8/BOM, comma, quoted-field and exact-header rules. Each staged `TbRow` records its end-of-record `sourceLine` and the untrimmed `rawValues` cells beside the normalized decimal amounts; PostgreSQL requires both or neither, and a trigger blocks changes to staged source values while mapping still updates `fsli`. Rows staged before this provenance existed keep both NULL and are not traceable to a file line. `parseTrialBalanceStream` validates one row at a time; the worker persists up to 1,000 rows per `createMany` call inside the owning PostgreSQL transaction. The current storage adapter still retrieves a bounded text payload (up to 15 MB) before parsing, and duplicate detection retains account codes for the duration of parsing; this is bounded by the existing upload and 50,000-row limits, not end-to-end streaming from object storage.
Published events: tb.import via transactional outbox. The outbox persists firm, client, engagement and import IDs as required relational columns with composite PostgreSQL ownership foreign keys; legacy import events are backfilled from their authoritative TbImport before those fields become required. Redis jobs contain only the durable outbox event UUID. The worker reloads and validates the ownership tuple from PostgreSQL before reading, claiming, completing or failing an import, so queue payloads cannot override scope.

Each new `tb.import` intent and its `BackgroundOperation` are inserted in the same transaction as the import. The operation UUID is also the outbox UUID and deterministic BullMQ job ID; event payload version 1 is intentionally empty because PostgreSQL columns carry the scope and import ID. A PostgreSQL `SKIP LOCKED` claim lease coordinates relays across worker processes, and queue insertion is recorded as published without marking the business operation complete. Trial Balance retries are safe to requeue because parsing is repeatable; row replacement, import status, operation result and outbox completion commit together. A stale non-`tb.import` operation becomes `UNKNOWN` and is listed for manual review rather than being blindly sent again. This does not claim exactly-once external effects.
Consumed events: none.

Trial Balance row editing uses engagement-, import- and row-scoped Redis advisory leases with random ownership tokens and a 60-second expiry. `FIELDWORK_WRITE` is required to inspect, acquire, renew or release a lease; a viewer sees only the owner's local identity label and lease expiry, never the token. Redis failures report presence as unavailable and leave row-version checks active. Leases are deliberately not write authority or fencing tokens: mapping commands still compare every submitted row version in PostgreSQL, so parallel edits to different rows remain independent and same-row stale writes fail safely.
Allowed dependencies: platform services (db, authorization, storage, repository) and shared browser-safe contracts.
Forbidden dependencies: another module internals or owned-table mutations.
State transitions: lifecycle commands are owned by governance. Mapping approval, finalization and publication are guarded commands with scope, capability, expected version and idempotency. Mapping approval compares the submitted `expectedVersion` with the current `TbImport.version`; taxonomy approval compares it with the immutable taxonomy sequence and uses a `DRAFT` compare-and-set.
Critical invariants: scoped authorization re-checked inside write transactions, optimistic versions, decimal-safe six-decimal money, append-only audit and approvals, immutable finalized rows, immutable published versions, and immutable approved taxonomies. Publication requires a current mapping approval bound to an exact taxonomy version, and PostgreSQL enforces the import, firm, client and engagement lineage across those references. Documents, document versions, document links, and references from trial-balance imports and stored objects must share an engagement, and document records must reference a real engagement. Link rows pin exact provider versions and allow only one reasoned revocation; PBC targets wait for the owning request model. Mapping memory rows must reference a real client and preserve provenance to an approval for that client. Every stored object is tracked before its bytes exist; concurrent identical uploads coalesce to one authoritative import; referenced evidence is never swept. Every outbox event carries its authoritative scope in PostgreSQL and is bound to the owning engagement and, for `tb.import`, the exact import. Redis contains only the outbox UUID, which the worker resolves back to database scope before processing. Mapping suggestions are read-only and always cite the approval they came from.
Relevant tests: tests/invariants.test.ts, tests/database.integration.ts, tests/publication.integration.ts, tests/repository.integration.ts, tests/document-version.integration.ts (document version and link invariants), tests/taxonomy.integration.ts, tests/adjustments.integration.ts, tests/sampling.test.ts, tests/upload-race.integration.ts, packages/server/tests/clamav.test.ts, tests/clamav.integration.ts, apps/api/tests/document-upload.integration.ts.

Functional source: docs/requirements/CURRENT.md (unchanged v2.1). Decision defaults: docs/decisions/register.json. Production evidence and task completion remain separate from this module scaffold.

T042 synthetic technical proof assets are in `fixtures/trial-balance/`: deterministic balanced 5k/25k/50k CSV and XLSX files, debit/credit and FSLI-prefix expectations, parser-negative examples, and byte digests. `tests/factories/tb-engagement-seed.ts` is test-only and throws unless `NODE_ENV=test`; the PostgreSQL integration confirms its grants cannot cross client engagements. No production seed or API bypass route is added.

### Specialist preparation

`specialist-calculation.ts` validates the seven accounting profiles and computes decimal results. `specialist-preparation.ts` owns the current revision, preview, confirmed preparation and actor-scoped receipt lookup under the engagement's `specialist-preparation` routes. A staff session, engagement read and adjustment management authority are required. Planning and fieldwork can prepare schedules in draft or active periods without a hold. Preparation rechecks authority and generation under the existing period locks and records one append-only `SpecialistSchedule` and audit event per confirmed intent. The unique revision chain covers engagement, period and area. Preparation does not grant independent approval or permit cash allocation. See `packages/server/tests/specialist-calculation.test.ts`, the period intake API integration and `scripts/parity/intake.live.ts`.

The specialist inspection route reads one immutable schedule in the active firm's engagement scope. A staff reader needs adjustment management or posting authority. It replays decimal inputs and binds the inspection to the session, period revision and status, page and current generation. The evidence can have current inputs and still lack the independent procedure review required for approval.

Period specialist history additionally requires client-level read authority. The list and total use the same engagement filter under repeatable read. The API rechecks the visible engagement set after the snapshot. Both the list and individual inspection validate the retained profile against its schedule identity before projecting evidence.

The period evidence index uses one repeatable-read snapshot for nine counts. Each independently refreshed page uses the corresponding filter and rechecks period scope. Migration 202612150046 stores read-only projections of retained tasks, PBC requests, reconciliations and proofs. Only the API has SELECT access among the application roles. The task and reconciliation keys include the exact period, while PBC matches both reporting dates. A proof inherits the scope of its immutable parent. Latest proof ordering uses descending creation time and UUID.

The projections preserve source history. They cannot authorize work, establish current reconciliation, or accept a client submission. Source ingestion, live commands and approval workflows remain separate work.

Reconciliation detail uses two independent snapshots and an actor-bound inspection digest. PostgreSQL computes the item manifest and linked journal and date checks across at most 20,001 rows. A result above 20,000 refuses inspection. Only the requested 25 item descriptions are fetched. A retained proof can show a zero residual while current reuse remains blocked. The retained source model has no independently evidenced control population. Historical approval cannot authorize valuation or release.

The generic reconciliation preparation workspace lists up to 100 accepted sealed trial balances and 100 sealed ledgers. Counts on the former are distinct account codes. Ledger counts are imported rows. Both preview and save reject a single-source intent because the request contract has no independent control population. Historical preparation receipts are read-only, scoped by firm, actor and request ID and checked against the engagement and intent hash. They establish no current eligibility.

Valuation preparation derives ECL and inventory previews from the authorized reconciliation and rechecks its review basis. Generic source-only schedules lack independent control. Preview calculations cannot authorize publication. Migration 049 retains historical valuation receipts for exact actor, firm, request, kind, reconciliation and hash matching. The API can read these records and the worker has no grant.

Migration 050 retains exact ECL and inventory assessment values separately from preparation receipts. The analysis reader resolves the same-firm reconciliation, verifies client and engagement access and checks any proposed adjustment against that scope and the trial balance identity. The immutable historical values remain visible on a replay mismatch. Source-only proof and unlinked audit procedures cannot establish current approval.

The accounting evidence queue intersects active accounting and engagement read scopes before reading records and checks returned engagement and client pairs again before release. It reads retained reconciliations, valuations and specialist schedules with their client generations in one PostgreSQL snapshot. The 20,000-row Angular limit applies to the complete result. A terminal decision does not establish current generation or independent procedure review.

RetainedJournalRisk derives firm, client, engagement and period from its ledger batch. Inspection checks the transaction against a line in that batch and the functional currency against the reporting period. The original generation and source digest are unknown. A retained disposition never establishes current verification. Migration 051 permits API reads only.

Retained analytical reviews use immutable source JSON and decimal columns. The inspection reader hashes the original UTF-8 snapshot, compares typed identities and inputs using Bun JSON reviver source text for numeric tokens, and checks movement against the absolute prior amount. A zero prior leaves the ratio unavailable. Input replay and independent audit review are separate checks.

Migration 053 retains procedure, workpaper, result and accounting link metadata with API read grants only. Scope follows the workpaper and procedure to its engagement. The queue reports historical result status and prefers current independent results when selecting a workpaper. Inspection checks the complete link set before paging. Only a matching revision, generation, procedure state, review timestamp and distinct reviewer establish current review. Selection filters before counting, then rechecks the evidence, candidates and access. Both readers refuse more than 500 records.

Migration 054 adds an append-only action history and permits the API to insert accounting links. Evidence commands re-read the exact basis under serializable isolation and period work locks. Links must point to an eligible result. Review requires adjustment posting authority and a different actor. Approval additionally requires current inputs and independent current procedure review. Journal-risk decisions are escalation-only. History overlays the immutable observation, and the original creation receipt remains unchanged. The action stores the prior view and the audit event records the resulting view. Actor-bound receipts allow exact retries after a lost response.

### Workpapers and procedure status

The procedure workpaper endpoint reopens the latest scoped paper or creates one from the retained effective definition under the engagement lock. A missing definition or incomplete existing paper blocks creation. The server owns the working content and the submission through append-only WorkpaperCommand rows. Read CurrentAuditProcedure for effective status and revision. RetainedAuditProcedure remains imported history. A submitted paper alone cannot satisfy independent procedure review. Accounting selection excludes a retained result whose revision happens to match a native submission. The period-intake API integration suite exercises these boundaries.

### Planning sources and workpapers

planningSources resolves reviewed mappings by reporting period, book, basis, currency and legal entity. It validates the latest acceptance, sealed identity, taxonomy, chart, row totals and exact allocation rules before offering a benchmark. The catalogue refuses more than 4,096 candidates or 16 contexts. planningPapers exposes authorized paper summaries without private drafts. The fieldwork read currently supplies only the planning page's controlled procedures and current paper associations. The full program and completion views still require their own evidence.

The planningSources facade exposes validated allocations for governance. An active finalized import blocks competing period calculations. Explicit stale selections conflict, while replay returns no eligible source so historical assessments remain visible as stale.

Fieldwork owns ProcedureRiskLink for retained procedures and WorkprogramRiskLink for the current native catalogue. The reviewed planning transaction holds the engagement lock and appends the next link revision through the fieldwork facade. A null risk explicitly removes a link. Never mutate the retained procedure to change a link. The latest revision supplies the current risk and binds the review even when a previous value recurs. The limitedFieldwork response describes retained procedures only.

## Currency configuration

Fieldwork owns CurrencyConfiguration, CurrencyObservation and CurrencyApproval. Firm-scoped writes require CURRENCY_CONFIGURE and independent approval binds reviewed content. Store exact six-place rates, append security events and preserve approved records. See docs/evidence/C14/handoff.md for verification and limits.

AccountingProfileRevision is append-only. Serialize external-source profile changes with reporting-period creation on the client row. Preserve the client functional currency independently from each reporting period, book and firm. Remeasurement choices require scoped ledger access, a retained profile and approved currency inputs. Revalidate the review revision on any future command.

FxSchedule retains one submitted remeasurement manifest per engagement, period and input hash. FxDecision appends independent approval or a stale outcome. Inspect exact DocumentVersion and sealed GL identities on review even when subsequent imports move a line outside the picker. A stale review token refuses the command without recording a decision. A failed calculation replay records STALE and its audit event atomically. These workpapers never post journals.

The accounting task-owner summary is engagement-scoped. Count assigned active retained tasks by user ID before resolving display names. Never expose task titles, user IDs or email fallback. Recheck the engagement/client pairs before returning and keep client-wide setup independently gated.

Group consolidation owns ConsolidationGroup, ConsolidationGrant, ConsolidationRevocation and ConsolidationMember. A firm creation grant never implies access to existing groups. The creator receives explicit MANAGE in the same transaction. Firm locks serialize membership additions and grant revocations. PostgreSQL rejects inclusive interval overlaps for the same group and client. Every retained member is approved at insertion, so the group revision is one plus the unfiltered member count. Revisit this invariant before adding amendments. See apps/api/tests/consolidation-ui.integration.ts.

The launch methods (`FULLY_OWNED_SAME_CURRENCY` and the wholly owned foreign translation) approve a perimeter only when every member is controlled, 100% owned with 100% economic interest, and held for the whole period (R23-D10). The service gives the reason and `check_wholly_owned_perimeter` or `validate_perimeter_approval` refuses a direct insert. Every other method needs a partner (APPROVER) to accept a worked example at `METHOD_OWNER_APPROVAL`.

ConsolidationScope stores immutable draft versions for a group and reporting period. Explicit PREPARE grants permit scope creation independently of membership management. Scope creation serializes with membership updates on the firm lock, rechecks the unfiltered group revision and historical period overlap, and binds translated scopes to immutable currency approvals. Foreign-currency scopes require an exact direct observation in the approved set for the policy pair, date and purpose. The scope event retains the observation ID. Component translation review remains a separate run gate. The version sequence is per group and period. Scope summaries reflect independent perimeter approval. Extend the projections when introducing approvals, runs, components and deliverables.

ConsolidationOwnership stores reviewed immutable links inside one scope. MANAGE and the pinned revision are required. Serialized inserts and a recursive PostgreSQL reachability check prevent direct and indirect cycles even across disjoint dates. One membership window for each entity must overlap the reporting period and cover the entire relationship. Reconcile uncertain receipts with both entity IDs. Readiness counts distinct clients. Draft financial packages are ineligible. Replace the draft-only history projections as downstream records become available. See docs/evidence/C15/handoff.md.

External component packs retain immutable line snapshots under the draft scope. PREPARE or MANAGE submits. A different MANAGE actor reconciles and approves or returns. Every replacement links to the latest returned version. Changed dates or period basis require a bridge. The browser supplies a raw hash claim. The service verifies normalized rows, exact totals and its versioned envelope. Approval does not pin a component.

ComponentPin links a single approved and reconciled pack per scope and entity to its immutable digest. PREPARE or MANAGE can submit the restricted profile (exactly 100 percentage points, CONTROLLED). PinApproval records an independent MANAGE decision. Both commands check the current perimeter and recompute the retained digest. The scope workspace resolves selected components independently of pagination. Readiness stays incompatible until approval. These operations never post to client books.

Within a scope, the ordered seller and buyer, account nature, taxonomy pair, period, currency and transaction reference identify one intercompany source. The firm write lock serializes claims. Changing the amount, reason, grouping or evidence does not release the source. Linked journal lines consume the approved matched amount independently on each side. Journal submission, approval and calculation check the aggregate across split lines.

IntercompanyMatch retains submitted evidence, signed difference and the sum of both unmatched absolute balances. MatchApproval is a separate immutable decision by a different MANAGE actor. PREPARE or MANAGE may submit against the current group revision. Internal matching needs two approved components. Outside review needs one perimeter member and one other same-firm entity. Grouped approval needs another row under the same scope, group reference, nature, period and currency. Totals use the complete filtered history. Approval makes no journal or client posting.

GroupProfile and GroupAcceptance are internal accounting records. Only an independent METHOD_OWNER_APPROVAL on the current group, method and currency can support a PerimeterApproval. MANAGE is required for each decision. The initial fully owned same-currency profile needs one approved compatible component per distinct period member and no ownership hierarchy. Initial controlled foreign perimeters also require a matching framework, evidenced control and full legal and economic ownership for the entire period, at least one foreign component and exact replay of every independently reviewed translation. Approval freezes ownership, pack intake and pinning.

GroupJournal stores balanced, immutable group-only lines under a current approved perimeter. GroupReview appends returns, resubmissions and approvals. Review excludes both the creator and latest resubmitter. MatchReservation consumes each linked internal approved match once per approval transaction, even when multiple lines share a match. Outside reviews cannot be consumed. Nothing posts to component books. Use decimal strings for fractional amounts.

A fully owned same-currency successor can pin the approved run of the immediately preceding reporting period for the same firm, group, revision, reporting client, basis and currency. The server replays the latest run before accepting its hash. The new run manifest binds that scope and hash as historical evidence. New snapshots, approvals, journals and eliminations belong to the new period. No journal is booked automatically. Foreign opening reserves remain unavailable.

ConsolidationRun pins balanced lines, the input manifest and SHA-256 under one approved perimeter. Initial same-currency manifests retain their v1 format. Foreign runs use a separate engine identifier and bind the translation digest, original currency, observation, purpose, date and applied rate. Only the translation bridge can generate a nonzero CTA_RESERVE. Group journals and matches cannot supply that reserve. The deliverable preserves each pack's source currency and presents the report in the scope currency. Grouped matches require complete review. Approved internal matches generate two adjustments unless consumed by an approved journal. Outside reviews contribute nothing. RunApproval requires a different MANAGE user. Rebuild from current inputs before approval and before exposing approved report amounts. Keep stale and pending history without exposing its amounts as current.

GroupDeliverable retains the exact UTF-8 JSON artifact for one current approved run. GroupDeliveryAction appends ISSUE and ARCHIVE decisions. Keep request identities unique per scope and action, return the original receipt on exact retries and never rebuild downloads. Issue requires current inputs and an APPROVER with MANAGE who did not prepare the run. Archival uses the same authority and preserves the issued artifact after perimeter changes. Authorization is checked again on each request. Release references and archive reasons stay out of security event details.

AdvancedSchedule retains source and input JSON and their hashes. ScheduleReview and ExecutionReview require independent actors. AdvancedExecution pins the approved schedule, source package identities, method calculation, comparative and current statements and output manifest. Re-read the approved component bytes and referenced journals or nested source runs at review, execution and final approval. Check journal amounts as debit less credit, including the credit sign on bargain purchase. Only complete balanced statements can be retained. An advanced execution never authorizes a restricted report, release or change to component books. The foreign reserve calculator alone cannot establish translated perimeter readiness.

A draft consolidation scope may pin one validated internal package or external pack per member. A place in the group does not open a member's engagement (R23-D08): packages and engagements are offered to, and submitted by, people with engagement read access on that engagement's team only. Internal submissions retain the exact calculation digest, source versions, currency and ownership. An independent group manager with the existing package access can check one selected submission against its sealed composition, current management, accounting and partner decisions, and retained source. A current source leaves the component submitted until an independent reviewer approves it. Fully owned same-currency internal approvals retain the exact partner decision in PinApproval. A changed decision cannot qualify the old approval. Domestic internal runs require approved full-period membership and the accepted framework. The reporting module rebuilds every internal allocation and compares the exact signed rows and digest on calculation, approval and report reads. Each source line references the package, decision and one-based allocation position. Group deliverables retain each internal package hash, decision and sealed composition identity. Build and issue require a current approved report. Reading an archived payload requires current group authority and engagement read and adjustment management access to every internal source. Group history retains metadata after source access is lost. When a match involves an internal package, approve the domestic perimeter first. Both parties must have independently approved pins. Rebuild internal lines under current source access. Require the exact reporting period and remaining signed exposure for each taxonomy code. Count the full amount claimed, including residuals, across both seller and buyer roles. Changes to a transaction reference cannot increase that capacity. A partial match eliminates only the matched amount and retains the explained residual. Never use the external pack calculation path for an internal component.

Approved taxonomy lines support OCI separately from profit or loss for equity schedules. The legacy two-bucket summary still groups non-profit sections together.

### Client dimension revisions

`client-schema-revision.ts` validates bounded, date-effective definitions,
stable member identities and the versioned canonical digest.
`client-dimension-schema.ts` owns the scoped draft, retained edit seals,
independent publication and exact revision reads in `accounting-setup-ui-controller.ts`.
Chart access never grants an unrelated client or engagement access to a
revision. A reviewer must name the exact draft and digest and cannot be its
author or an editor. The legacy flat dimension list is not a revision fallback.
See [the C09/C12 evidence](../../../../../docs/evidence/C09/handoff.md).

Lifecycle handover uses the scoped review-note evidence reader. Every thread, including historical revisions, must have an independent recorded resolution with a grant effective at resolution time. Future grants cannot authorize earlier resolutions.

The scope workspace opens translation for an approved foreign external component. Its translation/workspace read returns the retained submission or approval under group read access. Before submission, preparation access is required to list source lines and approved direct observations. The calculator and workspace use the same taxonomy rules. Editing a date or its evidence invalidates the preview and review acknowledgement.

Component translation reads a current, approved external pin on an initial controlled foreign scope or an adjacent successor. Each translated predecessor component must have an independently reviewed translation. A component with a nonzero reserve carries it forward (`CARRIED_OPENING_TRANSLATION_V1`): equity keeps the amounts translated earlier, an equity line needs a historical rate of this period only for its change, and `opening` names the equity line that received the prior result and explains it. Unchanged equity has the purpose OPENING and cites the prior closing observation. A component with a zero reserve keeps the earlier format. Retain the approved prior run hash and the same translation policy. Select approved observations for the new period and translate its own lines. The pack must name the firm's approved taxonomy version by UUID. Assets and liabilities use the direct closing observation at period end. Equity and OCI require historical dates. Income and expense use documented in-period averages or an explicitly selected TRANSACTION observation for a documented transaction date. A same-day average cannot replace a transaction observation or vice versa. The older request shape retains the average basis for profit lines. Each non-closing line needs a documented basis. The preview identifies every observation and reconciles the signed reserve movement from differences at closing. Submission recalculates the exact preview and retains one immutable ComponentTranslation per approved pin. The original actor may retry identical input while the revision is current. A different MANAGE actor must review the exact digest. Approval replays the stored selections against current evidence and appends a TranslationReview only on byte equality. Both writes append a scoped security event. Historical results remain readable under group access after membership changes. An approved translation alone cannot authorize a run. Internal packages and foreign partial ownership stay closed.

`procedurePlanDigest` identifies the scoped adopted catalogue, procedure set and applicability revisions, retained definitions and latest risk-link revisions, and tailoring revisions. It excludes submissions, workpaper contents and review outcomes. A later unlink or restored applicability is a new planning decision even when its effective value recurs. Keep this distinct from `workprogramStateDigest`, which intentionally changes during execution.

`qualitativeRiskPlanDigest` summarizes the latest immutable revision of each native qualitative risk in an engagement, ordered by risk ID. It returns null for an empty register. Lifecycle version changes alone leave this history intact. Current risk visibility and professional clearance still require their own checks.

`acceptedPeriodBalance` checks the sealed worker result, balanced total, independent acceptance and current dataset under the exact firm, client and engagement. A date-only lookup still rejects duplicate periods. A reviewed mapping can pin its explicit period and dataset. The lifecycle service also requires the replayed accounting and materiality checks from `supplementalPlanning`. No legacy publication is created.

`applicableProcedureRiskIds` uses the same scoped retained procedures and current definitions as the fieldwork review. It reads the latest link on each applicable procedure before testing the risk ID. It also checks the current native adoption and each procedure’s latest event and link. An unlink, reassignment, superseded adoption or non-applicable definition cannot supply coverage. Native links are versioned independently of work submissions. A link or unlink changes the plan digest while procedures with no link history retain the original digest input. The staff fieldwork register exposes native procedures for risk linking only. Retained working paper creation remains separate.

### Domestic roll-forward corrections

A fully owned same-currency component correction preserves both the component's source scope in the current period and the approved opening scope and run hash from the preceding period. An initial scope remains initial. Even a different approved opening for the same dates is ineligible. Migration 202612200015 checks this alongside the existing approval, access, adjacency and current-run checks. The replacement starts empty and needs fresh component, perimeter and calculation reviews. No prior approval or elimination is copied.

### Recovering scope creation

The staff form generates one UUID `requestKey` for each scope creation and retains it in memory during an uncertain response. A second submission with that key cannot insert another version for the same firm, group and creator. Older callers can omit the key. Existing records remain unkeyed.

For recovery, `scope-options?requestKey=<uuid>` rechecks preparation access and filters saved versions by the current firm, group, creator and key before applying the list limit. Only that lookup returns `recoveredScopeId`. The form requires that ID and the submitted inputs to agree before opening the saved scope. A similarly configured version cannot confirm the request. Recovery never repeats the POST. After leaving the form, review the authorized records before attempting a new creation.

### Corrections to approved translated scopes

Scope options list up to 500 eligible member reporting periods per one-based `periodPage` (default 1). `hasMorePeriods` indicates another page. Periods sort by end date descending, then client name, period code and ID ascending. Opening pages apply to the displayed period page. Switching period pages clears the selected period, currency, translation inputs and prior run.

A component correction sends `correctionScopeId` from the authorized overview. The API resolves that exact source within the firm and group before the normal list limits, checks the original period against current membership and restricts opening choices to the original approved scope and run hash. Correction lookup cannot be combined with request recovery or later pages. Creation still independently validates the source, component and accounting inputs.

Scope options accept a one-based `priorPage` (default 1). Each page returns up to 100 approved run and successor period pairs in period-end and version descending order, then scope and successor IDs ascending. `hasMorePriorScopes` indicates another page. A page without a matching pair does not establish that the group has no eligible opening. Each request checks preparation access. Scope creation still validates the selected run and approval.

New scopes page approved rate sets and policies independently with one-based `rateSetPage` and `policyPage` (200 entries each). `hasMoreRateSets` and `hasMorePolicies` indicate another page. The displayed policies supply reporting currency choices for translation. Changing policy pages clears currency, policy, rate type and opening selection. Changing rate set pages clears only the rate set. Corrections return only the original approved configuration IDs within the current firm and cannot request later configuration pages. All saved settings remain subject to independent server validation.

The authorized scope options return `translationPolicyVersionId` with each approved prior run. A translated opening requires the identical policy. A matching currency pair alone is insufficient. Changing policy clears the selected opening without switching to initial consolidation. An older response without policy identity cannot supply a foreign opening. Domestic selection still uses the reporting period, method, currency and approved run. The write transaction independently verifies the original policy, approved run and reviewed foreign translations.

For a fully controlled foreign-operation scope, a correction can reference an independently approved external component on an approved perimeter. It retains the group revision, reporting period, currency, opening, approved translation policy, rate set, observation date and rate type. The Angular handoff loads these settings only from the authorized scope options. The API and migration 202612200016 check them independently. The new scope starts empty. Its component packages, translations, perimeter and run need their own reviews. Combined foreign partial ownership stays unavailable.

For foreign roll-forwards, new component translations bind the reviewed prior component, scope, digest and closing reserve within the translation digest. PostgreSQL resolves the same client and currency pair from the exact approved opening run. A missing match blocks submission. Only existing immutable translations without that proof retain the original run-only replay format. Deploy migration `202612200017_component_opening_source` with the matching server and UI before resuming submissions. Older writers cannot submit new run-only successors.

## Staff workprogram editor

The audit plan loads the catalog on demand. The procedure detail endpoint reads a single current paper, including references and review comments, for active scoped preparers, reviewers and approvers with engagement read and lifecycle authority. The catalog omits paper contents. Staff submissions and reviews include the adopted procedure ID and latest revision. The server locks the engagement and checks both before appending a revision. A returned paper goes back to its last submitter. Only a different eligible reviewer can accept or return a submission.

Existing unversioned service and HTTP callers remain compatible. Their writes do not gain the editor’s snapshot check. The editor keeps unsaved input in memory during conflicts and uncertain outcomes. Explicit discard reloads current evidence. Closing the editor refreshes the plan. After one second of inactivity the editor saves private working text to PostgreSQL. A draft belongs to one user, adopted procedure and base revision. The editor restores only that user's current editable draft. Prior revisions remain stored and do not populate a new revision. The editor checks the draft version on save and final action. An offline edit stays in memory until the user retries or discards it. Closing the page can lose unacknowledged edits.

The staff draft endpoint accepts one to ten distinct procedures for one engagement in a transaction. It records IDs and versions in the audit trail without copying working text or advancing procedure status. Apply migration 202612210004_procedure_drafts and provision API grants before rolling out the editor.

The editor offers applicability changes to scoped reviewers and approvers in an available phase. They can exclude an open procedure or restore an excluded one with a reason of 10–2,000 characters. The editor pins the procedure, revision and actor's draft version. The service checks them under the engagement lock and appends a new applicability event. Old drafts stay on the prior revision. The reason is part of the recorded decision and never autosaves as work. Existing unversioned callers retain the earlier tailoring behavior.

### Custom procedures

An active preparer, reviewer or approver with the required engagement capabilities can add a step during planning or fieldwork. After submission, a return to an editable state is required. The Angular editor sends the adoption ID and current count with the assertion and reason. Under the engagement lock, a concurrent addition invalidates that count. The server stores the instruction as the procedure title and appends a new immutable row. Earlier requests without an addition object preserve the historical format and still follow the phase gate.

A new step changes the procedure plan digest. Risk links are assigned separately through the reviewed fieldwork workflow. The staff editor can change the entry before confirmation. Published instructions and provenance are immutable. Use a reasoned exclusion and a replacement step for an open procedure that needs correction.

The existing fieldwork API also accepts a future post-signing release checklist step during Partner approval. That exception does not reopen planning, fieldwork or pre-signing work. The staff creation panel remains limited to planning and fieldwork execution.

### Standard catalogue review

Before adoption, eligible staff can inspect all standard procedures grouped by area with their due phases. The editor sends the reviewed catalogue code, version, SHA-256 digest and procedure count. The server verifies those values against its own catalogue under the session and engagement locks. The adoption event records explicit review confirmation only for a newly created adoption with that confirmation. Identical retries reuse the same adoption. Old empty commands remain compatible and cannot replace a different pinned catalogue. An explicit internal replacement must advance the version of the same catalogue. The separate independent library does not supply content to this flow.

### Firm procedure references (M2-05)

A reviewer adding an engagement-specific procedure can reference a published row from the independently controlled firm library. The engagement still needs its own instruction, assertion, area, phase and reason. A link requires explicit review, current library access, the current adoption and procedure count, and existing tailoring authority. The transaction validates the version, digest and exact row on the selected page. The insert trigger locks the firm and relevant grants before checking current policy and publication. No additional catalogue table grants are required.

Keep the 165 adopted procedures intact. Save the reference in the immutable addition and audit record. Read wording on demand through the authorized firm library endpoint. Revocation can make the original wording unavailable without changing the engagement instruction. An individual reference does not authorize bulk reuse or replace risk assessment and plan approval.

### Restoring retained group reports

Use `verifyAndRestoreGroupDeliverable` with the trusted archived digest, firm, group and scope, in an isolated directory. It reads the original six-place numeric tokens, validates component evidence against the manifest, and replays the consolidation engine and report grouping before writing. No component ledger, provider or live package is consulted. This cannot establish independent approval or custody from the bytes alone. Always obtain the expected digest from separate trusted evidence.

The restore publishes complete files without replacing prior evidence. A retry accepts identical bytes and can write a missing receipt. Use another isolated directory for each different restore. If a historical report merged identically named components and fails reconciliation, preserve the original and escalate for records review. Never regenerate a replacement under the old digest.

### Copied procedure integrity

A retry of adoption and any new custom addition recheck the copied standard rows against the adoption count and digest. Each stored template must retain all Revision 2.3 codes in their required areas and phases. Engagement additions are separate from the template and participate in readiness according to their own phases. The five lifecycle gates require an intact copy even when every row has been reviewed. On a mismatch, preserve the adoption and review history for investigation. The catalogue remains readable and does not advertise readiness or new additions.

The digest uses the existing area definitions and ordered procedure fields (code, areaCode, ordinal, title, duePhase). Keep the historical area definitions and serialization available when introducing another catalogue format. Never recompute a stored pin from a replacement library.

### Complete firm templates

During planning, a scoped reviewer or approver with current library access can apply a complete published firm version to the adopted standard programme. Use the staff workprogram's **Apply firm template** action. Supply an engagement instruction, assertion, area and due phase per row, then record the common reason and confirm review. The form keeps entries in memory while open. Discarding or reloading loses unsubmitted text.

The existing staff adoption command accepts a separate `firmTemplate` request. It locks the engagement, checks the adoption ID, procedure count and standard digest, and reopens the selected publication and all its pages with the requesting staff session. A draft, changed digest, incomplete or reordered set, or version already referenced in this adoption cannot be applied. The command appends each step with an immutable version, row, digest, section and page reference and writes one audit event in the same transaction. Custom codes already in use are skipped. A lost response requires reloading and checking the programme before continuing.

The standard 165 procedures remain mandatory. Added steps enter the existing plan digest, risk linking, applicability, independent review and completion checks. Access to library wording is checked separately on demand. No new table grants, migration or transfer of rights is implied.

### Critical confirmations

Cases for `CASH_BANK`, `INVESTMENTS` and `LEGAL` start as Critical (R23-D05). The database sets `criticalByDefault` when a case is registered. The Engagement Partner may lower one until the request is approved for sending. After that the service and the database both refuse. Alternative procedures never resolve a Critical case. `criticalConfirmationCompletionEvidence` returns the cases without a usable reply and how many still wait for an outcome. Reporting uses both to decide which opinion is possible.

### Confirmation response review after issue

A response review takes the engagement lock and checks the actor's scope before consulting reporting's `hasIssuedAuditRelease`. If the review commits first, issue sees the updated reliability assessment. If issue commits first, the review returns `CONFIRMATION_REVIEW_FROZEN` without changing evidence. Later information belongs in the amendment process. This check applies even while the engagement still awaits countdown.

### Restoring a linked group history

Use `bun --no-env-file packages/server/scripts/restore-group-history.ts INVENTORY SOURCE_DIRECTORY RESTORE_DIRECTORY` from the workspace root. Keep the trusted JSON inventory separate from the reports. Supply the firm's `firmId`, the `groupId` and a `reports` array in opening order, starting with the initial consolidation. Each entry needs a local JSON basename (`file`), `scopeVersionId` and the independently retained `expectedSha256`. Use plain filenames with letters, digits, dots, underscores and hyphens, starting with a letter or digit. Do not calculate expected values from files under investigation.

Use a private isolated destination, separate from the source. The command verifies every report and its link to the preceding scope and run before publishing any report. The reporting currency, method and group revision must stay consistent. A component with a translation reserve must continue in the next report in the same currency, and its unchanged equity must cite the prior closing rate. Keep alternate revisions in separate histories. Read `retention-history.json` for the ordered report files and their opening references. Retry interrupted writes with the same inputs. Never remove or replace conflicting records.

This procedure verifies the links recorded in v1 report bytes. Obtain the authorized terminal scope, calendar continuity, underlying approvals and translation policy evidence separately. The procedure cannot establish whether the supplied history reaches the latest reporting period, whether retention labels are effective or who has custody. It never issues reports, posts entries or changes retention policy.

### Private GL part staging

Use the existing authenticated GL preview for each complete CSV part. POST
the same reviewed multipart form to `/api/ui/engagements/:id/general-ledger/stage`
with query keys `streamId` (UUID), `partNumber` (zero based), `expectedParts`,
`expectedJournals` and `expectedLines`. Keep the declaration and client
context fixed. Parts must arrive in order. A retry returns the original part
receipt. GET `/api/ui/engagements/:id/general-ledger/stage/:streamId` returns
current progress and the last file hash to the uploader with current write
authority. Compare that hash with the local source before resuming.

ClientLedgerPart is separate from ClientLedgerBatch. Receiving all declared
parts does not seal a ledger. Never use these bytes for accounting until an
authorized final review rechecks the full stream and publishes atomically.
The temporary storage ceiling is 100,000,000 bytes across all streams for
one actor and engagement. There is no automatic deletion or quota reset.

POST `/api/ui/engagements/:id/general-ledger/stage/:streamId/review` with
the staff session and CSRF header to recheck the complete stored stream.
The server reads one part at a time and revalidates current write authority,
accounting context, raw and canonical digests, declared counts, cross-part
identities and balances. The response contains the ordered stream digest,
review revision, counts, debit, credit and explicit risk metadata status.
No raw rows or file bytes are returned. A review is a point-in-time preview.
Any later publication must revalidate it under the write lock.

### Publishing a reviewed stream

POST `/api/ui/engagements/:id/general-ledger/stage/:streamId/publish` with
the staff session, CSRF header and JSON fields `reviewed: true` and
`revision` from the complete review. The uploader must still hold write
authority. The service locks intake, rechecks every part and context, writes
the ledger rows, seals once and records the audit event in one transaction.
A stale review, invalid population or failed audit rolls the transaction back.
Retry the same stream and revision after a lost response to recover its
batch ID and source hash. Independent source acceptance is still required.

For gl-stream-v2 the raw hash identifies the ordered manifest of part file
hashes. The normalized hash identifies numbered canonical chunk digests.
Retain the immutable ClientLedgerPart rows. Do not treat the manifest hash
as a hash of a single CSV. New streams with explicit manual and year-end
flags on every row use gl-stream-v2-attested. The parser hashes each
journal ID, NUL, line ID, NUL and the two ASCII flag digits in that order
using UTF-8 and SHA-256. It hashes the concatenated sorted lowercase hex
digests. PostgreSQL recomputes this root from the stored lines and journals
before sealing. The immutable proof also binds the scope, batch, counts,
file and dataset hashes, parser version and review revision.

Analysis requires independent source acceptance, current selection,
the existing grants and at most 5,000 journals. Larger streams retain
the proof without enabling interactive analysis. Streams missing explicit
flags and historical gl-stream-v2-explicit batches cannot acquire proof
after sealing. No historical values are inferred.

## Nest composition

`fieldwork.module.ts` registers this module's controllers. Providers belong there too; `AppModule` only imports the module.

## Staff UI controllers

The accounting and fieldwork routes under `api/ui` are one controller per use case, listed in `period-ui-controllers.ts`: consolidation, native invoices, native ledger, accounting periods, accounting setup, ledger intake, preparation, adjustment journals, mapping and statements, and workpapers. `ui-controller-support.ts` holds their shared transport helpers (identifier check, upload reading, and the no-store answer with its session recheck). A handler parses input, calls one domain function and maps the result.

## Representation letter

`representation-basis.ts` holds the text and the person who signs, and names what must come first. Preparing needs the staffed manager
or Partner; sharing needs somebody else and approves the letter. The assigned Partner accepts a signed copy or sends it back with a
reason. Differences that change after a letter was made ask for a new letter. Test: `apps/api/tests/whole-audit.integration.ts`.

## Statement lines and charts

`StatementLineService` (`statement-lines.ts`) owns the firm's list of statement lines, stored as `TaxonomyVersion`. A version has its own
name, one person prepares it and another approves it, and an approved version never changes. `suggestedChartAccounts` proposes the
accounts of accepted trial balances for a draft chart; nothing is stored before a person has checked the types. `mappedStatementLines`
gives reporting the lines of the client's latest approved mapping.

## Samples of ledger entries

`sample-selection.ts` draws and evaluates a sample without a database; the hand-calculated examples in `docs/decisions/T003-methodology-golden.json`
are its test. `audit-samples.ts` keeps the draw, each result and the review for one procedure of the workprogram (docs/parity D-P103). The seed
comes from the ledger and the plan. `sampleObstacle` stops the submission of a procedure with untested entries and its acceptance without a
reviewed sample. A sample with an exception cannot be withdrawn, also when the exception was corrected later. When another ledger is accepted,
earlier samples stay on record and the procedure needs a new one.
