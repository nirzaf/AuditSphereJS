# T045 — Implement bounded XLSX parsing and hostile-file limits

| Field | Value |
| :--- | :--- |
| Initial status | `NOT_STARTED` |
| Execution class | `CORE` |
| Phase | 04-tb-proof — Trial Balance technical proof |
| Owner area | `fieldwork` |
| Completion unit | One focused, reviewable change and its evidence |

## Outcome

Use the reviewed XLSX library in the isolated CPU/document worker; pin parser and ZIP/XML transitive dependencies.

## Required context and prerequisites

Read [root agent rules](../../AGENTS.md), this task, the owning module README when it exists, and the exact relevant source ranges in [the preserved CURRENT requirements](../../sources/requirements-current.md). Do not load every task into the agent context.

- [T043 — Implement import-batch staging and source-document provenance](T043-tb-staging.md)
- [T031 — Configure BullMQ workers for reliable retries and shutdown](../03-platform/T031-queue-runtime.md)

A dependency must be `DONE`, or an optional/conditional dependency must have an explicitly approved `NOT_APPLICABLE` disposition. All domain implementation also requires [the executable compatibility gate](../01-foundation/T017-compatibility-smoke.md) to pass. Policy-dependent behavior stays blocked until its applicable decisions are approved.

## Source requirements

- **R041** — Excel/CSV TB imports from source systems; source lines `487-489`.

These are coverage identifiers added by this pack; they do not alter the source specification. Review [policy/source conflicts](../../guides/05-decisions-and-source-conflicts.md) when wording overlaps.

## Scope and implementation boundary

**Allowed areas:** packages/server/src/modules/fieldwork/; apps/web features/fieldwork; owned data and tests

**Non-goals:** Keep imported evidence immutable; no unapproved sampling formulas, floating-point financial truth or hidden last-write-wins.

Use existing owned records/contracts first. Add a migration or public endpoint only when the task steps require it; record the exact files in the handoff.

**Dependency focus:** ExcelJS candidate subject to dependency/security gate; no unverified xlsx package substitute

Use [the compatibility policy](../../guides/02-compatibility-matrix.md) and [the complete library register](../../guides/03-library-register.md). Newly introduced or updated packages need published engine/peer/license/advisory review and an executable smoke check before use. Exact lockfile versions, not this task's prose, control installation.

**Applicable decisions:** D13 (DN-01): workbooks reach the import only through the screened upload pipeline (T033). D14 (DN-02): a formula cell contributes its cached result and keeps its formula text; nothing is evaluated, and a formula without a usable cached result is refused.

## Implementation checklist

- [ ] Use the reviewed XLSX library in the isolated CPU/document worker; pin parser and ZIP/XML transitive dependencies.
- [ ] Define selected worksheet/header rows, blank rows, cached-formula policy and unsupported encrypted/macro formats.
- [ ] Enforce compressed/uncompressed size, row, column, string and execution-time bounds.
- [ ] Preserve raw values and exact parse provenance; no formula execution or automatic network resource fetch.

## Acceptance criteria and required tests

- [ ] **AC1:** Golden XLSX fixture maps to the same normalized result as CSV.
- [ ] **AC2:** A corrupt or excessive-expansion workbook fails safely within limits.
- [ ] **AC3:** A workbook retry never changes an already finalized batch.

Run relevant deterministic rule tests, real PostgreSQL race/lineage tests and the affected browser/editor flow.

Test both the successful change and the denied/failure path. Keep the test set proportional to the task; use the actual PostgreSQL engine for financial constraints, locking and concurrent-write claims.

## Failure, rollback and recovery

Fail without a partial successful business state. Keep committed history and evidence immutable; return a clear error or a durable recoverable operation. Source/code rollback does not undo database migrations, financial postings, signed files or external side effects. Any production data repair is a separately authorized operation.

## Verification and handoff

Once [the verification command contract](../01-foundation/T015-commands.md) exists, run the exact task check:

```bash
bun --bun run verify:task -- T045
```

Before that script exists, record the actual available compile/test/review commands instead. The command above is a **target repository script to implement**, not a claim that an application is included in this ZIP. A verification run must not pass with zero intended tests.

Record changed files, migrations/contracts, exact command output, fixture versions, unresolved decisions and limitations using [the handoff template](../../templates/task-handoff.md). Update [the execution ledger](../../guides/13-execution-ledger.md) only after review. Do not merge or deploy from this task without separate authorization.

**Stop when:** the scoped outcome and all acceptance criteria are proven. Do not continue into the next feature or add unrelated abstractions.
