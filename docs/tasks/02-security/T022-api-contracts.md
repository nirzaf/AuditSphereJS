# T022 — Implement canonical runtime contracts and generated browser types

| Field | Value |
| :--- | :--- |
| Initial status | `NOT_STARTED` |
| Execution class | `CORE` |
| Phase | 02-security — Identity, authorization and application controls |
| Owner area | `platform` |
| Completion unit | One focused, reviewable change and its evidence |

## Outcome

Put transport enums and request/response schemas in browser-safe contracts; exclude Prisma entities and credential fields.

## Required context and prerequisites

Read [root agent rules](../../AGENTS.md), this task, the owning module README when it exists, and the exact relevant source ranges in [the preserved CURRENT requirements](../../sources/requirements-current.md). Do not load every task into the agent context.

- [T009 — Bootstrap NestJS with the matched Fastify adapter](../01-foundation/T009-api-shell.md)
- [T010 — Create the Angular standalone shell and accessible layouts](../01-foundation/T010-angular-shell.md)
- [T021 — Create explicit permission and segregation-of-duties checks](T021-authorization.md)

A dependency must be `DONE`, or an optional/conditional dependency must have an explicitly approved `NOT_APPLICABLE` disposition. All domain implementation also requires [the executable compatibility gate](../01-foundation/T017-compatibility-smoke.md) to pass. Policy-dependent behavior stays blocked until its applicable decisions are approved.

## Source requirements

- **R002** — Five connected business modules; source lines `68-129`.

These are coverage identifiers added by this pack; they do not alter the source specification. Review [policy/source conflicts](../../guides/05-decisions-and-source-conflicts.md) when wording overlaps.

## Scope and implementation boundary

**Allowed areas:** packages/server/src/platform/ relevant capability; packages/contracts/; related tests. Transport-only annotations in the owning API controllers and Angular adapters may be updated to consume the shared schemas and inferred types; do not move domain rules, use cases or owned-record logic into the contract layer.

**Non-goals:** Add the minimum shared mechanism; do not centralize every business rule in a platform service.

**Interface:** OpenAPI artifact; structured problem envelope.

**Dependency focus:** Zod; verified @nestjs/swagger; chosen single client-generation tool

Use [the compatibility policy](../../guides/02-compatibility-matrix.md) and [the complete library register](../../guides/03-library-register.md). Newly introduced or updated packages need published engine/peer/license/advisory review and an executable smoke check before use. Exact lockfile versions, not this task's prose, control installation.

**Applicable decisions:** Check the decision register for any applicable unresolved policy; do not invent a default.

## Implementation checklist

- [x] Put transport enums and request/response schemas in browser-safe contracts; exclude Prisma entities and credential fields.
- [x] Use the verified Nest 12 Standard Schema path for Zod or the approved explicit validation pipe if the exact package combination requires it.
- [x] Generate OpenAPI and one typed Angular transport surface; do not hand-maintain duplicate DTOs.
- [x] Adopt stable error codes, decimal strings, ISO timestamps, pagination limits and expectedVersion for mutation contracts.

## Acceptance criteria and required tests

- [x] **AC1:** Invalid runtime payloads fail even when a TypeScript caller bypasses types.
- [x] **AC2:** Contract drift fails CI.
- [x] **AC3:** Sensitive persistence fields never appear in response serialization.

Run focused unit plus real-service integration tests for affected contracts, transactions and failure behavior.

Test both the successful change and the denied/failure path. Keep the test set proportional to the task; use the actual PostgreSQL engine for financial constraints, locking and concurrent-write claims.

## Failure, rollback and recovery

Fail without a partial successful business state. Keep committed history and evidence immutable; return a clear error or a durable recoverable operation. Source/code rollback does not undo database migrations, financial postings, signed files or external side effects. Any production data repair is a separately authorized operation.

## Verification and handoff

Once [the verification command contract](../01-foundation/T015-commands.md) exists, run the exact task check:

```bash
bun --bun run verify:task -- T022
```

Before that script exists, record the actual available compile/test/review commands instead. The command above is a **target repository script to implement**, not a claim that an application is included in this ZIP. A verification run must not pass with zero intended tests.

Record changed files, migrations/contracts, exact command output, fixture versions, unresolved decisions and limitations using [the handoff template](../../templates/task-handoff.md). Update [the execution ledger](../../guides/13-execution-ledger.md) only after review. Do not merge or deploy from this task without separate authorization.

**Stop when:** the scoped outcome and all acceptance criteria are proven. Do not continue into the next feature or add unrelated abstractions.
