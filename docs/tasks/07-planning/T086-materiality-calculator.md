# T086 — Calculate PM, TE, SAD and manager rounding

| Field | Value |
| :--- | :--- |
| Initial status | `NOT_STARTED` |
| Execution class | `CORE` |
| Phase | 07-planning — Production Trial Balance and planning |
| Owner area | `governance` |
| Completion unit | One focused, reviewable change and its evidence |

## Outcome

Calculate PM and derived TE/SAD using the approved decimal/rounding order.

## Required context and prerequisites

Read [root agent rules](../../AGENTS.md), this task, the owning module README when it exists, and the exact relevant source ranges in [the preserved CURRENT requirements](../../sources/requirements-current.md). Do not load every task into the agent context.

- [T085 — Implement TB-linked benchmark selection and normalization](T085-materiality-benchmarks.md)
- [T023 — Implement decimal, accounting-date and deterministic clock primitives](../02-security/T023-money-clock.md)

A dependency must be `DONE`, or an optional/conditional dependency must have an explicitly approved `NOT_APPLICABLE` disposition. All domain implementation also requires [the executable compatibility gate](../01-foundation/T017-compatibility-smoke.md) to pass. Policy-dependent behavior stays blocked until its applicable decisions are approved.

## Source requirements

- **R036** — Planning materiality formula; source lines `473-474`.
- **R037** — TE/performance-materiality range; source lines `475-475`.
- **R038** — SAD/trivial threshold range; source lines `476-476`.
- **R039** — Practical rounding within +/-5%; source lines `477-477`.

These are coverage identifiers added by this pack; they do not alter the source specification. Review [policy/source conflicts](../../guides/05-decisions-and-source-conflicts.md) when wording overlaps.

## Scope and implementation boundary

**Allowed areas:** packages/server/src/modules/governance/; apps/web features/governance; owned data; related tests

**Non-goals:** Preserve approved method/template versions and require professional decisions for undefined rules.

**Data or records:** materiality_versions with raw/rounded parameters and formula version.

**Dependency focus:** Reuse the dependencies already approved for this owner area; no new library is required merely to complete this task.

Use [the compatibility policy](../../guides/02-compatibility-matrix.md) and [the complete library register](../../guides/03-library-register.md). Newly introduced or updated packages need published engine/peer/license/advisory review and an executable smoke check before use. Exact lockfile versions, not this task's prose, control installation.

**Applicable decisions:** D19 (DN-07, resolved 2026-10-08): the CURRENT TE and SAD ranges apply, and manager rounding of planning materiality is limited to plus or minus 5 % of the computed value. D05 (numeric boundaries and rounding) applies to the calculation order.

## Implementation checklist

- [ ] Calculate PM and derived TE/SAD using the approved decimal/rounding order.
- [ ] Apply TE 50%-75%, SAD 3%-5% and strict +/-5% practical rounding checks.
- [ ] Preserve raw, rounded and approved values with formula version and rationale.
- [ ] Angular previews call or mirror the same reviewed formulas without becoming authoritative.

## Acceptance criteria and required tests

- [ ] **AC1:** Approved golden calculations pass exactly.
- [ ] **AC2:** Out-of-range percentages and rounding beyond the limit fail.
- [ ] **AC3:** Zero denominator never produces Infinity/NaN or false approval.

Use approved numerical/checklist examples; test unauthorized sign-off, stale inputs and transition gates.

Test both the successful change and the denied/failure path. Keep the test set proportional to the task; use the actual PostgreSQL engine for financial constraints, locking and concurrent-write claims.

## Failure, rollback and recovery

Fail without a partial successful business state. Keep committed history and evidence immutable; return a clear error or a durable recoverable operation. Source/code rollback does not undo database migrations, financial postings, signed files or external side effects. Any production data repair is a separately authorized operation.

## Verification and handoff

Once [the verification command contract](../01-foundation/T015-commands.md) exists, run the exact task check:

```bash
bun --bun run verify:task -- T086
```

Before that script exists, record the actual available compile/test/review commands instead. The command above is a **target repository script to implement**, not a claim that an application is included in this ZIP. A verification run must not pass with zero intended tests.

Record changed files, migrations/contracts, exact command output, fixture versions, unresolved decisions and limitations using [the handoff template](../../templates/task-handoff.md). Update [the execution ledger](../../guides/13-execution-ledger.md) only after review. Do not merge or deploy from this task without separate authorization.

**Stop when:** the scoped outcome and all acceptance criteria are proven. Do not continue into the next feature or add unrelated abstractions.
