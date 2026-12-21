# 2026-12-21 · Bound the engagement deadline-reminder query

- **Contributor:** Codex backend/verification lane. **Base:** `361911d126534a6a2279067a8030bd46d7dc721f`.
- **Owned files:** `packages/server/src/modules/practice/statutory-milestones.ts`, `apps/api/tests/statutory-milestones-ui.integration.ts` and [the C08 evidence note](../../evidence/C08/engagement-reminder-bound-2026-12-21.md). No contributor task-plan, workprogram, archive, consolidation, or Angular/UI fixtures changed.
- **Scope:** AC-11 and R030 signed-in read. Use the pinned source’s exact-scope scheduled task join, order and database limit. Show the 50-item overdue boundary without changing workflow, due dates, plan entries, auth, committed freeze rules or parked PBC behavior.
- **Checks:** real PostgreSQL signed-in AC-11 and existing committed freeze regression, affected build/type/unit gates, lint/contracts and workflow checks. No staging load, provider, or release progress credit.

The synthetic local signed-in reminder returned the oldest eligible task and the first 49 of 53 ties, with truncation correctly set. The existing PostgreSQL workflow and committed-lock regressions passed unchanged.
