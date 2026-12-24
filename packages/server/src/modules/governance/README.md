# Governance
Purpose: own firm/client/engagement lifecycle commands, materiality, risk and the governance domain described in the architecture plan.
Owned use cases: guarded engagement lifecycle commands; pure materiality/risk-band rules; persisted version-bound materiality assessments with segregated approval; persisted risk bands with database-derived colour and Partner clearance; owner assignments bound to the exact assessment and risk. Partner activation of UI drafts uses the commercial facade for the current offer, fee allocation, signed letter and acceptance evidence. The original onboarding command path remains separate.
Owned tables: EngagementActivation (immutable), EngagementHold, EngagementTransition, MaterialityAssessment (append-only, frozen when approved), RiskItem, RiskBandAssessment (append-only), RiskPartnerClearance (append-only), RiskOwnerAssignment (append-only), ClientPublicInterestClassification (append-only, versioned per client, recorded only by the quality partner through `PublicInterestService`), ServiceIndependenceApproval (append-only, versioned per audit and accounts-preparation engagement, recorded only by the audit's Engagement Partner through `ServiceIndependenceService`). Engagement itself is platform-scoped ownership.
Public services: activationState, previewActivation, executeActivation, lookupActivation, activateDirect, applyLifecycleCommand, lifecycleHistory, permittedCommands; deriveBenchmark, validateMateriality, calculateMateriality, riskBand, riskRoute; calculateMaterialityAssessment, approveMaterialityAssessment, latestMaterialityAssessment; createRisk, assessRiskBand, clearRiskBand, currentRisks.
Published events: none yet; audit events and history rows are written in the same transaction.
Consumed events: none.
Allowed dependencies: the commercial public facade, platform services (db, authorization, decimal6) and shared browser-safe contracts.
Forbidden dependencies: another module internals or owned-table mutations.
State transitions: lifecycle commands are named and the target state is derived; `nextState()` is presentation-only. Materiality and risk are append-only series whose approval/clearance binds one exact record.
Critical invariants: scoped authorization re-checked inside write transactions, optimistic expected versions, required command evidence, append-only history and audit, idempotent replay; materiality binds an exact published version and taxonomy version, the calculator cannot approve their own assessment, a newer publication makes it stale; a risk colour is derived and independently re-validated by the database, and only the current red band can be cleared by a Partner-capable user.
Relevant tests: tests/lifecycle.integration.ts, tests/materiality.test.ts, tests/materiality-persistence.integration.ts, tests/risk.integration.ts (real PostgreSQL where state is involved).

Functional source: docs/requirements/CURRENT.md (unchanged v2.1). Decision defaults: docs/decisions/register.json. Production evidence and task completion remain separate from this module scaffold.

### Private engagement directories (T064)

The commercial command checks the current Partner decision and period or the independent acceptance-case clearance. It invokes `ensureEngagementDirectory` through the governance facade inside the same transaction. Creation after a prior decision and activation of an older draft also check for a missing directory. The engagement ID identifies the immutable receipt. Its five category rows must be complete at commit. A retry preserves the original authority, provider, prefixes and single audit event.

Only the local object store uses the logical category prefix for new uploads. Existing upload sessions keep their keys. The receipt records the initial Graph binding state for later recovery. It neither provisions remote folders nor grants a portal membership.

### Legacy portal gate (T073)

The lifecycle command rechecks the issued letter, exact accepted proposal and both independent approvals after confirming a single receipted and fully settled advance. The same evidence resolver drives preview and commit. A paid invoice by itself cannot move the engagement into planning. This command handles the engagement lifecycle. Issuing an external invitation requires verified contact authority and a separate delivery record.

Planning readiness and new approvals replay the latest saved assessment against D19 using the published digest, taxonomy and six-place thresholds. A replacement calculation makes earlier assessments stale even on the same publication. A legacy assessment missing its raw calculation, or one with inconsistent policy, hash or thresholds, needs recalculation. Preserve the historical record and its original approval.

Materiality approval requires a scoped MATERIALITY_APPROVE grant valid when the decision was made. A grant begins inclusively and expires exclusively. A revocation at or after the recorded instant preserves historical reliance. New approval also requires current membership, role and capability.

### Explicit materiality rounding

POST /api/v1/engagements/{engagementId}/materiality/{assessmentId}/rounding accepts decimal strings for planningMateriality, tolerableError and sadThreshold, a rationale and a UUID idempotencyKey. The assessment ID pins the latest draft. The authenticated internal user needs engagement read access, MATERIALITY_MANAGE and one effective AUDIT_MANAGER assignment. The grade alone conveys no authority. The practice facade resolves the grade on the UTC day with an exclusive end date.

Migration 058 stores a decision as a new draft referencing its predecessor. calculatedBy retains the original calculator. roundedBy identifies the manager and calculatedAt records the effective revision time. The audit event records the computed amounts, adjusted amounts and percentage deltas. List and latest expose rounding provenance. The database freezes predecessors and decision inputs. Repeated decisions use the original calculation for all three bounds. The current Partner approver must differ from the calculator and deciding manager. Keep the existing D19 calculation input for compatibility.

### Staff materiality commands

PlanningUiController exposes state, preview, actions and receipt lookup for ROUND_MATERIALITY and APPROVE_MATERIALITY. The preview binds the canonical fields, engagement basis, actor generation and request reference. The write repeats the checks under lock and uses the same unit of work for the domain command and append-only PlanningReceipt. Recovery checks current authority and returns the original snapshot even after approval. Mapping approval IDs identify the target approval. The import supplies the dataset digest. No mapping version is inferred from a publication sequence.

### Audit plan reads

The staff plan joins the current assessment, risk routing and effective staff grades with fieldwork's reviewed sources and authorized paper summaries. Permission checks use effective grants and the membership role. A newer assessment suspends reliance on prior risk bands, owners and clearance. A native balance publication has no reporting-period mapping version. Keep its calculation separate from reviewed period contexts. The limitedPlanning response explicitly identifies the missing registers and actions to Angular until the corresponding workflows are available.

Period materiality uses a reviewed mapping, exact dataset digest and explicit or unambiguous context. Recompute D19 results against the current mapping before reliance. Rounding appends a revision. The staff audit plan owns these receipts. Publication-only clients cannot approve or round period records. A period approval alone cannot authorize fieldwork.

Staff risk identification uses the reviewed planning command transaction. It requires engagement read and risk management authority. Retain the original assertion, drivers, significance and planned response. Severity derives from significance. A later balance-based band is a separate assessment and cannot downgrade a significant identification. The audit plan displays the full description when it exceeds the v1 list limit.

Reviewed assessments require an explicit account from the approved materiality source. D05 uses the absolute balance and six-place thresholds. Significance, fraud or a critical estimate forces red. Retain scores and rationale as evidence. Red requires independent Partner review before assignment. Bind clearance and owner receipts to the current assessment and derive the owner's grade from current scoped staffing. Reassessment invalidates both decisions. Legacy v1 writers cannot replace a reviewed band or act on it.

### Lifecycle risk clearance

Report authorization checks the latest scoped risk assessment against the current approved planning basis. A Red assessment requires a distinct Partner clearance on that exact assessment and a scoped grant effective when the decision was recorded. A later materiality revision suspends reliance on earlier risk decisions. The lifecycle still requires separate opinion and signature-artwork approval evidence.

Manager handover additionally checks that Amber and Red risks have an assignment to a currently staffed person at the minimum grade. A superseded assignment or changed staffing cannot satisfy this check. The separate programme, memorandum and confirmation gates remain required.

Forward lifecycle commands recheck active engagement holds and client archival inside the transition transaction. Rejection and return for rework remain available under their existing authorization and reason checks.

The audit plan exposes a separate return for rework in MANAGERIAL_REVIEW on active financial-statement audit clients. Assigned audit managers and Engagement Partners need current engagement read and lifecycle grants. A list of changed sections names the differences from the last approved plan. An empty list means no change, while null means that comparison is unavailable. The staff POST at `/api/ui/engagements/:id/audit-plan/rework` requires a confirmed reason, current engagement version and idempotency key. It invokes only RETURN_FOR_REWORK. The resulting fieldwork state retains holds and review notes. Any changed plan still requires Partner renewal. At PARTNER_APPROVAL only the assigned Engagement Partner may return the work. An opinion or signature recorded before that return no longer authorizes the report (`reporting/partner-return.ts`). At DELIVERABLE_RELEASE the same Partner withdraws the authorized report this way, until its bundle is issued or the time to complete the file is over (`report-withdrawal.ts`, D-P79).

During fieldwork the staff audit plan shows the current return reason and any later Partner renewal to assigned preparers, reviewers and approvers with current engagement read and lifecycle authority. The notice ends on resubmission. A recorded renewal does not establish current eligibility. A separate confirmation appears only for a complete submitted workprogram under a current versioned plan. The authenticated POST at `/api/ui/engagements/:id/audit-plan/submission` binds the actor, approval, current plan and procedure state, workprogram submission and engagement version. The existing lifecycle command rechecks the evidence under lock. This moves work to managerial review without granting clearance or creating a workprogram submission.

Manual archive locking requires a recorded final-package release transition, an effective Engagement Partner grade, the scoped lifecycle capability and approver role, and a reason. The lock records the release and grade assignment IDs. This is a prerequisite guard, not proof of signed bytes, automatic 60-day enforcement or complete archive retention. Final-package release remains blocked until its independent evidence is implemented.

Fieldwork submission rechecks the current independently approved materiality basis, including the publication and policy fingerprint. A replacement draft or stale basis blocks submission even if the engagement previously entered fieldwork. The separate complete workprogram gate remains required.

Audit fieldwork, managerial review, report authorization and package release commands require the exact `FinancialStatementAudit` route. Other services need their own approved completion criteria. A missing legacy route cannot authorize an audit transition.

Red risk clearance requires an effective Engagement Partner grade, an approver membership and a current scoped grant. Lifecycle reliance checks the grade and grant at the recorded decision date, preserving historical decisions after a later change of grade.

Risk owner assignment checks the effective scoped staffing grade on both the legacy and reviewed paths. Caller-supplied staffing levels cannot establish authority.

Partner clearance and manual archive locking also require the exact engagement's effective Partner staffing assignment. Risk-clearance reliance checks the assignment interval at the decision instant, preserving a decision made before later revocation.

The planning team requires an effective assignment on the exact engagement, a matching practice grade and membership role, and current scoped engagement read authority. A firm grade or membership alone cannot qualify a risk owner. Revocation removes the person from current owner eligibility and can block handover without changing historical decisions.

Risk assignment, lifecycle reliance and both risk read paths validate the Partner clearance's grant and staffing at the recorded decision instant. The reviewed clearance action also requires a current Partner assignment before it is offered.

`AUTHORIZE_FINAL_REPORT` and `RELEASE_FINAL_PACKAGE` in `lifecycle.ts` evaluate real `reporting`-owned evidence via `auditReportAuthorizationEvidence` and `auditFinalReleaseEvidence` (`../reporting/public.js`) alongside `finalInvoiceEvidence` (`../practice/public.js`) and `unresolvedReviewNotes` (`../fieldwork/public.js`), remaining fail-closed whenever opinion, D08 signature approval, verified signed LOR, release bundle or final invoice evidence is absent or stale. `LOCK_ARCHIVE` still requires a recorded `RELEASE_FINAL_PACKAGE` transition and active Engagement Partner authority.

Planning approval and submission recheck risk routing against the current approved materiality. Each risk needs a current assessment. Amber and Red require an effective qualified owner, and Red requires an independent Partner clearance of the exact assessment. Successful transitions retain the assessment, owner assignment and clearance identifiers in their evidence. The commercial engagement overview reads the same routing check through `planningReadiness`. Its materiality flag remains independent of risk readiness.

For engagements with versioned planning approval, report authorization and package release compare the current planning evidence with the latest approved sections. A changed section or unmet planning prerequisite blocks the transition with `PLANNING_IMPACT_REVIEW_REQUIRED`. A successful transition records the planning approval ID. The same comparison serves Reporting inside the caller's transaction. This does not add a return edge from Partner approval or delivery.

A successful locked `START_FIELDWORK` records `planningApproval` schema version 1 in the transition and audit event. The transition supplies the actor, engagement version and time. The snapshot pins publication, mapping, materiality, workprogram state at approval, risk routing, effective staffing assignments and latest saved milestone revision. Empty staffing and null milestones describe absent evidence. They confer no authority. The workprogram digest includes execution status and changes during normal testing, so it cannot by itself distinguish a plan amendment from ordinary work.

The terms section includes the activation receipt, acceptance path, original decision and review basis when present. It also records the current accepted letter and any linked fee agreement and quotation. A newly linked agreement requires impact review even when the letter bytes are unchanged. Previously approved snapshots with no such links remain comparable. Existing activations or linked agreements missing from a historical versioned snapshot require renewed review.

### Reviewing an amended audit plan

Read the engagement's lifecycle gates and compare the current audit plan to the previously approved evidence. `START_FIELDWORK` accepts the returned `planDigest` as `expectedPlanDigest`. The digest is required for engagements with a recorded activation or issued letter. Older direct callers without either record may omit it. New callers should always send it.

During fieldwork, `REAPPROVE_PLAN` lists changed sections and supplies a digest bound to the previous transition and the current planning inputs. To renew approval the assigned Partner needs `LIFECYCLE_COMMAND`, a reason, the expected engagement version, an idempotency key and that exact digest. Changes after the read require a fresh review. Success appends a new transition linked to the previous approval, increments the engagement version and stays in fieldwork. The existing decision is never edited. Unchanged plans cannot be renewed.

Submission compares the latest versioned approval with the current plan and blocks on unresolved changes. Older fieldwork without a versioned approval retains its previous submission checks. Review uses the effective scope, accepted terms, publication, materiality, staffing, schedule, risk routing and procedure definitions. Normal work execution does not change the plan digest. Section names describe the affected areas. They do not convey command permission or disclose staff assignments and letter contents.

The staff audit plan offers renewal during financial statement audit fieldwork when a current matching plan is eligible and has changed. Both command and staff routes require an active engagement Partner assignment and grade, including on receipt replay. The transition and audit record the assignment ID. The staff route uses the session and engagement locks, rechecks authority, requires explicit review and invokes the same lifecycle command in the transaction. It cannot dispatch arbitrary lifecycle commands. Re-read the plan after a refused or uncertain response.

The risks section compares both materiality-based routing and the native qualitative register digest. A new identification, band, Partner review or owner decision requires impact review. The digest establishes change only. It does not establish a procedure link or designate an independent reviewer.

Initial staff approval uses the same session and scoped authority checks as renewal. The staff approval endpoint requires a current digest, confirmation, reason, assigned Partner, manager and preparer, commercial mandate and saved schedule matching the period end. The earlier issued-letter workflow pins and rechecks the accepted proposal, independent clearance and receipted advance. Even before a reporting profile exists, these references must match the latest recorded portal activation. An incomplete or conflicting activation blocks planning and downstream comparisons against a versioned approval. The newer workflow uses activation and accepted letter evidence. A preview never starts fieldwork.

For a recorded activation or issued letter, the lifecycle service checks staffing and period-matched milestones even for internal callers. Incomplete staffing or scheduling suppresses the approval digest and blocks renewal or submission. The initial approval records the Partner assignment and rechecks authority before receipt replay. Readiness depends on the assigned team even when the reader is a preparer.

For activated audits with an accepted letter and linked fee agreement, initial sign-off can cite a current independently accepted and mapped reporting-period trial balance. The snapshot records the period, dataset revision and digest, source decision and generation, mapping version, taxonomy and currency. It cannot combine a finalized import with a period mapping. A date-only lookup must identify one period. The review can distinguish two bases with matching dates only through the explicitly selected mapping. Existing manual-result constraints still exclude rounded period assessments and multiple reviewed mappings. The period balance check is limited to the supported single-entity context without a reporting book. Earlier publication-backed approvals retain their publication sequence.

For a risk identified as significant or marked significant by its latest assessment, readiness and lifecycle checks require a nonblank assertion, a recorded response and an applicable procedure currently linked to that risk. Red classification alone does not imply significance. The independent Partner clearance and current execution owner checks still apply separately. The risk and assessment IDs pin immutable records and the procedure plan digest pins link revisions. Links may come from retained procedures or the current financial-statement audit workprogram. An earlier adoption never supplies coverage for its replacement.

### Significant risk review

A significant financial-statement risk needs an execution owner and an independent reviewer. The plan proposes the sole current Engagement Partner with approver membership, effective staffing and scoped risk clearance authority. The Partner must be independent of the assessor and execution owner. Approval records the reviewer and staffing assignment alongside the assessment, owner assignment and clearance in the plan snapshot. Later checks resolve authority again. Revocation blocks progress while preserving the original clearance. The plan shows a previous approval only for matching assessment, owner and reviewer assignments.

Plan approval and renewal bind the exact verified signed PDF, its SHA-256, verification ID and review time when commercial acceptance used a signed copy. The Partner sees the verification time and, independently, any receipted proposal revision. A later upload cannot replace the selected copy. When comparing older approvals without a PDF reference, the same acceptance's unique immutable verification counts only if commercial validation succeeds and verification predates or coincides with approval. All other terms still participate in comparison. Stored approvals are never rewritten.

A reporting-period approval records the selected accounting basis from the materiality context whose period, book, dataset and mapping passed independent replay. The source digest covers that basis. Renewals compare it with the previous approval. A historical approval without an explicit basis can recover it only from the same immutable ClientReportingPeriod ID. Dates alone cannot identify the period. A publication supplies no period basis. This accounting label does not establish a reporting framework or edition.

A plan backed by an accepted letter pins the accepted offer revision and digest. Older plans can recover that immutable reference only through the same revalidated proposal and acceptance. The review screen distinguishes the engagement profile from the proposal profile for Partners with commercial authority. A difference prompts review without assuming that a proposal label establishes the engagement reporting framework or edition. Commercial prose stays out of lifecycle evidence.

For a receipted advance, initial approval and renewal show the accepted service wording and letter issue time only to the assigned Partner with current firm-wide commercial authority. Commercial reads the unique issued letter in the same engagement and the accepted proposal at the verified revision. The service description is distinct from the engagement service profile. The existing mandate pins remain unchanged.

During plan approval and renewal the commercial projection distinguishes an accepted amended letter from the original proposal. The assigned Partner needs current firm-wide commercial authority for authorization, dispatch and acceptance dates, channels and the accepted document link. The existing download route rechecks authority. These display details do not change the plan digest. Approval continues to bind the exact document and response through the accepted letter reference.

For engagements with a versioned planning approval, managerial approval compares the current planning inputs with the latest Partner decision using the same section comparison as fieldwork submission. The manager can return changed work to fieldwork for rework and Partner renewal. A new assessment with unchanged amounts still changes the approved assessment identity. Ordinary execution and review progress do not change the procedure plan. The separate completion checks still apply. This adds no transition after managerial approval.

### Audit reporting profiles

`recordAuditReportingProfile` is an internal service for activated financial-statement audits in planning or fieldwork. It records a new immutable revision against the current activation, client, period and currency. The author supplies framework, edition, period rule, accounting method, review hierarchy and template family. The engagement version and last profile revision must both match. An active scoped audit manager or assigned Partner can record evidence. Method-owner approval and release evidence require a different actor from the creator. Each stage can be recorded once per revision.

Stage names describe evidence references. They confer no permissions and do not establish that an external owner approved a policy, a live test passed or a report was issued. An accounting basis, package layout or group profile cannot substitute for the engagement profile. The plan uses the latest engagement revision. It requires an independent METHOD_OWNER_APPROVAL for that exact revision and matching period and currency. Initial approval, renewal, submission and managerial review all resolve the profile. Planning evidence pins the profile and decision IDs plus the fields shown to the Partner. Private evidence references stay out of the plan. With no profile on record the earlier approval path remains available and makes no claim about framework adoption.

For an assigned Partner with planning authority the plan reports a blocked profile's revision and either a period/currency mismatch or missing independent approval. The response excludes draft fields, internal evidence references and approval controls. A renewal compares each field to the last approved plan snapshot. Intermediate revisions do not replace that comparison baseline.

The audit plan offers **Manage audit reporting profile** to assigned audit managers and Partners who have both engagement read and lifecycle authority on an active, unheld financial-statement audit with an eligible activation. Only the dedicated staff GET at `/api/ui/engagements/:id/audit-plan/reporting-profile` returns editable draft fields. Its POST accepts a confirmed new revision or an independent method-owner evidence reference for the exact current revision. Both commands bind the actor, scope, engagement version, activation, period, currency, profile and decision to the read digest. Refresh after a refusal or uncertain response. The author cannot enter their own approval. Live and release stages remain internal. No reference text is returned to the browser.

Earlier financial-statement audits can record the same profile against the scoped issued engagement letter. The latest portal activation must identify the same client-approved proposal, independent Partner clearance, invoice and receipt as the current lifecycle checks. Proposal dates and currency must still match. PostgreSQL requires exactly one source per revision. An EngagementActivation takes precedence, even when ineligible. A profile tied to the earlier letter then needs a fresh revision and independent decision. No activation or commercial record is synthesized.

Where a renewed plan has a complete staff review, its currentPlan shows the trial balance publication or mapping version, reviewed procedure count, team names and roles, fieldwork and reporting dates and filing cutoff from the same evaluation as the renewal digest. These are current values. The changed sections still identify the impact since the last approval. No staff assignment identifiers or evidence links are added. Earlier responses without this projection remain readable.

### Currency in plan review

New Partner approvals pin the engagement currency in the scope and review digest, even when an approved reporting profile is absent. A later currency change requires impact review. Existing reporting-profile and verified period checks can also require replacement evidence. Compare pre-change approvals only on the dimensions recorded at approval. Never fill a missing historical currency from the current engagement.

The Partner sees the engagement currency and the currency of the approved materiality source separately. Planning performs no conversion. No reporting profile means that the plan does not establish a framework or edition. Existing commercial, materiality, source, profile and authorization gates continue to apply.

### Workprogram references during Partner review

Initial sign-off and plan renewal display the adopted catalogue code, version and SHA-256, adoption revision and total procedures. The total includes excluded procedures and additions. The separate planning count includes only applicable, reviewed procedures due at planning. The Partner can expand the catalogue details to check each saved firm library version ID, digest and linked count.

Fieldwork reads immutable references on the selected adoption in procedure order. Distinct published versions remain separate even with identical content. The review neither fetches source wording nor grants library access. The existing approval digest continues to bind the adoption and procedure identities. These review fields do not rewrite saved approvals.

### Archive assembly clock

New final-package transitions schedule the enforcement job in the release
transaction. The signature approval attached to that exact bundle sets the
clock: 60 calendar days from the earlier of the report date and the signature
date, both read as Doha days, at Doha midnight (R23-D02). Completion displays
the same target. Clocks recorded without a report date keep their original
UTC signature date. A delayed release can therefore create an already-due job.
A hold or Partner rearm preserves the elapsed deadline.

After release, assembly is administrative only. `requireAuditWorkOpen` refuses
new risks and materiality once the final package is released. A closed file
accepts only linked addenda. Files are kept for ten years; a database trigger
refuses deletion of an engagement or its documents.

A stored deadline remains authoritative for an existing job. Escalate a
difference from the signature target to the Records owner. Never reset or
silently rewrite old jobs. If the schedule is missing, consistent retained
release dates can explain overdue status but cannot supply an early-lock
readiness digest. A timer alone never establishes a committed archive freeze
or an observed secondary copy.

A failed legacy deadline can still explain an overdue archive when the
final release transition is missing. Keep the deadline visible, withhold
rearm and refer the missing evidence to the Records owner. A new retry
must reference the recorded release and preserve the original cutoff.
A deadline payload alone cannot supply that release.

A Partner retry receipt must match the current release, enforcement event,
original cutoff, engagement, request key and rationale. Verify its failed
predecessor in the same scope before returning a replay. A legacy predecessor
may omit its release ID. An explicit ID for another release is a conflict.
Do not replace conflicting jobs or append a second retry event.

Scheduled freeze locks the engagement and checks its firm, client, event
and classification before inspecting holds. The engagement ID is globally
unique. The composite foreign key in migration 202612150019 ties each hold
to that engagement, firm and client. Check only for an unreleased hold by
engagement ID using the worker's existing column access. Never use a job
payload to infer the release actor when transition access is unavailable.

## Nest composition

`governance.module.ts` registers this module's controllers. Providers belong there too; `AppModule` only imports the module.

### Other services to an audit client (R23-D03)

`serviceIndependenceBlockers` is the one rule for services beside an audit. It refuses internal audit, and refuses accounts preparation unless the client is marked as not a public-interest entity, the audit's Engagement Partner approved independence on that marker, and no person is on both teams. Activation, report signing and report authorization call it. Agreed-upon procedures are not restricted. The pairing of engagements and the team comparison live in `platform/team-separation.ts`, because staffing in other modules uses them too.

### Overdue fees of earlier work (R23-D01)

`OverdueFeeAssessment` is the Engagement Partner's append-only decision on the invoices that `overduePriorFees` of practice lists. The gate
`PRIOR_FEES_OVERDUE` stops the authorization of an audit report until every listed invoice is settled or covered. An assessment covers an
invoice only up to the amount owed when it was made.

### Steps after fieldwork

`workflow-decision.ts` records the manager's approval, the authorization of the report and the final package for the staff interface.
The staffed manager or Partner ends the manager review; the other two need the assigned Partner. `applyLifecycleCommand` checks the
evidence again. The plan, the return to fieldwork and the archive lock keep their own commands. Test: `apps/api/tests/whole-audit.integration.ts`.
