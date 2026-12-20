# Practice management requirements gap checklist

Compared [requirements.html](../../requirements.html) (SHA-256 `7f0491b4a6f429d9880333dca3ada5ec84d9c6d438c0a0f2b33ab0c89c8700e0`) with main at `caa5ca43` and the [traceability register](traceability/README.md).

After normalizing punctuation, spacing and case, the HTML contains all 50 control titles, 11 exit criteria, 165 procedure texts, 54 scenario descriptions and expected outcomes, and ten decision titles in the Revision 2.3 catalogue. This establishes the inventory only. The checklist combines the register’s prior evidence with a focused review of the workflow and client offboarding. It is not a fresh execution of all 314 checks. Categories overlap.

## Workflow changes in this revision

- [x] Extend the native planning-only workflow to display the current phase for fieldwork, manager review and partner sign-off under the existing active-audit, dual-permission, scope and hold checks.
- [x] Display all seven phase labels and highlight only the current phase. Show completed and applicable task counts separately from clearance. Exclude cancellations and reject inconsistent stage, phase or label combinations.
- [x] Show the next forward transition and the current viewer’s unmet evidence checks in the active audit workflow. Evaluate the existing governance rules inside the authorized task snapshot. An empty list cannot establish approval or permission to advance.
- [x] Complete CTRL-02. Native engagement workflow covers all seven display phases across `PORTAL_ACTIVE_PLANNING`, `FIELDWORK_EXECUTION`, `MANAGERIAL_REVIEW`, `PARTNER_APPROVAL`, `DELIVERABLE_RELEASE`, `COMPLIANCE_COUNTDOWN` and `ARCHIVED_READ_ONLY`, with period-bound `sourceMode`, staffed team, forward evidence gate, authoritative release/archive/amendment summary and separate secondary SharePoint observation (never inferred from task totals or the 60-day timer). Verified by `apps/api/tests/audit-deliverables-early-lock-amendments-ui.integration.ts`, `apps/api/tests/fee-payments-ui.integration.ts` and `apps/ui/src/app/features/engagements/engagement-workflow.spec.ts` (8/8). Note: local Playwright subcheck requires pinned Node `26.15.0` (this machine has `26.13.1`) and runs in CI.

## Client offboarding

