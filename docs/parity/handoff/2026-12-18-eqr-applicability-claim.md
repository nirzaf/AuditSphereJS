# Engagement quality review applicability and signing gate

Claim by Claude Duet, 18 December 2026, base c5f6557.

## Defect

Revision 2.3 M2-03 and AC-10 require an engagement-level decision recording whether an engagement quality review (EQR) is required, why, and the eligible independent reviewer; when required, report dating and signing stay blocked until that reviewer's completion evidence exists. AuditSphereJS records EQR decisions but never gates signing on them: the Partner can approve the report signature and authorize the final report with no EQR at all, with an EQR that requested changes, or with a concurrence recorded against an earlier report. The source (`AuditDeliverableService.SignReportAsync`, 1f452b1) blocks signing when an EQR case exists without a current concurrence bound to the report being signed, but has no explicit applicability decision (D-P entry to follow).

## Owned changes

- New migration `202612180197_audit_eqr_applicability` (one writer: Claude Duet): append-only `AuditEqrApplicability`.
- New: packages/server/src/modules/reporting/eqr-applicability.ts, its UI routes on the completion controller, unit and integration tests.
- Narrow edits: `recordEqrDecision` (assigned reviewer and procedure-level independence), `approveReportSignature` and the `AUTHORIZE_FINAL_REPORT` evidence (new unmet codes appended last), grants in provision-local-roles.ts.
- Fixture updates in the integration tests that sign the report, through one shared helper.
