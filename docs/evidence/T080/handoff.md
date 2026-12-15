# Task handoff

## Identity

Task ID: T080 — Approved mapping memory and corrections
Requirement IDs: per the task card (docs/tasks/)
Implementing commit/branch: main, the commit that adds this handoff
Status: IN_REVIEW (ledger). This handoff records the recipe added for the DoD recipe rule; it is not an acceptance review.

## Intended and delivered outcome

Adds the recorded verification recipe in `scripts/verify-task.mjs` for T080, so `pnpm verify:task -- T080` runs the checks this task depends on. Mapping versions, client-scoped memory and publication binding are exercised. The corrections workflow (ledger note: remaining) is not covered by this recipe.

## Files and contracts

- `scripts/verify-task.mjs`: the T080 recipe.
- No migration, contract or dependency change for this entry.

## Decisions

Recipe rule: docs/07-definition-of-done-additions.md item 1 (proposed). Adoption is owner-pending; the recipe was added because the current AGENTS.md requires one per task.

## Executed verification

| Command | Actual result |
| :--- | :--- |
| `pnpm verify:task -- T080` (build:server, contracts:check, taxonomy (tests/taxonomy.integration.ts), tb-batch-mapping (tests/tb-batch-mapping.integration.ts)) | exit 0 on 2026-10-08 |

## Acceptance criteria

Not re-reviewed here. The recipe proves the listed tests run and pass; it does not prove the card's acceptance criteria against a reviewer's reading.

## Recovery and authorization

No data or migration change. No merge or deployment is authorized by this handoff.

## Review and next task

Reviewer: pending independent review
Review result: pending
Open blockers: independent review of the card acceptance criteria.
Next eligible task by dependency order: not assigned.
Stop after this task; do not implement the next one without assignment.

## 2026-12-15 · Period mapping memory

See [C10](../C10/handoff.md) for current client scope, provenance and the distinct period dataset workflow. `bun --bun run verify:task -- T080` passed the server build, contracts, approved taxonomy immutability and PostgreSQL batch mapping tests. The recipe exercises the older import workflow. Its results do not establish acceptance of historical conversion, manual overrides or the new HTTP workflow.
