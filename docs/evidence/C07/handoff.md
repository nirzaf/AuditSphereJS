# C07 · Partner activation · 2026-12-15

## Scope and status

In progress on AuditSphereJS main starting at 4f1511dff46f6ce4da1c79912edaf62fd49400ab. The read-only AuditSphere reference build uses 4e1a935b57a832d31ad7aec33c1f02dc49fd9c8c. Upstream 3dc784f4cbfd233b4c8bb28d7e7d13edc195a7d6 changes release verification only. The reference implementation is in EngagementActivationWorkspace, EngagementLifecycleService, DualKeyEvidence, WorkspaceQuery.Engagement and ClientPortalService. M1-05, M5-03, AC-04 and AC-05 remain subject to scenario review.

## Changes

- `prisma/schema.prisma` and `prisma/migrations/202612150019_engagement_activation/migration.sql` add guardable holds and immutable engagement activation receipts. A receipt records the before and after versions, input generation, actor, decision, request, commercial and letter identities. The migration creates no activation for existing engagements. `packages/server/scripts/provision-local-roles.ts` adds scoped privileges for receipt creation, hold reads and the three intent update columns. Regenerate the Prisma client, migrate, then reapply roles before using these endpoints.
- `packages/server/src/modules/governance/engagement-activation.ts` and `public.ts` implement Partner review, preview, execution, lookup and legacy activation. The command locks the firm, client and engagement, checks current authority, compares the reviewed basis and version, and writes the transition, receipt, audit event and eligible portal intent in one transaction. Recovery requires the actor, target and request hash. Approval in this implementation means a scoped APPROVER assignment with RISK_PARTNER_CLEAR and LIFECYCLE_COMMAND. Existing v1 lifecycle stages continue through their own commands. Rejected prospects and archived clients cannot use the new path.
- In `packages/server/src/modules/commercial` the evidence resolver `activation-evidence.ts`, `public.ts`, `quotation-evidence.ts` and `engagement-letter-terms-ui.ts` bind risk, agreement, exact offer, standing approvals, client response, signed terms and current allocations. `workspace-ui.ts` and `workspace-ui-controller.ts` expose the new behavior. An intent alone never grants access. The client projection rechecks clearance and any active portal membership. The direct source-compatible POST does not require a preview and uses the same business gates. Endpoints are on the source UI surface outside v1 OpenAPI.
- `apps/api/tests/fee-payments-ui.integration.ts` is now registered in `package.json` as well as CI. `scripts/parity/activation.live.ts`, `visual.config.ts` and `matrix.mjs` cover the live browser path and link the register. No new package or lockfile change.

## Measured checks

| Command or fixture | Result |
| --- | --- |
| `bun --bun run build:server`, `bun --bun run verify:affected` | Server and both Angular applications compiled. The first complete run passed 204 tests across 39 files. |
| `bun --bun run lint`, `bun --bun run contracts:check`, `bun scripts/verify-ci-workflow.mjs` | Passed, including import boundaries, pinned skills and runtime schema and OpenAPI comparison. |
| `bun --bun run test:e2e --workers=1` | 12 passed on the local static web build. Two live journeys skipped. Profit and Loss layout fixtures now handle the imports read and use a synthetic local token. |
| PostgreSQL 18.6, NestJS, Angular and Chromium | The initial HTTP run and expanded browser run passed in isolated WSL databases with temporary Testcontainers startup substitution and extended timeouts. A first browser assertion confused the receipt ID and decision ID. After correction the receipt showed its own ID and the retained evidence showed the decision ID. |
| `RUN_ACTIVATION_BROWSER=1` with `AUDITSPHERE_REFERENCE_BUILD=dist/parity-reference-4e1a935b/build/browser` and pinned Node 26.15.0 via `AUDITSPHERE_NODE_BIN` | The browser compared both Angular builds against one real API, reviewed the draft, dispatched two real simultaneous requests, lost the successful response deliberately, recovered the stored receipt, acknowledged it and read the retained activation. The surrounding test created the engagement using the reviewed API, assigned the first Partner, checked holds and stale review, confirmed only one transition and audit event, tested receipt immutability and revoked authority. A newer client generation withdrew portal readiness. |
| Live review PNG comparison | 390 px SHA-256 `8D42C2638555615133290F5B8E1F06817F4360F6499FCA7D7568400E6E2EB3BA`. 1440 px SHA-256 `994E870E02F55E9E33580073D795274BE73B785380062EB23A6AFC55A01E465E`. Both pairs identical on the first successful browser run. New fixture identifiers and times change hashes between runs. |

