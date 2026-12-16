# Independent materiality approval: mapped periods only

Reference: AuditSphere `bf9f44137377c850af4f750dc42fd75f71a67755`,
`UiEndpoints.AuditPlan.cs` and `AuditPlanningService.ApproveMaterialityAssessmentAsync`.
The OpenAPI operation and implementation did not change through `68b7367`.
Target baseline `9d42f908676b37725613c4d792ab8738fdb1e987`.

The authenticated, CSRF-checked `POST /api/ui/materiality/{assessmentId}/approve`
accepts only an empty command. The path selects the exact current native period
assessment, never a later reassessment. The planning transaction locks the
session and engagement, checks the precise firm/client, active scoped
`ENGAGEMENT_READ` and `MATERIALITY_APPROVE` authority, independence from the
calculator and rounding manager, work holds, current mapping and policy, and
a draft state. The existing approval service writes the approval, audit event
and command receipt atomically. The result is checked again before commit.
A repeat is refused: this path is not a caller-keyed retry API. The response
retains six decimal places in numeric JSON without a binary floating-point
conversion. The reviewed Angular planning command and receipt remain separate.

Proof: `period-intake-ui.integration.ts` runs the normal calculation, rounding,
independent approval, risk and planning paths before a separate reviewed
calculation for this adapter. It exercises omission of CSRF, foreign firm,
unknown scope, calculator and rounding-manager denials with decision grants,
a superseded assessment, body substitution, concurrent attempts, exact
response bytes, a single immutable approval and audit event, and repeat refusal.
The full disposable PostgreSQL 18.6/Nest run also exercises real package exports.
The local harness substitutes only container startup; PDF generation uses a
locally installed Chromium. Server build, lint, parity inventory, strict tests
and tools typechecks, and the Bun unit suite passed.

No legacy calculation or rounding DTO is synthesized. Unmapped historic
publication drafts remain excluded. There is no deployment or proof of
end-to-end equivalence for the rest of planning. Rollback: revert the adapter
and route, retaining the existing approval and command ledger records.
