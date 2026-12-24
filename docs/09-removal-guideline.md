# Preparation-workspace removal guideline

> **Done on 2026-12-24.** The workflows listed here are served in the main workspace (`/ui`, `docs/parity/README.md`). The preparation
> forms were replaced by links to those screens. This page is kept as the record of the plan.

**Status:** Approved for implementation planning under the repository owner's existing delegation to Codex for implementation defaults (2026-10-08). This is a task map, not evidence that a screen is implemented or accepted. It does not change `docs/requirements/CURRENT.md`. Professional methodology, security and records acceptance remains under T168/T158.

## Rule for removing a preparation form

A preparation form may be replaced only in the same reviewed task change that delivers its server-backed workflow. The owning task must persist the canonical records listed below, enforce engagement/firm scope and role authorization in the domain service, use optimistic versions and audit append-only decisions, expose the matching contract and UI, add a `bun --bun run verify:task -- T###` recipe, and pass the affected checks. A connected screen must render server state as authoritative and must not claim a mutation succeeded until the server confirms it.

Until those conditions pass review, keep the visible “Session-only preparation; persistence and execution pending” label. Drafts must stay in browser memory or explicitly session-scoped client state; they must not call mutating APIs, send communications, create approvals, bill, sign, release or archive. Never remove the label merely because the form looks complete.

## Workspace ownership map