Reproduce the focused test after building with `bun scripts/run-bun-tests.mjs --integration apps/api/tests/fee-payments-ui.integration.ts`. The browser option above is opt-in and needs the independent Angular build. The test application registers staff sessions, sign-in, workspace and finance controllers. Shared navigation and workspace context were unavailable in both screenshots. This comparison covers the activation review under that condition. It does not establish visual parity for the rest of the shell or behavioral parity against a running .NET API.

## Limits

Source generations can exceed the target's existing integer engagement version. Activation fails closed at the target limit. Historical activation and hold migration, hold administration, annual workflow preparation, invitation delivery, release, balance billing, production role testing, backup and rollback rehearsals remain unverified. The source and target hash formats are local to their own services. Cross-runtime pending request recovery needs separate migration testing. No external invitation, release, publication or deployment was made.

## Follow-up verification on 2026-12-15

The standard runner first reported no Docker strategy on Windows. A temporary current-user Windows named pipe forwarded Testcontainers traffic to the existing WSL Docker engine through `docker system dial-stdio`. The verified WSL PostgreSQL 18.6 image was tagged locally for Testcontainers. The reaper was disabled for these commands and each test stopped its own container. A 45-second migration timeout interrupted the first native billing run. The Windows-only startup and migration allowances were increased in the affected suites. No Linux assertion or default CI deadline was relaxed.

| Command | Result |
| --- | --- |
| `bun --bun run db:typed-sql:check` | Exit 0. Generated against migrated PostgreSQL 18.6. Prisma changed index export order only. |
| `bun scripts/run-bun-tests.mjs --integration apps/api/tests/proposal-dispatch-ui.integration.ts` | Exit 0. One test passed in 187.25 seconds. Strict equality now includes null fee milestone and receipt references. |
| `bun --bun run verify:task -- T063` | Exit 0. The original commercial onboarding and billing gate tests both passed against isolated databases. |
| `bun scripts/run-bun-tests.mjs --integration apps/api/tests/fee-payments-ui.integration.ts` with the browser flags above | Exit 0. One integration test passed in 225.71 seconds including Chromium in 30.2 seconds. No bootstrap substitution. |
| `bun --bun run verify:affected`, `bun --bun run lint`, `bun --bun run contracts:check` | Each exited 0 after correcting the replay test's request ID type. Final count with C09 tests was 212 passed, 41 files and 81,505 assertions. |
| `bun scripts/verify-ci-workflow.mjs`, `bun scripts/verify-bun-install-policy.mjs`, `bun audit --audit-level=moderate` | Passed. 993 packages checked and one finding below the threshold. |
| Docker context copy with BuildKit | All six generated TypedSQL files copied and compared with the source. The full compatibility build stopped at the local disk reserve during browser installation. No image smoke or hosted rerun is claimed. |

**AC-04** used a QAR 20,000 agreement. The application refused reviewed and direct activation at QAR 9,999.99, then accepted the last QAR 0.01 and persisted one Partner activation. The active hold invalidated a previous review. Releasing it restored the same review context. Concurrent submissions returned the same committed receipt, which the browser recovered after a simulated transport failure. Both Angular builds produced the same review PNG at 390 px (`44755989865939F73C80FBE3C076CBB58996736C7ED773A456F018552CA1EAE6`) and 1440 px (`0BAAC38ADEF41EABBFAD7DF504710D5EAAE37739CD54924E780ABC9C64F8C0CA`).

**AC-05** is partial. A different finance reviewer approved a QAR 0.01 reversal. Current advance clearance and invitation readiness were withdrawn. Historical evidence remained intact. The same actor submitted simultaneous payment retries. Two independently authorized actors competing for the same receipt still require a separate scenario. This fixture changes the session user's assigned global role between billing and Partner steps, so it cannot establish full separation of all operational roles.

The source and target remote heads were checked again with `git ls-remote`. Neither had changed. The source checkout remained clean.

### AC-05 allocation race follow-up

