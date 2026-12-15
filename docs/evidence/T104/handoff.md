# Task handoff

## Identity

Task ID: T104 — Posting adjustment journals
Requirement IDs: per the task card (docs/tasks/)
Implementing commit/branch: main, the commit that adds this handoff
Status: IN_REVIEW (ledger). This handoff records the recipe added for the DoD recipe rule; it is not an acceptance review.

## Intended and delivered outcome

Adds the recorded verification recipe in `scripts/verify-task.mjs` for T104, so `pnpm verify:task -- T104` runs the checks this task depends on. Posting needs ADJUSTMENT_POST, refuses the preparer and requires a balanced journal; covered by the adjustments integration test.

## Files and contracts

- `scripts/verify-task.mjs`: the T104 recipe.
- No migration, contract or dependency change for this entry.

## Decisions

Recipe rule: docs/07-definition-of-done-additions.md item 1 (proposed). Adoption is owner-pending; the recipe was added because the current AGENTS.md requires one per task.

## Executed verification

| Command | Actual result |
| :--- | :--- |
| `pnpm verify:task -- T104` (build:server, contracts:check, adjustments (tests/adjustments.integration.ts)) | exit 0 on 2026-10-08 |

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

## 2026-12-15 · Reversal projection

[Regression evidence](../C11/handoff.md) documents the failing 850 QAR result before the change and passing 1,000 QAR result afterwards. `bun --bun run verify:task -- T104` and `bun --bun run verify:task -- T103` passed. This projection does not fulfill the immutable snapshot or approval UI requirements on its own.

## 2026-12-15 · Source-bound journal workflow

The [C11 action evidence](../C11/handoff.md) covers migration 035, scoped command previews and receipts, preserved draft revisions, independent posting and reflection. Both `bun --bun run verify:task -- T103` and `bun --bun run verify:task -- T104` passed for the existing journal service. The PostgreSQL period-intake suite exercised the new workflow separately. Management decisions and source-bound reversal drafts are outstanding.

## 2026-12-15 · Linked reversal

[Migration 036 and reversal evidence](../C11/handoff.md) covers opposite draft lines, duplicate requests, independent posting, scoped receipt recovery, retained snapshots and both Angular builds. The T103 and T104 recipes passed separately. No operational or management decision acceptance is claimed.

## 2026-12-15 · Version-bound adjusted snapshot

[Adjustment plan evidence](../C11/handoff.md) records migration 037, identical .NET and TypeScript calculation hashes for 45 synthetic inputs, PostgreSQL refusal paths, concurrent command replay and the independent source reflection prerequisite. The raw source-only calculation remains unchanged after applying the journal to a separate plan. Downstream reassessment, client management decisions and financial package use remain open.