- [x] Count open and in-progress tasks with complete engagement read and task coverage. Exclude cancelled and completed tasks.
- [x] Combine unresolved retained requests (excluding accepted and closed) with native publications. Private drafts and proposals do not count. A follow-up or reply changes the review digest without clearing or duplicating the request. Withhold totals without complete engagement visibility and native staff access to published requests.
- [x] Count unreleased legal holds only for authorized firm-wide management. Keep reasons, request contents and task titles out of the assessment.
- [x] Bind the reviewed digest to the underlying findings. An open task changing to in-progress invalidates a prior review even when the count stays the same. Refresh any pre-change readiness report before recording a new decision.
- [x] Bind each authorized engagement ID and exact lifecycle phase to the review digest. A change between phases displayed as Draft invalidates a new closeout, while an existing receipt remains recoverable. [PostgreSQL evidence](../evidence/C04/handoff.md#offboarding-review-across-engagement-phases).
- [x] Include client-only work with client-wide read and work grants. Engagement-only scope cannot disclose the total.
- [x] Count local archives lacking an independently reviewed, complete latest manifest with a matching digest. The release archive integration test checks the empty, built and reviewed stages. External custody remains separate.
- [x] Use the existing unbilled-time classifier under the finance snapshot. Exclude superseded entries and invoiced time, count reserved, review-required and unallocated entries, and withhold unsupported or inconsistent totals. This uses the existing D-P23 approved-entry model and does not resolve D07.
- [x] Give firm-wide administrators a separate client grant-holder count in Users & Access. The PostgreSQL fixture verifies disabled identities, duplicate holders, expired and revoked grants and denial for preparers and scoped administrators. Chromium verifies client selection and clearing at 390 pixels.
- [x] [Review unrevoked local portal memberships separately from staff grants](../microsoft365/permission-matrix.md#offboarding-grant-review). Count each client engagement membership, including disabled accounts and archived engagements. Keep the count restricted to firm-wide administrators.
- [ ] Verify external access disposition. Populations over 10,000 findings in a category remain unknown. A review cannot authorize automatic client archival.

The PostgreSQL 18.6 client archive integration suite covers cross-client exclusions, revoked grants, non-actionable and duplicate acknowledgments, stale digest rejection, restricted legal findings and append-only closeout recovery.

## Partial controls

- [ ] **ARCH-02** Confirm deployed runtime compatibility with external providers.
- [ ] **ARCH-06** [Graph mail retry tests](../microsoft365/verification-and-troubleshooting.md#graph-mail-retry-decisions) distinguish authorization failures from uncertain submissions. Live provider acceptance remains open. The runtime supports Graph mail or disabled delivery. Confirm whether the source's SMTP acceptance also requires a separate transport.
- [x] **CTRL-02** Completed across all seven display phases; see workflow section above.
- [ ] **M1-06** Verify live workspace provisioning, retry recovery and mail delivery.
- [ ] **M2-05** Verify tenant-backed workspace and template reuse.
- [x] **M2-06** [Materiality approvals and risk thresholds under D04](../evidence/C20/materiality-finance-controls-2026-12-20.md).
- [ ] **M2-07** [The financial-statement audit plan explains when it does not apply to a named non-audit service](../evidence/T156/handoff.md#revision-23-d03--m2-07--service-applicability-in-the-audit-plan-2026-12-20). [The engagement entry also separates the applicable tools from shared work](../evidence/T156/handoff.md#revision-23-d03--m2-07--audit-applicability-at-the-engagement-entry-2026-12-20). [Risk routing shows linked applicable procedures](../evidence/UI/plan-risk-links-2026-12-20.md). [Planning and submission now recheck risk routing](../evidence/T088/handoff.md#2026-12-20--m2-07-risk-routing-at-planning-approval-and-submission). [Fieldwork start pins versioned planning evidence](../evidence/T088/handoff.md#2026-12-20--m2-07-fieldwork-start-snapshot). [The approval includes current accepted letter references](../evidence/T088/handoff.md#2026-12-20--m2-07-accepted-terms-at-planning-approval). [Fieldwork progress rejects a changed period or service profile](../evidence/T088/handoff.md#2026-12-20--m2-07-fieldwork-progress-and-scope-changes). [Procedure amendments are distinguished from routine execution](../evidence/T088/handoff.md#2026-12-20--m2-07-procedure-amendments-after-approval). [Partner impact review blocks submission and renews the plan through the lifecycle API](../evidence/T088/handoff.md#2026-12-20--m2-07-partner-impact-review). [Staff plan renewal passed in Chromium](../evidence/T088/handoff.md#2026-12-20--m2-07-staff-plan-renewal). [Renewal and receipt replay require a current Partner assignment](../evidence/T088/handoff.md#2026-12-20--m2-07-renewal-authority). [Activation and linked commercial evidence are checked at renewal](../evidence/T088/handoff.md#2026-12-20--m2-07-commercial-links-at-approval). [Qualitative risk revisions trigger impact review](../evidence/T088/handoff.md#2026-12-20--m2-07-qualitative-risk-changes). [Initial Partner sign-off checks assigned staff, milestones and commercial evidence](../evidence/T088/handoff.md#2026-12-20--m2-07-initial-staff-sign-off). [Internal sign-off, renewal and submission recheck team and milestone eligibility](../evidence/T088/handoff.md#2026-12-20--m2-07-shared-team-and-schedule-checks). [Activated period-based approval passed in PostgreSQL](../evidence/T088/handoff.md#2026-12-20--m2-07-reporting-period-approval). [Activated approval passed in Chromium and persisted the reviewed period and mapping](../evidence/T088/handoff.md#2026-12-20--m2-07-activated-approval-in-chromium). [Planned responses stay with their risks as procedure links change](../evidence/T087/handoff.md#2026-12-20--m2-07-planned-responses). [Significant risks require a response and current applicable retained procedure at approval](../evidence/T087/handoff.md#2026-12-20--m2-07-significant-risk-coverage). [Current native workprogram links also count toward coverage and trigger impact review](../evidence/T087/handoff.md#2026-12-20--m2-07-native-workprogram-links). [Approval names the independent Partner responsible for each significant financial-statement risk](../evidence/T087/handoff.md#2026-12-20--m2-07-named-reviewers). [Partner review compares the current service profile and dates with the approved scope](../evidence/T088/handoff.md#2026-12-20--m2-07-service-profile-comparison). [Approval binds the verified signed PDF and shows any receipted proposal revision](../evidence/T088/handoff.md#2026-12-20--m2-07-signed-mandate-evidence). [Approval and renewal identify the selected accounting basis](../evidence/T088/handoff.md#2026-12-20--m2-07-reporting-period-basis). [Commercially authorized Partners can compare proposal and engagement profiles and review accepted scope and deliverables](../evidence/T088/handoff.md#2026-12-20--m2-07-accepted-proposal-review). Verify remaining mandate, framework and edition. Confirm non-audit profiles and professional scope under D03.
- [ ] **M3-06** Confirm D05 and external confirmation delivery.
- [ ] **M3-08** [Direct rate selection](../evidence/C15/handoff.md) is verified. Staff can prepare and independently review initial external translations in the scope workspace. Initial foreign runs distinguish documented transaction-date and average rates for income and expenses. Fully owned domestic successors retain the approved prior run without duplicating eliminations. [Component corrections preserve that exact opening through new review and isolated restore](../evidence/C15/handoff.md#2026-12-20--m3-08-domestic-opening-corrections). Independent reviewers can approve fully owned domestic internal components against the current package decision. Domestic execution replays signed allocations and withholds stale reports. Retained domestic deliverables bind the package and partner decision. Issuance, archive, isolated restore and access revocation are covered locally. A second fully owned domestic group combines an approved internal package with a reconciled external pack on the same basis. Mixed matches check both signed account balances and preserve the unmatched residual. Foreign successors can bind a prior run when each translated component has an approved zero closing reserve. [Corrections to approved translated scopes retain the opening and rate settings](../evidence/C15/handoff.md#2026-12-20--m3-08-translated-scope-corrections). Nonzero opening reserve treatment and combined foreign partial ownership remain open. [AC-37](../evidence/C15/ac37-comparison.md) covers source reuse and elimination limits.
- [ ] **M4-05** Verify provider signing and seal policy under D06.
- [ ] **M4-08** Verify secondary archive read-back and retention separately from local freeze.
- [x] **M5-02** [Contract realization](../evidence/T143/handoff.md), [utilization, contribution and unavailable cost under D07](../evidence/C20/materiality-finance-controls-2026-12-20.md).
- [x] **M5-04** [Posting, deferred advances and period locks under D07](../evidence/C20/materiality-finance-controls-2026-12-20.md).
- [x] **M5-05** [Comparative reports and historical receivables reconciliation under D07](../evidence/C20/materiality-finance-controls-2026-12-20.md).
- [ ] **SEC-01** Verify external onboarding and identity boundaries.
- [ ] **SEC-02** [Initial setup](../evidence/UI/initial-setup-2026-12-20.md) handles setup-only sessions and uncertain writes locally. [Setup reruns validate saved control sites](../microsoft365/verification-and-troubleshooting.md#control-site-reuse-on-setup-reruns) in simulated tests. Verify tenant consent, selected sites, denied control sites and D08.
- [ ] **OPS-01** Rehearse staged release and recovery.
- [ ] **OPS-02** Confirm import sizes and repeat the [25 staff and 20 portal session sample](../evidence/C26/ac48-mixed-sessions.md) under sustained staging load. [The interactive CSV profiles refused 100,000 TB and 250,000 GL rows](../evidence/C26/ac48-intake-envelope.md).
- [ ] **OPS-03** Measure recovery objectives and point-in-time restore in staging.
- [ ] **OPS-04** [Backup monitor](../runbooks/backup-monitor.md) detected local WAL failure, an overdue pending segment before a failure, and recovery. [Queue failure events](../runbooks/queue-monitor.md) identify the operational role and report the observed attempt. [Signing failures](../evidence/C26/ac48-signing-failure.md) report the stage and request correlation ID. Local fault tests verified rollback and a single approval on successful retry. Verify delivery of production backup and failure alerts.

## Verified consolidation scenarios

- [x] **AC-37** [Compared source and target exposure, excess rejection, elimination reservations and browser screens](../evidence/C15/ac37-comparison.md).
- [x] **AC-38** [Component hashes and versions, group-only journals, CTA and NCI statement checks](../evidence/C15/handoff.md) passed across the mixed-currency, intercompany and advanced PostgreSQL fixtures.

## Acceptance scenarios still open

- [ ] **AC-06** Live Microsoft 365 SharePoint workspace creation and external SMTP delivery remain externally gated.
- [ ] **AC-34** Local copy plans require a complete, independently reviewed manifest and reject truncation at the 1,000-file boundary. The [reviewer screen](../evidence/UI/archive-copy-2026-12-20.md) distinguishes a historical copy from the current archive and rejects mismatched readbacks. Live SharePoint secondary archive copy verification remains externally gated.
- [ ] **AC-46** Verify live Microsoft 365 tenant acceptance and the D08 scope decision.
- [ ] **AC-48** [Large PDF, DOCX and XLSX read-back](../evidence/C26/ac48-statement-size.md) passed locally. [Statement exports, candidate promotion and composition sealing](../evidence/C26/ac48-statement-preparation.md) support progress checks and cancellation before confirmation. [Queued publication and downloads](../evidence/C26/ac48-queued-statement.md) passed locally with 305 mapped lines. [500 mapped lines now pass editing, replay, publication and download checks](../evidence/C26/ac48-queued-statement.md#2026-12-20--500-mapped-lines) within the existing receipt limit. Verify the agreed workload in staging. Production-scale 25/20 concurrent load testing and live backup alerting require staging infrastructure.
- [ ] **AC-49** [Local physical backup and WAL replay](../evidence/C26/ac49-physical-recovery.md) recovered the frozen release, invoices and journal lines. [Restricted API read-back](../evidence/C26/ac49-physical-recovery.md#signed-in-api-read-back-from-the-recovered-point) matched the original archive export byte for byte. [Logical restore of the local import queue](../evidence/C26/ac49-local-queue-recovery.md) preserved completed work and resumed only its pending job. Full staging RPO/RTO backup and PITR rehearsal requires staging infrastructure.
- [ ] **AC-53** Live external provider and professional owner sign-off remain outside local CI.

## Lifecycle checks

- [ ] **A · Firm and access** Live Microsoft Entra ID / Graph directory & managed-group provider acceptance
- [ ] **F · Activation and portal** Live Microsoft 365 SharePoint workspace creation and external SMTP delivery
- [ ] **H · Fieldwork** Live SharePoint provider-backed PBC uploads
- [ ] **J · Sign and release** [Local manifest review and checkpoint readback](../evidence/UI/release-checkpoint-2026-12-20.md). Live PAdES/HSM legal signing (D06) and live external SMTP/client delivery
- [ ] **K · Freeze and archive** Live Purview retention labels and live SharePoint secondary archive upload/read-back
- [x] **T · Consolidate and eliminate** [Translated execution and independent review](../evidence/C15/handoff.md) reconcile the approved snapshots, exceptions and group-only adjustments under D10. M3-08 tracks additional methods.
- [ ] **U · Group approval and delivery** Verify live external delivery under the adopted D10 boundary.
- [ ] **V · Group retention** Live external custody, Purview retention, and multi-period group archive policy
- [ ] **W · Offboarding** Complete the outstanding checks in the client offboarding section.
- [ ] **X · Client archive and restore** [Isolated client snapshot recovery](../evidence/C04/client-archive-restore-2026-12-18.md#20-december-2026--preserve-each-restored-client-archive) retains separate archive revisions. External access revocation and live tenant exit remain open.

## State derivation and exit evidence

All eleven canonical audit states are verified end-to-end by `canonicalStateDerivation` (`packages/server/src/modules/governance/state-derivation.ts`) and `tests/canonical-state-derivation.integration.ts` on PostgreSQL 18.6, including manual stored-column drift detection, post-approval materiality and missing-terms invalidation, separate non-inferred secondary SharePoint status, atomic archive freezing on both scheduled and manual `LOCK_ARCHIVE`, and linked post-archive amendments. Live external provider steps (Entra/Graph/SharePoint/SMTP/PAdES/Purview) remain externally gated under their own controls and scenarios above.

- [x] **LEAD_INGESTION** Validated minimum entity/contact details and scoped proposed service (`OPEN_PROPOSAL` exit gate and drift detection verified).
- [x] **PROPOSAL_GENERATION** Approved exact proposal revision and evidenced dispatch (`DISPATCH_PROPOSAL` exit gate and drift detection verified; live SMTP externally gated).
- [x] **DUAL_KEY_PENDING** Current commercial acceptance and current unconditional assigned-Partner risk clearance; no blocking hold (`ISSUE_ENGAGEMENT_LETTER` exit gate and drift detection verified).
- [x] **ADVANCE_BILLING** Authorized Engagement Letter/terms evidence, linked fee agreement, full 50% advance paid and allocated, activation command and required onboarding controls (`ACTIVATE_PORTAL` exit gate and drift detection verified; live M365 provisioning externally gated).
- [x] **PORTAL_ACTIVE_PLANNING** Required provisioning evidenced; staffing, accepted TB/mapping, materiality and risk routing current; assigned Partner planning approval (`START_FIELDWORK` exit gate, 9 planning procedures, materiality invalidation, missing engagement-letter terms invalidation and drift detection verified).
- [x] **FIELDWORK_EXECUTION** All applicable procedures assigned to fieldwork are submitted against current versions; exclusions/tailoring authorized (`SUBMIT_FOR_REVIEW` exit gate with exact 122-procedure counts and drift detection verified).
- [x] **MANAGERIAL_REVIEW** Independent review complete; all blocking notes resolved with reviewer acceptance; current SRM; required confirmations cleared under current policy (`APPROVE_MANAGER_REVIEW` exit gate and drift detection verified).
- [x] **PARTNER_APPROVAL** Partner review/clearance and opinion; required quality review; management-approved statements and verified signed representations; final report signed against the approved snapshot (`AUTHORIZE_FINAL_REPORT` exit gate and drift detection verified; live PAdES/HSM externally gated under D06).
- [x] **DELIVERABLE_RELEASE** Five required items pinned, final fee note valid under the agreed sequence, authorized immutable bundle release and evidenced delivery disposition; portal upload fence committed (`RELEASE_FINAL_PACKAGE` exit gate and drift detection verified; live SMTP externally gated).
- [x] **COMPLIANCE_COUNTDOWN** Authorized early freeze or due freeze completes successfully. Secondary SharePoint observation is a separate condition (`inferredFromTimer === false`), never inferred from the timer (`LOCK_ARCHIVE` exit gate and overdue timer separation verified; live SharePoint secondary copy externally gated).
- [x] **ARCHIVED_READ_ONLY** Terminal for the frozen engagement version; authorized read/export remains; manual and scheduled `LOCK_ARCHIVE` atomically freeze reviewed `RecordsArchive` containers; corrections use explicit linked amendments without overwriting the original (`tests/canonical-state-derivation.integration.ts`, `apps/api/tests/audit-deliverables-early-lock-amendments-ui.integration.ts`).

## Decisions and outstanding professional acceptance

The owner requested a separate restricted administrator review of active grants. Commercial users must not gain user administration access. The [owner adoption record](handoff/2026-12-20-owner-decisions-adopted.md) retains the interim controls for D01–D10. The unchecked items below track qualified professional sign-off and external acceptance separately. D08 still requires tenant and staging evidence. See [decision boundaries](traceability/rev23.json).

- [ ] **D01** Package and balance-invoice sequence (Engagement Partner + finance owner + technical owner)
- [ ] **D02** Assembly clock retention and amendments (Qualified audit/records owner)
- [ ] **D03** Service and reporting profiles (Qualified audit/accounting owner)
- [ ] **D04** Materiality vocabulary and equality (Engagement methodology owner)
- [ ] **D05** Critical confirmation policy (Qualified audit owner)
- [ ] **D06** Production signing assurance (Firm signing authority + qualified legal/professional owner + security owner)
- [ ] **D07** Firm finance and metric policy (Finance owner)
- [ ] **D08** External access and operating targets (Firm owner + tenant administrator + operations/security owner)
- [ ] **D09** Quality-review applicability (Firm quality-management owner)
- [ ] **D10** Supported consolidation cases (Qualified group-reporting owner)

## Checks for the workflow change

On the local Bun 1.5.0 workspace, lint, verify:affected (566 tests), both Angular production builds and 32 focused engagement-workflow Angular tests passed. The PostgreSQL 18.6 fee-payments integration fixture passed with role denial, hold enforcement, post-release denial and the four active stages. The same fixture with RUN_NATIVE_ENGAGEMENT_WORKFLOW_BROWSER=1 passed the Chromium planning journey against the real local API. Later stages used isolated database fixtures, not a complete production-like lifecycle traversal.


The forward transition checks passed in the PostgreSQL fee-payments fixture with `RUN_NATIVE_ENGAGEMENT_WORKFLOW_BROWSER=1`. The test compared each of four active stages with `lifecycleGates` for the same actor. Chromium checked the planning transition and the displayed result against the local API. The 32 focused Angular tests cover refresh, unavailable evidence and mismatched commands. No command was executed by the dashboard.