The subsequent `bun scripts/run-bun-tests.mjs --integration apps/api/tests/billing-fee-invoices-ui.integration.ts` run passed in 149.22 seconds through Windows Testcontainers and WSL PostgreSQL 18.6. The disposable fixture had two finance users with separate grants and request IDs concurrently allocate the same available QAR 5. One succeeded and one returned `billing.over-allocation`. The winner's replay was identical. The database contained one allocation and one command receipt. After independent approval of the reversal, current applied value was zero and the original allocation still existed. The TypeScript test compilation also passed. This closes the missing race case noted above for the target fixture. The source runtime differential and production reconciliation remain open.

### Retained browser evidence

| Activation review width | Reference Angular build | Target Angular build |
| --- | --- | --- |
| 390 px | [Source](2026-12-15-activation/source-390.png) | [Target](2026-12-15-activation/target-390.png) |
| 1440 px | [Source](2026-12-15-activation/source-1440.png) | [Target](2026-12-15-activation/target-1440.png) |

The saved pairs match the AC-04 hashes above. Both pages used the same NestJS fixture, which supplied the activation endpoints but lacked the global context and navigation projections. These images cover the review with that fallback state. They do not establish parity for the populated shell or for the .NET backend.

### WF-03 · Onboarding readiness · 2026-12-15

The read-only reference is `ClientOnboardingReadinessQuery.cs` with `DualKeyEvidence.cs` and `EngagementRiskEvidence.cs`. The source and target heads remain those recorded above. The target has `main` and no `master` branch. The following evidence covers the current local implementation.

- `GET /api/ui/engagements/{id}/onboarding-readiness` is served by `commercial/workspace-ui-controller.ts` and `commercial/onboarding-readiness.ts`. The existing Angular page already requests this path. The controller sets no-store and checks the session after the query. The service requires staff with firm-wide commercial authority before and after a repeatable-read transaction. It rechecks an affirmative signature or activation permission before responding.
- The report shows the exact-period client offer, current Partner clearance, letter and separate accepted terms, advance and activation. `fee-agreements-ui.ts` supplies its existing read model inside the same snapshot. `engagement-letter-terms-ui.ts` checks the document, authorization, signatory dispatch, acceptance and applicable PDF verification. The governance public facade checks the actual activation predicates before a ready action is shown. A stale clearance or short allocation can coexist with a historical activation.
- The projection refuses ambiguous links, unsafe revision numbers and conditional clearance. A Partner review action is withheld for a protected lifecycle even if the business cards appear current. There is no new migration, public v1 contract, dependency or Angular component for this query.

| Check | Observed result |
| --- | --- |
| `bun scripts/run-bun-tests.mjs --integration apps/api/tests/fee-payments-ui.integration.ts` with the browser environment above | First attempt lost PostgreSQL with SQLSTATE 57P01. With a WSL client kept open until teardown, the next attempt passed in 191.54 seconds. Checked the unlinked agreement, recurring engagement without carried-forward evidence, assignment authority, the one-cent boundary, open hold, active receipt, reversal, later stale risk and withdrawal of firm authority. |
| `bun scripts/run-bun-tests.mjs --integration apps/api/tests/engagement-letter-terms-ui.integration.ts` | Passed in 110.39 seconds against disposable PostgreSQL 18.6. Verified foreign-firm and engagement-only access refusals, independent commercial and risk evidence, the missing seal, letter generation eligibility, unaccepted generated terms, unverified signed terms, and issued terms after exact PDF verification. |
| `scripts/parity/activation.live.ts` with Chromium | Passed in 23.6 seconds including the real readiness link to activation. Both production Angular builds used one NestJS API. Paired PNGs matched byte for byte. The initial [mobile](2026-12-15-readiness/readiness-target-390.png) and [desktop](2026-12-15-readiness/readiness-target-1440.png) element captures showed navigation over parts of the panel. The equality alone cannot establish unobstructed rendering. |

This verifies part of M1-03, M1-04 and M1-05. A material terms replacement without renewed consent, provider provisioning recovery under AC-06, a complete engagement workspace and a .NET runtime comparison are still open. Synthetic database fixtures do not establish external identity, storage, mail delivery or production acceptance.

### WF-03 · Unobstructed panel and portal membership follow-up

The repeated live fee payment command passed in 189.59 seconds with Chromium in 23.1 seconds. Both builds followed the readiness link into the real review. Readiness uses a 2,000 px tall viewport to keep the panel below sticky navigation. The test scrolls it to the center and verifies each heading by browser hit testing before capture. The activation review uses a 900 px tall viewport. The panel and review comparisons cover widths of 390 and 1440 CSS pixels. All pairs matched byte for byte. Both saved target panels were inspected after capture. These are within-run comparisons, since each run generates fresh dates and offer IDs.

