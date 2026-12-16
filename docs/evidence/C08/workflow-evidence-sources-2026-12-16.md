# C08: Select existing evidence sources

The engagement workflow evidence picker now calls a bounded, read-only NestJS endpoint at `GET /api/ui/engagements/{engagementId}/workflow-evidence-sources`. Compared with `WorkflowEvidenceSourceQuery` and `WorkflowEvidenceSourceApiTests` at .NET `0f5b1fbe7d8bb40e0639ce0dd763d04e47db26a9`. Target baseline: `ab564487497360a8463537c3a545147ea85f2a2e`.

The feature flag and scoped staff read checks apply. Both supported kinds search only the exact firm, client and engagement. Results are ordered by stable ID, limited to the supported page sizes, and contain only label, state and revision. The selected record is resolved independently of the search but with identical scope. Authority is rechecked after the read snapshot. State is informational and a missing procedure definition falls back to the retained code. No approval, PBC acceptance, workpaper review, evidence binding, or other write is added.

The route matrix also now recognizes existing controller-root decorators such as `@Get()` and `@Post()`, including explicit empty paths. Ten previously built HTTP operations were undercounted (Microsoft 365 administration, workflow tasks, communication register, library, reminder rules, resources, and workflow templates); one endpoint is new in this change. That is an inventory correction, not eleven newly delivered operations. No source denominator change, full workflow parity, or live rollout is claimed.

The existing workflow-tasks HTTP suite passed against disposable PostgreSQL 18.6 in 7.2 seconds (only Testcontainers startup was substituted locally). It checks the feature flag, valid read grant and revocation, engagement isolation, literal wildcard search, paging, selected IDs and both retained source kinds. Four focused Angular picker tests passed. The exact source OpenAPI blob was checked against its Git tree and had the same 862 HTTP operation identities: 472 are mapped at this target revision, 390 remain unmapped.

The affected checks passed 402 Bun tests (including the controller-root regression) and both Angular production builds.
