# Architecture and ownership contract

## Chosen system

One TypeScript modular monolith, one PostgreSQL business database, one Angular SPA with internal and isolated portal routes, one API deployment and one or more worker processes. No public GraphQL, generic microservices or event-sourced ledger. Keep modules simple: route/controller, runtime request validation, authorized use case, owned persistence and tests.

```text
apps/
  api/                 Nest/Fastify HTTP and realtime composition
  ui/                  Main workspace for staff and clients, served under /ui
  web/                 Sign-in pages, client portal sign-in and the earlier workspace
  worker/              Background process composition
packages/
  server/src/
    modules/           commercial, governance, fieldwork, reporting, practice, microsoft365
    platform/          Shared mechanisms, mostly flat files
    worker.ts          Outbox relay, queue consumer, imports
  contracts/           Browser-safe transport schemas, enums and generated types
  config/ observability/ testing/   Reserved names without code; see platform/observability and the test folders
prisma/
  migrations/          One ordered reviewed migration history
docs/                  Requirements, decisions, module contracts and evidence
```

This reusable `packages/server` arrangement replaces the older plan's assumption that all business modules live under the API app. API and worker share services without importing one another's entry points. Separate browser and server TypeScript configs; keep server ESM/decorator transforms out of the browser bundle.

## Ownership table

| Owner | Canonical records and operations |
| :--- | :--- |
| Identity/platform | Principals, firm/client/engagement scope, memberships, sessions, durable operations, audit events and document metadata. |
| Commercial | Leads, corporate relationships, contacts, proposals, commercial approvals and engagement-letter requests. |
| Governance | One acceptance/continuance review, team/capacity/milestones, materiality versions and planning/risk sign-offs. |
| Fieldwork | TB source/import/mapping versions, statement lines, workprogram/evidence links, analytical review, samples with their results, client audit adjustments, notes, confirmations, the review memorandum, the representation letter and SRM. |
| Reporting | Opinion/basis, financial-statement/report snapshots, LOR workflow, signature orchestration, bundle release with its final documents and archive lifecycle. |
| Practice | Chart of accounts, fiscal periods, invoices, payments/allocations, receipts, all firm ledger postings/reversals, time/rates/budgets and financial reports. |

Client audit adjustments are not the audit firm's journal entries. Commercial/Reporting call Practice's invoice/posting facade under the caller's transaction where appropriate. They never create an alternative financial ledger. Reports read canonical postings and snapshot source versions when signed.

## Module boundaries

`bun --bun run boundaries` (`scripts/check-boundaries.ts`, covered by `tests/boundaries.test.ts`) enforces:

- A module imports another only through `../<module>/public.js`. This covers all six modules, `microsoft365` included, and counts imports, re-exports, dynamic imports and `require`.
- `platform` does not import modules. `PLATFORM_EXCEPTIONS` names the two files that may, and exactly what each may import: portal grants use Commercial's advance-clearance rule, and global search uses Practice's technical library.
- No new load-time import cycle. The check follows each symbol through a facade to the file that declares it. One cycle remains in `KNOWN_CYCLES`: the gate evaluation in `governance/lifecycle.ts` reads release evidence from Reporting, which reads the Partner's completion plan back from that evaluation. Splitting the gate is a separate change. The list may only shrink.

Domains still depend on each other in both directions through their facades (Commercial and Governance, for example). The check does not restrict that.

## Nest composition

`AppModule` only imports modules and registers no controller or provider: one module per domain (`modules/<domain>/<domain>.module.ts`), `IdentityModule`, `DocumentsModule`, `PlatformHttpModule` and `AccessModule` from `platform`, and `OperationsModule` (probes, metrics, service and identity descriptions) in `apps/api`. A new controller is added to its domain module; `module-composition.test.ts` fails otherwise. The worker loads `@auditsphere/server/worker`, which brings in no controller.

## Injected services

A service that reaches an external system or depends on the time takes what it needs as constructor arguments, under the typed tokens `DATABASE`, `CLOCK`, `DOCUMENT_STORAGE` and `MICROSOFT_GRAPH`. It is provided by `<domain>-services.module.ts`, which holds no controller, so the API and the worker can both import it. `EarlyLockService` is the pattern to follow:

```ts
@Injectable()
export class EarlyLockService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}
  // this.database.$transaction(async tx => ...) and this.clock.now()
}
```