| Surface | Angular reference | Angular target | SHA-256 of each file in the pair |
| --- | --- | --- | --- |
| Readiness 390 | [Source](2026-12-15-readiness-visible/readiness-source-390.png) | [Target](2026-12-15-readiness-visible/readiness-target-390.png) | `6E1A66754FDC0653924333E2D8038A8871852148DC85774D0C808BEC1FE91087` |
| Readiness 1440 | [Source](2026-12-15-readiness-visible/readiness-source-1440.png) | [Target](2026-12-15-readiness-visible/readiness-target-1440.png) | `F63E1706EEEC9A4C15303486087AE8BBD39805B0D3BDAF5FE53C79E6A675EDC3` |
| Activation 390 | [Source](2026-12-15-readiness-visible/source-390.png) | [Target](2026-12-15-readiness-visible/target-390.png) | `838B50FE452063FCCBCEFDDDDD736623CC22C25916DBF529A2551B17067A0EF5` |
| Activation 1440 | [Source](2026-12-15-readiness-visible/source-1440.png) | [Target](2026-12-15-readiness-visible/target-1440.png) | `4DFC11DB21EFCA3F81C20600047E8F69E08CE06E25E84EC37907B1B8BE4C3C3E` |

In `commercial/activation-evidence.ts` the target maps the source client grant to a live operational membership on the activated engagement. The test staged a portal principal with an existing grant in another year. A membership without advance clearance neither established access nor allowed an invitation or an upload. No credential was created. Clearance enabled the projection and upload gate. Release withdrew both. This uses synthetic membership records to check eligibility, with no external invitation or sign-in. The provider recovery scenario in AC-06 remains unverified.

`bun --bun run verify:affected` exited 0 with 212 tests across 41 files and 81,505 assertions, including server compilation, test compilation and the two Angular production builds. `bun --bun run lint` and `bun --bun run contracts:check` exited 0. The latter matched schemas and OpenAPI. The browser and integration tests above exercised the separately registered UI route.

## 2026-12-15 · Activation recovery on macOS

`RUN_ACTIVATION_BROWSER=1 bun scripts/run-bun-tests.mjs --integration apps/api/tests/fee-payments-ui.integration.ts` passed on the disposable PostgreSQL fixture with Chromium in 6.6 seconds and the complete integration in 35.91 seconds. The fixture serves browser traffic on a second Fastify listener sharing the same database, since combining both Angular builds and the API fixture exhausted the per-IP quota. Both listeners retain production rate policies. The first listener refactor returned an invalid URL and was corrected to read the bound port.

Initial comparisons caught premature responsive captures with inconsistent document heights and a hover state on the offboarding refresh button. The test now waits for responsive layout and moves the cursor away before offboarding capture. Existing heading hit tests and byte comparisons at 390 and 1440 pixels remain. The live status timestamp retains its previous mask. Both builds exercised the same target API. The run covered advance payment, hold and stale review refusal, concurrent submission and lost confirmation recovery, activation receipt, portal entitlement withdrawal and blocked offboarding acknowledgement. This is not an independent .NET backend comparison.

## 2026-12-18 · Annual renewal task-plan references

[Source annual preparation and exact revalidation](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Acceptance/AnnualEngagementPreparationWorkspace.cs) distinguish a reference from a current-year plan. The client preparation authority still gates the workspace. A previous engagement’s real task-plan receipts qualify current published, unarchived revisions of that template for its exact service route. The read is bounded to three revisions and three distinct historical schedule dates. Plans explicitly marked as simulated cannot supply annual references. Annual creation locks and revalidates the chosen revision; it keeps the reference only in the creation receipt.

The unchanged annual preparation suite and the expanded workflow template suite each passed against isolated PostgreSQL 18.6 through the authenticated Nest/Fastify endpoints. The workflow fixture applies a real reviewed plan, detects a second independently published revision, refuses a stale reviewed request, creates a still-blocked successor with no tasks, schedule or membership, and excludes the archived template without altering the prior receipt. A local PostgreSQL bootstrap was used in place of Docker container provisioning only. This does not verify a full annual engagement cycle, the production database role, live behavior, or a cross-runtime visual comparison.
