# Client offboarding · 2026-12-15 · in progress

The source at `3dc784f4cbfd233b4c8bb28d7e7d13edc195a7d6` defines the client assessment and blocked review in `PracticeCrmService.OffboardingReadiness.cs`, `.OffboardingFinancialCoverage.cs`, `.OffboardingCloseout.cs` and `UiEndpoints.ClientRelationships.cs`. Target base `d2643b1615e0e02693c81e48f1124e9688f30ee2`. T052 covers the client profile. Offboarding extends the parity register beyond that older task.

## Implementation

- `commercial/workspace-ui-controller.ts` serves `GET /api/ui/clients/{id}/offboarding-readiness` and `POST` to `offboarding-closeout` and `offboarding-closeout/recovery`. The existing session guard enforces staff identity and XSRF, and each response checks the session again. The ported Angular client profile already requests these operations. There is no v1 contract change.
- `commercial/client-offboarding-readiness.ts`, `fee-settlements-ui.ts` and `platform/ui-scope.ts` use a common snapshot. Only client preparation authority can enter. Work counts need readable assignments for the entire client. Finance detail requires firm billing authority for ageing and receipts, client billing authority for milestones. Practice exposes `offboarding-finance.ts` through `public.ts`. Sums use Decimal with 30 digits and separate currencies. The reviewed SHA-256 covers archive revision, visible sections, coverage notes and underlying fee identities. It excludes assessment time. `platform/dotnet-json.ts` shares the string encoder previously local to `proposals-ui.ts`.
- `commercial/client-offboarding-closeout.ts` takes the same client row lock as archive changes, re-evaluates the snapshot under serializable isolation and verifies the exact digest and revision. Duplicate keys bind the actor, notes, acknowledgements and original evidence. Recovery distinguishes a retained receipt from proven non-commit only after a later archive revision. A blocked review performs no operational changes.
- `prisma/schema.prisma` and migration `202612150021_client_offboarding` introduce one append-only client audit record per firm, client and request. `packages/server/scripts/provision-local-roles.ts` grants API select and insert. No new dependency. Run Prisma generation, migration and role provisioning in order. Preserve the retained table on application rollback.

## Verification

- `bun --bun run db:generate` passed. `bun --bun run migration:rehearse` passed using local PostgreSQL 18.6. Migrations 108 to 112, replay, five table privilege checks and the isolated restore of two synthetic firms succeeded. This used no production data.
- The initial server compilation caught a nullable client ID after reusing the settlement query. The narrowed return type preserves the required identity on this path. `bun --bun run build:server` then passed.

## Coverage limits

The client workspace has no complete work task, PBC, approved unbilled time, records custody or legal hold evidence. There is no source-equivalent user administration grant for commercial staff. These items return UNKNOWN with null counts. External access is always unknown in the source as well. There is no work link until a destination workspace exists. No offboarding approval or account revocation is implied. No live .NET service comparison or real tenant testing.

## Local integration and UI results

- `bun scripts/run-bun-tests.mjs --integration apps/api/tests/client-archive-ui.integration.ts` passed 1/1 in 119.37 s. Two competing commands return one immutable review. Checks include changed note or acknowledgements, replay after archive, stale digest, unresolved recovery at the same revision, terminal non-commit after a later revision, forbidden cross-firm and engagement-only scope, XSRF refusal and trigger protection against updates and deletion.
- `bun scripts/run-bun-tests.mjs --integration apps/api/tests/fee-payments-ui.integration.ts` passed 1/1 in 186.27 s with the browser environment described in [C07](../C07/handoff.md). A pending recall leaves the receipt fully applied. Approval exposes exactly QAR 0.01 unapplied, reports that amount outstanding on the advance separately from the planned balance and rejects an earlier review with `generation.stale`.
- `scripts/parity/activation.live.ts` passed Chromium 1/1 in 35.9 s. The test discarded a successful blocked-review response, reloaded the profile and recovered the receipt using the original notes. Both Angular builds used the same isolated NestJS fixture. Screenshot scope is the restricted offboarding panel at a viewport height of 3000 pixels. The live assessment status line including the clock is masked in pink. Other sections and the notes editor are included.