- Inside a transaction, pass the transaction client on as an argument. Never go back to the injected pooled client there.
- Calculators and validators stay pure functions.
- A test constructs the service with a `FixedClock` or its own transport or store; no container is needed.
- `scripts/database-import-baseline.txt` lists the files that still import the database client. The boundary check refuses a new one, and a listed file that stops importing it must be removed, so the list only shrinks.

## Route access

Every HTTP route resolves to one access policy, and `AccessPolicyGuard` (the application's `APP_GUARD`) refuses a route that declares none. It only checks that a policy exists. Authentication stays with what the route declares, and domain commands still recheck authority inside their transactions.

| Declaration | Use |
| :--- | :--- |
| `@UseGuards(StaffSessionGuard)`, `InternalIdentityGuard`, `InternalGuard` | The guard is the policy. |
| `@PortalSession()` or `@PortalSession(check)` | A portal route checked before its handler. `check` holds the route's origin, CSRF and session checks in the order it answers them; the handler reads `request.portalToken`. |
| `@SelfChecked(access, reason)` | The handler or service checks access, because a guard would change what the route answers. |
| `@Public(reason)` | Anyone may call it. |

Public and self-checked handlers are listed in `apps/api/tests/route-access.ts`, and `apps/api/tests/route-baseline.txt` holds every route with its access class. `route-refusals.integration.ts` records what each refused caller is told. A new or changed route updates these files in the same change. The realtime gateway is not an HTTP route and authenticates when a client joins.

## Mutation transaction

```text
Authenticated, scoped principal
  -> runtime contract + authority + state/version guard
  -> one PostgreSQL transaction
       business writes
       audit append
       operation/idempotency result
       outbox event where an external effect is required
  -> commit
  -> enqueue/deliver durable work outside transaction
```

Pass a small explicit transaction context through module facades. Do not open independent transactions for the two halves of a financial action. Do not wait for Graph, email, PDF, Redis or storage network calls while holding database locks.

## Concurrency

Use expected versions on mutable aggregates. All mutations participating in an approval must also respect a short-lived engagement revision/barrier so a concurrent child edit cannot validate an old SRM or report. Define lock order and retry only transient database conflicts. Journal line edits and posting both lock their parent journal before changing/checking state.

Redis edit leases are advisory. Use random ownership tokens with atomic compare-renew/delete and TTL. A random token or arbitrary integer is not a durable fencing token. Stale writer rejection is enforced in PostgreSQL. Realtime notifications are scoped hints; reconnect reloads authoritative versions. Queue and realtime messages carry identifiers rather than all confidential evidence.

## Queue durability

Use persisted, noeviction Redis for queues. Record required business operations in PostgreSQL until terminal, not merely until enqueued. A reconciliation loop detects lost Redis jobs and retries safely. External mail/signing calls can have unknown outcomes: preserve that state and reconcile instead of assuming provider idempotency. Do not advertise exactly-once side effects.

## Financial and source-version rules

Use decimal arithmetic, bounded input precision and string transport. Dates without time remain accounting dates; instants use UTC plus an approved presentation timezone. Materiality/risk, sampling, final fees and archive trigger policies require approved decisions. TB imports retain original files and rows; re-imports create versions. Workprogram templates are copied by version into engagement work. Approvals bind exact materiality/TB/SRM/evidence revisions and are invalidated or require reapproval when underlying facts change.

## Document and archive rules

PostgreSQL owns document meaning; object storage owns bytes. Never expose storage secrets. Finalization rechecks authorization and portal freeze after bytes arrive. Retain exact object version IDs and cryptographic digests. A signed report is never silently regenerated in place.

Archive application write protection is enforced as soon as the 60-day business deadline or authorized early lock applies. From then on PostgreSQL itself refuses every change to the file's records (`closed_file_read_only`, R23-D08). Storage sealing is a separate state and may fail without reopening edits. A full archive includes source TB, planning, workpapers, review history, evidence, correspondence and final deliverables. Retention/legal-hold policy is not inferred from the 60-day assembly timer.

## AI-agent module README contract

Each module needs a short README: purpose; owned records; exported facades; allowed dependencies; important states/invariants; relevant tests. Start with straightforward files and split only as complexity actually grows. No repository interface around every Prisma call and no event emitted for every ordinary function invocation. See [AGENTS.md](../AGENTS.md).
