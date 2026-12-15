# SPK-07 — Prisma TypedSQL for raw ledger and reporting queries

Status: run on 2026-12-15 against Prisma 7.10.0 and PostgreSQL 18.6.
Asked for by the owner as a small pilot: replace 3 to 5 untyped `$queryRaw` calls with TypedSQL, change no behavior, and recommend whether TypedSQL is enough or a query builder such as Kysely should be evaluated.
Unlike the other spikes in `docs/06-spikes.md`, this one changes production call sites, because the owner asked for the pilot to be migrated, not only measured.

## Recommendation

**Hybrid.** Use TypedSQL for static SQL: row locks, fixed reads and fixed aggregations, which is most of the raw SQL in commercial and the ledger. Keep `$queryRaw` with `Prisma.sql` for the few genuinely dynamic queries for now, and evaluate Kysely only if dynamic reporting queries grow (the trial balance, profit and loss and pipeline filters are the candidates). Expand TypedSQL gradually: one file per query, characterization test first, no bulk rewrite.

The reasons, in order:

1. It works with no new dependency and no model, migration or contract change. Types come from the real database, so a renamed column fails at generate time and a changed column type fails at compile time (proven below).
2. Money stays exact. `numeric` columns arrive as Prisma `Decimal`; `::text` aggregates arrive as `string`. Nothing passes through a JS number.
3. Row locks and transactions are unchanged: `tx.$queryRawTyped(...)` runs on the interactive transaction client like `tx.$queryRaw`.
4. The costs are real but bounded: a database is needed at generate time (solved here with a committed snapshot and a drift check), expression columns are always typed nullable, and there is no composition, so dynamic SQL stays on `Prisma.sql`.

## Setup, confirmed and assumed

Confirmed by running it:

- TypedSQL is still a preview feature in 7.10.0. It is enabled with `previewFeatures = ["typedSql"]` in the `generator client` block of `prisma/schema.prisma`. No model changed.
- Query files live in `prisma/sql/<name>.sql` (the default: `sql` beside the schema). The file name becomes the function name.
- `prisma generate --sql` connects to the datasource URL from `prisma.config.ts`, prepares every file against the database and writes `sql.ts` and `sql/<name>.ts` into the client output (`packages/server/src/generated/prisma`).
- A plain `prisma generate` (what `build:server` runs) deletes `sql.ts` and empties `sql/`. A deleted output directory regenerated without `--sql` has no `sql` module at all.
- `$queryRawTyped` is on the client and on the interactive transaction client once the preview is on, and a `FOR UPDATE` issued through it holds the row until the transaction ends (tested).
- Parameters use PostgreSQL `$1, $2` syntax; `-- @param {String} $3:registration?` names a parameter and makes it nullable.
- Generation took about 2.4 s against a running database, and `bun run db:typed-sql:check` about 7 s including a Testcontainers start with a cached image.

Assumed, not verified:

- There is no decimal-safe money ADR in `docs/adr` (only `0001-rustfs.md`). The money rules followed are AGENTS.md ("decimal strings and Prisma Decimal for money"), `docs/guides/04-architecture-contract.md` ("decimal arithmetic, bounded input precision and string transport") and `platform/decimal6.ts`.
- `previewFeatures` is a Prisma feature flag, not a package, so the compatibility matrix and library register were not amended. An owner may prefer a register line for a preview feature.
- GitHub-hosted runners provide Docker to the `static` job, which the drift check uses through Testcontainers, as the integration jobs already do. This was verified locally, not on a hosted runner.

## The database at generate time

The `static` and `unit` CI jobs and the Docker image build run `build:server` with no reachable database, and a plain generate removes the typed module. Three options were considered:

| Option | Effect |
| --- | --- |
| Run `generate --sql` in every build | Every CI job and the Docker build need a migrated PostgreSQL before compiling. Most disruptive. |
| Generate into the gitignored client and skip builds without a database | The compile breaks wherever the database is missing. |
| **Commit the generated functions and check for drift** (chosen) | Builds, unit tests and the image compile from committed files with no database. One check needs a database. |

What was added:

- `scripts/typed-sql.mjs`: starts a postgres:18.6 Testcontainers database (or uses `TYPED_SQL_DATABASE_URL`), runs `migrate deploy` and `generate --sql`, and copies Prisma's output unedited to `packages/server/src/typed-sql/generated/`.
- `bun run db:typed-sql` regenerates the snapshot; `bun run db:typed-sql:check` fails on any difference. The check runs in the `static` CI job.
- Agent and developer loop: edit a `.sql` file or add a migration, run `bun run db:typed-sql`, then compile. Forgetting it fails CI with the file names.

## What was migrated