| Width | Reference | Target | Matching PNG SHA-256 |
| --- | --- | --- | --- |
| 390 | [Source](2026-12-15-review/offboarding-source-390.png) | [Target](2026-12-15-review/offboarding-target-390.png) | `9ACB87F8534AC5C677380854EFBB77CFEC28E809D12AB3EEBC631901CEE41E2B` |
| 1440 | [Source](2026-12-15-review/offboarding-source-1440.png) | [Target](2026-12-15-review/offboarding-target-1440.png) | `3D75C6488588A8AF2C9FD897B9175D5D038B55EBE7C29C31D75F9723DE96DE4F` |

`bun --bun run verify:affected` passed both Angular builds, the TypeScript checks and 215 tests across 42 files with 81,518 assertions. `bun --bun run lint` passed including module boundaries, 10 pinned skills and matrix drift. `bun --bun run contracts:check` matched runtime schemas and OpenAPI. `bun scripts/verify-ci-workflow.mjs` passed.

## 2026-12-16 · Portfolio open hold count

Compared the dashboard scope to [PortfolioQuery.Workspace.cs](https://github.com/nirzaf/AuditSphere/blob/bf9f44137377c850af4f750dc42fd75f71a67755/src/AuditSphereOps.Application/Practice/PortfolioQuery.Workspace.cs)
from the read-only reference against target `4b00034`. The workspace now
counts native unreleased engagement holds for the staff member's readable
firm and engagement set, in the same PostgreSQL snapshot as that set. It
does not return hold reasons, identifiers or kinds. Revoked or expired access
at the fresh read prevents disclosing an older total. Search and client
paging do not narrow the scope metrics.

The real Fastify `portfolio-ui.integration.ts` suite passed against PostgreSQL
18.6 using disposable local startup. It checked two open holds, one released,
one foreign, two not visible, searched and paginated views and losing grants.
No concurrent revocation was injected. Other workspace counters for operations
and releases, and the package lists, remain legacy placeholders; this is not
verification of those tiles. No schema change, external release or deployment.

## 2026-12-18 · Prior agreed fee on annual renewals

The [pinned .NET renewal query](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/PortfolioQuery.Renewals.cs#L39-L52) separates engagement-preparation authority from firm-wide commercial fee access. Its [fee lookup](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/PortfolioQuery.Renewals.cs#L149-L159) requires one retained agreement for the exact firm, client and prior engagement. The TypeScript route now uses that retained agreement rather than a legacy accepted proposal and preserves all six amount decimals. Missing, unrelated or ambiguous records yield no amount. The schedule and fees are read in one repeatable snapshot, then the consulted client scopes and any used fee authority are checked again before returning it.

On target base `1634992`, the unchanged strict project-reference build passed in **15.53 s** using the pinned Bun compiler with its lower-memory runtime option. The [actual scoped HTTP suite](../../../apps/api/tests/renewals-ui.integration.ts) passed **1/1** against isolated PostgreSQL 18.6 (**7.94 s** test, **11.65 s** wall), using a local database launcher in place of Docker. It distinguishes the retained six-decimal fee from a different proposal and a different period’s agreement; it keeps renewal preparation visible after removing firm-wide fee access. The [portfolio UI suite](../../../apps/ui/src/app/features/portfolio/portfolio-workspace.spec.ts) passed **24/24** (**10.49 s** wall), including retaining renewal preparation without a fee column. The remaining affected gates passed both strict TypeScript projects, both Angular production builds and **523/523** Bun unit tests. No route, schema, consent or activation changed.

## Offboarding review across engagement phases

On base `6d4801c7`, the existing client archive test passed, then the new
regression reproduced the same readiness digest before and after a synthetic
engagement changed from lead ingestion to proposal generation. Both display
as Draft. The server now includes the authorized engagement IDs and exact
phases in stable order in the digest input. The response still contains only
the summary. Incomplete engagement coverage still yields an unknown finding.

`bun scripts/run-bun-tests.ts --integration apps/api/tests/client-archive-ui.integration.ts`
passed against disposable PostgreSQL after the fix (7.41 s). The old review
returned HTTP 409 with `generation.stale`. A fresh review succeeded. Moving to
dual-key pending rejected a new request using the prior digest, while replay
and recovery returned the original receipt. There was one offboarding record
and no lifecycle event at that point.

Refresh readiness after upgrading before submitting any new review. Existing
receipts remain immutable. No schema change, authority expansion or automatic
archival. External access disposition still requires provider evidence.

## 2026-12-21 — Large task and legal hold reviews

Starting from ee49a570, the existing client archive integration passed. The
extended PostgreSQL 18.6 fixture returned 10,000 tasks and then reproduced
a null count at 10,002 on the original build.

Commercial readiness now reads narrow, ordered pages from the practice task
facade and the legal hold query inside the assessment transaction. It checks
engagement coverage on every page. Previously supported sets retain the
ordered array in the digest input. Larger sets contribute their count and
SHA-256 over newline-delimited JSON facts. No titles or reasons are selected.
No schema, HTTP contract, grant, receipt or archival rule changed.

The disposable fixture covers 10,002 active tasks and 10,002 unreleased
legal holds, a repeated assessment, an open/in-progress change and a hold
replacement on the final page. Both stale submissions returned 409
`generation.stale`. Revocation withheld the corresponding counts. The
original receipt remained recoverable after archival.

Local Bun 1.5.0 checks passed:

- `bun --bun run build:server` and `bun scripts/run-bun-tests.ts --integration apps/api/tests/client-archive-ui.integration.ts` (1 passed).
- `bun --bun run test:ui --include=apps/ui/src/app/features/clients/client-offboarding-readiness.spec.ts` (29 passed).
- `bun --bun run lint`, `bun --bun run verify:affected` (both Angular builds, type checks and 611 tests), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts`.

No interactive UI or provider test. Existing transaction timeouts still apply.
Document requests, archive evidence and finance retain separate population
limits. Reverting this change restores unknown results for oversized task
and hold sets. Refresh readiness before a new submission after rollback.

## 2026-12-21 — Large archive reviews

Starting at 5f69a52b, the reporting facade reads 500 archives per page with
the latest manifest, ordered entries and review. Commercial readiness checks
engagement coverage for every row and counts only archives without a verified
local review. The digest includes both verified and outstanding archive facts.
Task and legal hold reads now use the same page size. The original ordered
arrays remain the digest input through 10,000 rows in each category.

The initial local archive suite timed out at 240 seconds before the new
assertions. With the same timeout and a fresh server build, the extended
PostgreSQL 18.6 suite passed. After freeze and isolated restore it evaluated
one independently verified archive plus 10,001 synthetic unresolved archives.
A repeated assessment returned the same digest. Changing the last archive
from OPEN to BUILT changed the digest and left 10,001 outstanding.

Local Bun 1.5.0 checks passed:

- `bun --bun run build:server` followed by `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-release-archive-ui.integration.ts apps/api/tests/client-archive-ui.integration.ts` (both passed).
- `bun --bun run lint`, `bun --bun run verify:affected` (both Angular builds, type checks and 611 tests), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts`.

No schema, contract, archival command, UI or provider change. No interactive
browser test. Existing transaction timeouts and individual manifest sizes
still constrain workloads. Reverting restores the prior archive limit.
External custody and access disposition require separate evidence.

## 2026-12-21 — Large document request reviews

At bd58b249 the original client archive and fee payments suites passed.
The expanded client fixture reproduced an unknown count at 10,001 unresolved
retained requests. After synchronizing with dc031fe3, the same fixture
counted 10,001, refused a stale review, omitted objectives and ignored a
new accepted request. Reference `PracticeCrmService.OffboardingReadiness.cs`
lines 177–183 excludes accepted and closed requests without a count cutoff.

Commercial readiness processes retained rows followed by native publications
in ID order. Each reader starts with its own cursor. Each native page checks
the corresponding range of conversation revisions, including gaps and the
final tail. Overlapping unresolved IDs invalidate the count. Engagement
coverage and publication access remain required. Authorization is rechecked
by engagement before responding. The original digest uses the same ordered
facts through 10,000 combined rows. Above that threshold the assessment
hashes every fact in order and returns only the count and normal review digest.

The fee payments fixture reads one native publication per page through the
empty tail, excludes proposals, checks a follow-up and reply at revision 2,
and withholds access from an unauthorized actor. A rolled-back fixture
checks mixed sources, missing engagement coverage and a cross-source duplicate.
The volume fixture uses retained requests. No high-volume native tenant,
interactive browser session, production workload or external access was tested.

Local Bun 1.5.0 and disposable PostgreSQL 18.6 checks passed:

- `bun --bun run build:server` then `bun scripts/run-bun-tests.ts --integration apps/api/tests/client-archive-ui.integration.ts apps/api/tests/fee-payments-ui.integration.ts apps/api/tests/audit-release-archive-ui.integration.ts` (three passed).
- `bun --bun run lint`, `bun --bun run verify:affected` (both Angular builds, type checks and 611 tests), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts`.

No schema or HTTP contract changes. Existing transaction timeouts apply.
Rollback restores the prior limit. Refresh before submitting a new review.

## 2026-12-21 — Large unposted invoice reviews

At 65091cf9 the original billing integration passed. The expanded fixture
reproduced UNKNOWN at 10,001 invoices. Reference
`PracticeCrmService.OffboardingReadiness.cs` lines 47–48 and 197–204 count
all draft, review-required and approved invoices for the firm's client
accounts. This supersedes the earlier 10,001-row expectation in
[the December 20 evidence](offboarding-invoice-review-2026-12-20.md).

Practice retains the firm-wide billing check, scoped account selection and
status filter. The shared review helper reads 500 rows per page and retains
the previous ordered facts through 10,000. Larger sets hash each ID,
revision string and status. No monetary calculation changes. Commercial
reviews still check engagement coverage for every task, request, hold and
archive. No database, HTTP contract or external provider changes.

The disposable billing fixture counted 10,000 and 10,001 invoices and
omitted invoice IDs from the assessment. Submitting the last synthetic draft
for review changed the digest while the sections stayed identical. A fresh
request with the old digest returned 409 and the earlier committed receipt
remained recoverable. Unit tests check the exact inline boundary, identical
hashes across different source splits, and rejection of incomplete coverage.

Local Bun 1.5.0 and PostgreSQL 18.6 checks passed:

- `bun test packages/server/tests/review-facts.test.ts` (three passed).
- `bun --bun run build:server` then `bun scripts/run-bun-tests.ts --integration apps/api/tests/billing-fee-invoices-ui.integration.ts apps/api/tests/client-archive-ui.integration.ts apps/api/tests/audit-release-archive-ui.integration.ts apps/api/tests/fee-payments-ui.integration.ts` (four passed).
- `bun --bun run lint`, `bun --bun run verify:affected` (both Angular builds, type checks and 614 tests), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts`.

No interactive browser or production volume testing. Transaction timeouts,
posted receivables, receipt reconciliation and approved-time limits remain.
Rollback restores the earlier unposted threshold. Refresh before a new review.

## 2026-12-21 — Finance population limits

The checklist previously treated the remaining finance limits as possible
gaps. At AuditSphereJS 5608d63c the limits match the reference. The local
reference files matched the GitHub blob IDs at nirzaf/AuditSphere
`1f452b1068fc9efd1fe51c02a2d6eb97b07c2941` under
`src/AuditSphereOps.Application/Practice/`. See
`PracticeCrmService.OffboardingReadiness.cs` lines 185–211,
`PracticeCrmService.OffboardingFinancialCoverage.cs` lines 13–15 and 27–121,
and `FirmReceivablesAgingQuery.cs` lines 42–43 and 80–110.

The AC-05 integration now exercises the practice finance facade at a fixed
2026-12-12 cutoff in repeatable-read snapshots on disposable PostgreSQL 18.6.
The synthetic USD client shares a firm with an active QAR client.

| Population | At the limit | One row over |
| --- | --- | --- |
| 10,000 posted invoices | USD 10000.01 outstanding | Ageing unavailable, 5,000 receipts still assessed |
| 50,000 terms revisions | Rejected revisions leave balances intact | Terms history refusal, receipts still assessed |
| 5,000 receipts | USD 5000.005 unapplied before allocations | Receipt total and facts withheld, one draft still visible |
| 20,000 allocations and 20,000 rejected reversals | USD 4998.005 unapplied | Each excess independently identifies the relevant history limit and withholds the count |

Revoking finance authority withheld the entire finance assessment. No
runtime, schema, API, money rule or approved-time limit changed. No live
provider, production load or interactive browser verification.

Local Bun 1.5.0 checks passed:

- `bun scripts/run-bun-tests.ts --integration apps/api/tests/billing-fee-invoices-ui.integration.ts` (one passed, final fixture 32.59s).
- `bun --bun run verify:affected` (both Angular builds, type checks and 614 unit tests), `bun --bun run contracts:check`, `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts`.
- `bun --bun run lint` and `bun --bun tsc -p tsconfig.tests.json --noEmit` repeated after extending the history fixtures.
