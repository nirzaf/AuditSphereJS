# Workprogram gates derived from procedure evidence

Claim by Claude Duet, 18 December 2026, base 92d2a2e.

## Defect

The completion workprogram submission accepts `totalApplicableCount` and `submittedProcedureCount` from the request body and never reads the adopted 165-procedure workprogram. A caller can claim 5 of 5 submitted with no adoption, and manager review, report authorization and final release never check procedure review. Revision 2.3 (Completion rule, CTRL-01, states 3 to 6) requires these gates to come from current procedure evidence: planning and fieldwork submitted before review, reviewed before manager approval, pre-signing procedures reviewed before signing, and all 165 accounted for before release. Procedure work can also still change after release and archive.

## Owned changes

- New: packages/server/src/modules/fieldwork/workprogram-readiness.ts and its unit test.
- Narrow edits: submitAuditWorkprogram, approveAuditWorkprogram and the submission and manager evidence readers in reporting/audit-completion.ts; the AUTHORIZE_FINAL_REPORT and RELEASE_FINAL_PACKAGE evidence in governance/lifecycle.ts (new unmet codes appended last); the engagement lock in fieldwork/workprogram-service.ts.
- Fixture updates in the integration tests that reach these gates, through one new shared helper.

No migration, schema or contract shape change. Request bodies keep their fields; the counts become an optimistic check against server-derived counts.

## Landed

- Submission refuses `WORKPROGRAM_NOT_ADOPTED`, a different catalogue or version (`WORKPROGRAM_SUBMISSION_STALE`), any applicable planning or fieldwork procedure without a submitted latest event (`WORKPROGRAM_SUBMISSIONS_MISSING`, naming up to five codes), and counts that differ from the derived ones (`WORKPROGRAM_SUBMISSION_STALE`). The submission digest now binds the adoption and a digest of every procedure's latest revision, applicability and status.
- Manager approval refuses `WORKPROGRAM_REVIEW_INCOMPLETE` until every applicable planning and fieldwork procedure is independently reviewed; the manager evidence reader re-checks this live, so a later return or tailoring change reopens the gate.
- `AUTHORIZE_FINAL_REPORT` adds `WORKPROGRAM_PRE_SIGNING_REVIEW_INCOMPLETE`; `RELEASE_FINAL_PACKAGE` adds `WORKPROGRAM_NOT_ACCOUNTED`. Both are appended after existing codes.
- Procedure applicability, submission and review are refused in COMPLIANCE_COUNTDOWN and ARCHIVED_READ_ONLY.
- tests/integration/workprogram.ts drives procedures through the real adoption, submission and independent review services. The gates suite now covers an unadopted programme, an open procedure, stale counts, a wrong catalogue, unreviewed manager approval, signing and release blocked by procedures, and post-release mutation.
- Verified on PostgreSQL 18.6: audit-completion-gates-ui, audit-completion-releases-bundles-ui, audit-release-archive-ui, audit-deliverables-early-lock-amendments-ui, compliance-archive-deadline, lifecycle, contracts and audit-workprogram-catalogue-ui.

Still open: START_FIELDWORK does not yet require the nine planning procedures to be reviewed at planning approval.
- Follow-up: `START_FIELDWORK` adds `WORKPROGRAM_PLANNING_INCOMPLETE` until the nine procedures due at planning approval are independently reviewed in their latest revision (tests/lifecycle.integration.ts covers an unreviewed procedure, submitted-not-reviewed and self-review).
