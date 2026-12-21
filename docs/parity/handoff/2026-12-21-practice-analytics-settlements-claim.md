# 2026-12-21 · Practice Analytics selected-invoice settlements

- **Contributor:** Codex backend/verification lane. **Base:** `cfc64f32bf305b2bf53bfb017a32806fe190e350`.
- **Owned files:** `packages/server/src/modules/practice/practice-analytics.ts`, `apps/api/tests/practice-analytics-ui.integration.ts` and [the T143 evidence note](../../evidence/T143/analytics-selected-settlements-2026-12-21.md). No trial-balance intake, Workprogram, consolidation, portal, UI or contributor fixtures touched.
- **Scope:** M5-02 / T143 finance read. Aggregate the existing allocation, independently approved reversal and credit facts only for the invoice IDs on the selected engagement page. Preserve billing definitions, existing money precision/rounding, allocation shares, role, selected time inputs and posted history.
- **Checks:** exact T143, migrated SQL/affected/lint/workflow gates. Confirm shared invoice outcomes and durable movement history through signed-in PostgreSQL fixtures. No percent, staging, professional or deployment credit.

The two engagement pages reconciled to the same full-report values. Approved reversals reduced their shares once each; the pending request and the unrelated receipt did not affect the other engagement.