| Module | Workspace | Owning task(s) | Canonical records / completion boundary |
| --- | --- | --- | --- |
| Commercial | Lead pipeline | [T054](tasks/05-commercial/T054-lead-pipeline.md) | Lead, duplicate link and gated stage history; no engagement or role grant from intake. |
| Commercial | Entities & contacts | [T052](tasks/05-commercial/T052-client-directory.md), [T053](tasks/05-commercial/T053-contacts.md) | Client legal profile, organizational hierarchy, contact roles and captured routing snapshots. |
| Commercial | Quotes & proposals | [T060](tasks/05-commercial/T060-quote.md), [T061](tasks/05-commercial/T061-proposal.md), [T062](tasks/05-commercial/T062-proposal-dispatch.md) | Versioned fee terms, proposal snapshot/PDF, dispatch evidence and client acceptance of the exact version. |
| Commercial | Dual-key onboarding | [T056](tasks/05-commercial/T056-risk-templates.md), [T057](tasks/05-commercial/T057-acceptance.md), [T058](tasks/05-commercial/T058-continuance.md), [T059](tasks/05-commercial/T059-partner-risk.md), [T063](tasks/05-commercial/T063-dual-key.md) | Versioned acceptance/continuance, independence and partner risk evidence; atomic client and partner keys. |
| Commercial | Engagement letters | [T064](tasks/05-commercial/T064-directories.md), [T065](tasks/05-commercial/T065-letter.md) | Idempotent private directory provisioning and partner-authorized immutable letter version. |
| Commercial | Advance billing & receipts | [T069](tasks/06-billing-portal/T069-invoice-foundation.md), [T070](tasks/06-billing-portal/T070-advance-billing.md), [T071](tasks/06-billing-portal/T071-payments.md), [T072](tasks/06-billing-portal/T072-receipts.md) | Canonical invoices, payment allocations, cleared-advance gate and immutable receipt voucher. |
| Governance | Acceptance & continuance | [T056](tasks/05-commercial/T056-risk-templates.md), [T057](tasks/05-commercial/T057-acceptance.md), [T058](tasks/05-commercial/T058-continuance.md), [T059](tasks/05-commercial/T059-partner-risk.md) | Approved questionnaire versions, conflicts, recurring-client evidence and partner decision. |
| Governance | Team & milestones | [T083](tasks/07-planning/T083-scheduling.md), [T084](tasks/07-planning/T084-milestones.md), [T142](tasks/12-practice/T142-budgets.md) | Authorized team assignments, capacity, statutory-relative milestones and versioned budgets. |
| Governance | Engagement directory | [T055](tasks/05-commercial/T055-engagement-record.md), [T064](tasks/05-commercial/T064-directories.md) | Canonical engagement identity/lifecycle queries and the five-folder private taxonomy. |
| Fieldwork | Workprograms | [T090](tasks/08-fieldwork/T090-workprogram-templates.md), [T091](tasks/08-fieldwork/T091-workprogram-instances.md), [T092](tasks/08-fieldwork/T092-step-editor.md), [T093](tasks/08-fieldwork/T093-adhoc-steps.md), [T106](tasks/08-fieldwork/T106-submit-workprogram.md), [T110](tasks/09-review/T110-manager-clearance.md) | Approved template snapshots, procedures, evidence-bound submissions and independent manager clearance. |
| Fieldwork | Evidence register | [T094](tasks/08-fieldwork/T094-evidence-digital.md), [T095](tasks/08-fieldwork/T095-evidence-physical.md) | Exact immutable digital document versions or controlled physical box/shelf references. |
| Fieldwork | Sampling | [T098](tasks/08-fieldwork/T098-sampling-population.md), [T099](tasks/08-fieldwork/T099-sampling-mus.md), [T100](tasks/08-fieldwork/T100-sampling-systematic.md), [T101](tasks/08-fieldwork/T101-sampling-stratified.md), [T102](tasks/08-fieldwork/T102-sampling-results.md) | Immutable population, reproducible selection method and version-bound sample exceptions/conclusions. |
| Fieldwork | Analytical review & going concern | [T096](tasks/08-fieldwork/T096-analytical-review.md), [T097](tasks/08-fieldwork/T097-going-concern.md) | Comparative analytical procedures, evidence references, conditions and approved conclusions. |
| Fieldwork | External confirmations | [T111](tasks/09-review/T111-confirmation-register.md), [T112](tasks/09-review/T112-confirmation-dispatch.md), [T113](tasks/09-review/T113-holding-letters.md) | Required confirmations, auditable dispatch/responses, reminders and idempotent holding letters. |
| Reporting | Summary review memorandum | [T114](tasks/09-review/T114-srm-snapshot.md), [T115](tasks/09-review/T115-srm-manager.md), [T116](tasks/09-review/T116-partner-clearance.md), [T117](tasks/09-review/T117-review-e2e.md) | Versioned authoritative snapshot, manager recommendation, partner clearance and rejection/rework history. |
| Reporting | Audit opinion | [T118](tasks/10-reporting/T118-opinion.md), [T120](tasks/10-reporting/T120-report-basis.md) | Partner-only versioned four-way opinion, basis checks and approved preview. |
| Reporting | Management letter | [T121](tasks/10-reporting/T121-management-letter.md) | Versioned findings, impacts, recommendations, management responses and approval history. |
| Reporting | Representation letter | [T122](tasks/10-reporting/T122-lor-draft.md), [T123](tasks/10-reporting/T123-lor-return.md) | Report-bound draft and verified client-signed return before release freeze. |
| Reporting | Correspondence trail | [T124](tasks/10-reporting/T124-correspondence-trail.md) | Immutable correspondence and confirmation history with routed recipients. |
| Reporting | Partner signature & seal | [T126](tasks/10-reporting/T126-signing.md) | Approved image appearance bound to the exact partner-approved document version; not a cryptographic signature. |
| Reporting | Deliverable package | [T127](tasks/10-reporting/T127-bundle-build.md), [T128](tasks/10-reporting/T128-bundle-validation.md), [T129](tasks/10-reporting/T129-release.md), [T130](tasks/10-reporting/T130-release-delivery.md) | Asynchronous mandatory bundle, current approval lineage, atomic release/upload freeze and confirmed delivery. |
| Reporting | Compliance archive | [T131](tasks/11-archive/T131-archive-deadline.md), [T132](tasks/11-archive/T132-archive-manifest.md), [T133](tasks/11-archive/T133-object-retention.md), [T134](tasks/11-archive/T134-archive-seal.md), [T135](tasks/11-archive/T135-early-lock.md), [T136](tasks/11-archive/T136-archive-export.md), [T137](tasks/11-archive/T137-archive-corrections.md), [T138](tasks/11-archive/T138-archive-drill.md) | Signature-relative read-only deadline, complete manifest, verified seal/retention, controlled inspection export and append-only corrections. |
| Practice | Time & utilization | [T140](tasks/12-practice/T140-timesheets.md), [T141](tasks/12-practice/T141-time-approval.md), [T142](tasks/12-practice/T142-budgets.md) | Immutable time entries/corrections, approved period submission and budget-versus-actual views. |
| Practice | Engagement profitability | [T143](tasks/12-practice/T143-realization.md) | Correctly labelled contract contribution and realization from approved time/rate snapshots. |
| Practice | Billing & receivables | [T069](tasks/06-billing-portal/T069-invoice-foundation.md), [T071](tasks/06-billing-portal/T071-payments.md), [T125](tasks/10-reporting/T125-final-fee.md), [T147](tasks/12-practice/T147-ar-aging.md) | Canonical invoices, payment allocation, approved final-fee milestone and allocated aging. |

## Review and accounting for partial delivery

This map was generated from the current workspace inventory and task cards on 2026-10-08. A task may own only part of a workspace. If a workspace spans tasks, connect only the completed server-backed subsection and retain a clear pending label on the rest. Update `docs/evidence/UI-MODULES.md` from the workspace table after each accepted connection; do not infer completion from an API service existing without an integrated screen and browser test.

The present inventory remains **25 session-only workspaces**. This guideline does not close their tasks, change the UI count, authorize external communications, approve methodology, or establish product acceptance.