| Query | Call site | Kind | Coverage |
| --- | --- | --- | --- |
| `commercialRateCardDirect` | `commercial/quotations-ui.ts` approved rate card | read, static, money (`numeric(19,6)` to `Decimal`), in a transaction | proposals-quotations-ui, proposal-quotation-guards, new characterization test |
| `commercialFeeMilestoneLock` | `commercial/fee-agreements-ui.ts` fee invoice | `FOR UPDATE`, static, in a transaction | fee-agreements-ui, billing-fee-invoices-ui (now also two concurrent requests sharing one draft) |
| `commercialClientGenerationLock` | `commercial/client-maintenance-ui.ts` | `FOR UPDATE`, static, `bigint`, in a transaction | client-profile and client-contact maintenance tests, new characterization test (lock held, then released) |
| `commercialClientIdentityMatches` | `commercial/client-conversion-ui.ts` | read, static, nullable parameters, used inside and outside a transaction | client-conversion-ui, new characterization test |
| `practiceAccountBalances` | `practice/ledger.ts` account balances | money aggregation (`sum` as `::text`), static, repeatable-read transaction | practice-ledger, new characterization test (13-digit amounts, empty account) |

The commercial module has no SQL money aggregation: its totals are computed with `Decimal6` or Prisma `groupBy`. The ledger balance query is the nearest aggregation and is the one that answers the ledger and reporting question, so it is the fifth query.

`tests/typed-sql-pilot.integration.ts` holds verbatim copies of the original raw queries. It was run and passed against the old code first, then extended to assert that every typed query returns deep-equal rows on the same data. All five call sites pass their existing integration tests unchanged.

Hand-written row types were removed (`ClientMatch`, the inline balance row type, the `RateCard` shape now aliases the generated result).

## Skipped, recorded as findings

- `commercial/pipeline-ui.ts` client options: conditional `Prisma.sql` fragments for owner, service and currency with `Prisma.empty`. TypedSQL cannot compose; the static alternative is `($2::text IS NULL OR col = $2)` per filter, which changes the query plan. This is the strongest case for a query builder.
- `commercial/client-relationships-ui.ts` (around line 183): a `Prisma.sql` fragment with `ANY(${ids}::uuid[])`. Arrays are supported by TypedSQL; the fragment composition is not.
- `practice/trial-balance.ts` and `practice/profit-loss.ts`: static apart from an interpolated boolean, and good next candidates.
- The shared `lockFirm` in `commercial/proposals-ui.ts` and the advisory locks (`pg_advisory_xact_lock`) were left for a later round to keep the pilot small.

## Behavior, Decimal, nullability and locks

- Casts mirror the original SQL. Adding a cast can change semantics: `currency = $2` takes the `char(3)` column's type and keeps bpchar comparison, while `$2::text` would not, so the rate card file keeps `$2` uncast (the characterization test compares a trailing-space currency).
- `numeric` results are `Prisma.Decimal` (tested with `instanceof`). Aggregates keep their `::text` cast and are strings such as `'1234567890123.756789'` and `'0'`, exactly as before.
- PostgreSQL does not describe the nullability of expressions, so TypedSQL types every computed column as nullable (`COALESCE("legalName", name)`, `coalesce(sum(...), 0)::text`). Those columns are read through `typed-sql/rows.ts` `present()`, which throws if the SQL guarantee is ever broken instead of silently returning null. TypedSQL has no annotation to override result nullability.
- `FOR UPDATE` and transaction boundaries are untouched; each call site still passes the same `tx` client.

## Proof that a mismatch fails early

- Renaming a selected column in `commercialRateCardDirect.sql` to `"ratePerHourX"`: `prisma generate --sql` fails with `In prisma/sql/commercialRateCardDirect.sql: Error: column "ratePerHourX" does not exist`.
- Changing `Client."inputGeneration"` from `bigint` to `integer` in a scratch database: `db:typed-sql:check` fails with `TypedSQL snapshot drift in sql/commercialClientGenerationLock.ts, sql/commercialClientIdentityMatches.ts`, and after regenerating, `tsc -b` fails in `client-maintenance-ui.ts` with `Operator '+' cannot be applied to types 'number' and '1n'` (three places). Under `$queryRaw<{ inputGeneration: bigint }[]>` the same change compiled and failed only at run time.

Neither change was committed.

## Gaps

- Preview status: the feature and its generated output may change between Prisma releases; regenerate and diff on every Prisma upgrade.
- The database at generate time adds a snapshot to keep in step; the drift check catches it, but only in CI or when run.
- No composition, no conditional fragments, no `IN` list helpers beyond arrays.
- Expression results are always nullable, so each computed column needs a guarded read.
- Generated files carry `@ts-nocheck`; their exported types are checked, their bodies are not.
- Parameter types are inferred by PostgreSQL; an uncast parameter in an ambiguous position can be inferred as `unknown` text, so each new file should be reviewed for the parameter types it generates.

## Verification run

- `bun run build:server`, `npx tsc -b`, `bun run typecheck`, `npx tsc -p tsconfig.tests.json --noEmit`: pass.
- `bun run lint` (eslint, boundaries, skills): pass, with the one warning that was already there.
- `bun run contracts:check`, `bun scripts/verify-ci-workflow.mjs`, `bun run db:typed-sql:check`: pass.
- Unit tests: 203 pass.
- Integration: typed-sql-pilot, billing-fee-invoices-ui, fee-agreements-ui, practice-ledger, client-conversion-ui, client-profile-maintenance-ui, client-contact-maintenance-ui, proposals-quotations-ui, proposal-quotation-guards: all pass.
