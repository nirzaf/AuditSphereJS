# Workprogram gates derived from procedure evidence

Claim by Claude Duet, 18 December 2026, base 92d2a2e.

## Defect

The completion workprogram submission accepts `totalApplicableCount` and `submittedProcedureCount` from the request body and never reads the adopted 165-procedure workprogram. A caller can claim 5 of 5 submitted with no adoption, and manager review, report authorization and final release never check procedure review. Revision 2.3 (Completion rule, CTRL-01, states 3 to 6) requires these gates to come from current procedure evidence: planning and fieldwork submitted before review, reviewed before manager approval, pre-signing procedures reviewed before signing, and all 165 accounted for before release. Procedure work can also still change after release and archive.

## Owned changes

- New: packages/server/src/modules/fieldwork/workprogram-readiness.ts and its unit test.
- Narrow edits: submitAuditWorkprogram, approveAuditWorkprogram and the submission and manager evidence readers in reporting/audit-completion.ts; the AUTHORIZE_FINAL_REPORT and RELEASE_FINAL_PACKAGE evidence in governance/lifecycle.ts (new unmet codes appended last); the engagement lock in fieldwork/workprogram-service.ts.
- Fixture updates in the integration tests that reach these gates, through one new shared helper.

No migration, schema or contract shape change. Request bodies keep their fields; the counts become an optimistic check against server-derived counts.
