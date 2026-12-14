# T078 — Promote import proof into a configurable production column-mapping flow

| Field | Value |
| :--- | :--- |
| Initial status | `NOT_STARTED` |
| Execution class | `CORE` |
| Phase | 07-planning — Production Trial Balance and planning |
| Owner area | `fieldwork` |
| Completion unit | One focused, reviewable change and its evidence |

## Outcome

Accept approved CSV/XLSX source layouts with account code/name, debit/credit or signed balance, CY/PY period and worksheet selection.

## Required context and prerequisites

Read [root agent rules](../../AGENTS.md), this task, the owning module README when it exists, and the exact relevant source ranges in [the preserved CURRENT requirements](../../sources/requirements-current.md). Do not load every task into the agent context.

- [T051 — Measure the TB slice and freeze its interaction contract](../04-tb-proof/T051-tb-proof-gate.md)

**Removed sequencing edge (D20, DN-13): T077, portal document isolation.** Column mapping reads staged trial-balance rows and publishes no portal-visible document, so the edge orders work without a data need. The task enters lane A by its entry criterion in [the roadmap](../../05-roadmap.md) §3. The T051 edge stays because this task consumes the TB slice contract.

A dependency must be `DONE`, or an optional/conditional dependency must have an explicitly approved `NOT_APPLICABLE` disposition. All domain implementation also requires [the executable compatibility gate](../01-foundation/T017-compatibility-smoke.md) to pass. Policy-dependent behavior stays blocked until its applicable decisions are approved.

## Source requirements

- **R041** — Excel/CSV TB imports from source systems; source lines `487-489`.

These are coverage identifiers added by this pack; they do not alter the source specification. Review [policy/source conflicts](../../guides/05-decisions-and-source-conflicts.md) when wording overlaps.

## Scope and implementation boundary

**Allowed areas:** packages/server/src/modules/fieldwork/; apps/web features/fieldwork; owned data and tests

**Non-goals:** Keep imported evidence immutable; no unapproved sampling formulas, floating-point financial truth or hidden last-write-wins.

**Interface:** Save import layout; preview normalized rows.
**Screen or user interaction:** TB import wizard.

**Dependency focus:** Reuse the dependencies already approved for this owner area; no new library is required merely to complete this task.

Use [the compatibility policy](../../guides/02-compatibility-matrix.md) and [the complete library register](../../guides/03-library-register.md). Newly introduced or updated packages need published engine/peer/license/advisory review and an executable smoke check before use. Exact lockfile versions, not this task's prose, control installation.

**Applicable decisions:** Check the decision register for any applicable unresolved policy; do not invent a default.

## Implementation checklist

- [ ] Accept approved CSV/XLSX source layouts with account code/name, debit/credit or signed balance, CY/PY period and worksheet selection.
- [ ] Provide a preview and save client-specific format mappings; source-system labels do not imply live QuickBooks/Tally/Zoho/SAP APIs.
- [ ] Normalize sign conventions explicitly and reject mismatched periods/currency.
- [ ] Display per-row validation errors for correction without mutating finalized data.

## Acceptance criteria and required tests

- [ ] **AC1:** Each supported source-layout fixture maps deterministically.
- [ ] **AC2:** Leading zeroes and debit/credit signs remain intact.
- [ ] **AC3:** Unsupported layouts produce actionable column errors.

Run relevant deterministic rule tests, real PostgreSQL race/lineage tests and the affected browser/editor flow.

Test both the successful change and the denied/failure path. Keep the test set proportional to the task; use the actual PostgreSQL engine for financial constraints, locking and concurrent-write claims.

## Failure, rollback and recovery

Fail without a partial successful business state. Keep committed history and evidence immutable; return a clear error or a durable recoverable operation. Source/code rollback does not undo database migrations, financial postings, signed files or external side effects. Any production data repair is a separately authorized operation.

## Verification and handoff

Once [the verification command contract](../01-foundation/T015-commands.md) exists, run the exact task check:

```bash
bun --bun run verify:task -- T078
```

Before that script exists, record the actual available compile/test/review commands instead. The command above is a **target repository script to implement**, not a claim that an application is included in this ZIP. A verification run must not pass with zero intended tests.

Record changed files, migrations/contracts, exact command output, fixture versions, unresolved decisions and limitations using [the handoff template](../../templates/task-handoff.md). Update [the execution ledger](../../guides/13-execution-ledger.md) only after review. Do not merge or deploy from this task without separate authorization.

**Stop when:** the scoped outcome and all acceptance criteria are proven. Do not continue into the next feature or add unrelated abstractions.
