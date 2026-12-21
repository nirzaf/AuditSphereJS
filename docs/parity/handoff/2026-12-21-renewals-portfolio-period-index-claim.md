# 2026-12-21 · Renewal portfolio period grouping

- **Contributor:** Codex backend/verification lane. **Base:** `0af66ec6b93e2c6f7e5f409e84fa0e1ba92c3515`.
- **Owned files:** `packages/server/src/modules/commercial/renewals-ui.ts`, `apps/api/tests/renewals-ui.integration.ts` and [the C04 evidence file](../../evidence/C04/renewal-portfolio-period-index-2026-12-21.md). No contributor portal, offboarding, archive, workprogram, consolidation or UI files.
- **Scope:** AC-07 annual renewal continuity. Keep the exact source's client and service-route partition and EXISTS → OVERLAP → date precedence while classifying the retained periods in one scoped pass. Verify the existing 25-item pagination, same-label tie ordering and full selection totals on a synthetic portfolio.
- **Checks:** signed-in PostgreSQL renewals and annual preparation, affected build/type/unit checks, lint/contracts and CI verifier. No authority, billing, state, legacy metrics or staging claim changes.

The 28-client fixture exercises 25/3 pagination, an exact same-name tie across pages, and the source precedence of an existing period over a short overlap. Live provider and operational approval remain separate.
