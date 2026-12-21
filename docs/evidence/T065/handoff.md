# T065 handoff — partner-authorized engagement letters

Status: `IN_REVIEW` (independent review pending). Letters are issued only by the lifecycle command with both keys recorded; the record pins the exact accepted proposal revision, fee and period and is immutable by database trigger (`EngagementLetterRecord`).

- AC1: letter generation is denied with either missing key (integration suites above).
- AC2: WRONG-TYPE TEMPLATE SELECTION REMAINS OPEN — the letter renders the statutory-audit wording only; statutory/internal/AUP template selection is not implemented yet.
- AC3: the letter cannot be silently regenerated (one record per engagement, immutability trigger proven in `tests/commercial-onboarding.integration.ts`).

Commands: `pnpm verify:task -- T065` (build:server + commercial-onboarding + billing-gates integration suites).

### 2026-12-20 · AC-03 successive amendments

Base `3b7565ce`. The existing engagement-letter integration passed in 21.75s. Extending the same fixture to inspect the second amendment reproduced a lost scope with the assertion “retain the accepted amended scope”. The old builder applied every patch to the original proposal.

The commercial service now reads the five editable fields of an already amended letter from the verified, generated DOCX. A missing optional section remains cleared. An unsupported layout blocks another amendment. No existing letter, signed PDF, acceptance record, fee or database schema changed.

- `bun test tests/letter-amendment-terms.test.ts` passed both tests, including missing or repeated sections, unsupported order, heading-like text, escaping and malformed bytes.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/engagement-letter-terms-ui.integration.ts` passed in 24.66s. The second amendment retained the first scope, escaped multiline dependencies, timeline and cleared exclusions. It changed only the requested deliverables. Repeating the same changes was refused. The previous document digest remained unchanged.
- `bun --bun run verify:task -- T065` passed commercial onboarding and billing gates. See [T088](../T088/handoff.md#2026-12-20--m2-07-successive-letter-amendments) for browser and approval evidence.

The fix preserves the latest accepted text going forward. Historical letters already issued with reverted text need independent comparison and a new authorized amendment if correction is necessary.

### 2026-12-21 · M2-07 commercial amendment workflow

Base `39561135`. The amendment command already existed. The commercial workspace stopped at acceptance. It now provides a comparison form only with an accepted current basis, firm-wide commercial Partner authority and satisfied generation prerequisites. The document ID and SHA-256 bind the command, and the review lists only changed terms. A cleared optional field is sent as an empty string. The shared command handler treats a missing, malformed or repeated document identity as an uncertain outcome and requires reconciliation. The API still owns all write checks. No database or permission changes.

- `bun scripts/run-bun-tests.ts --integration apps/api/tests/engagement-letter-terms-ui.integration.ts` passed before editing in 26.38s and after editing in 26.61s. The signed PDF pending response omitted editable terms. The accepted original and accepted amendment each supplied their own terms.
- `bun --bun run verify:task -- T065`, `bun --bun run contracts:check`, `bun --bun run lint` and `bun --bun run verify:affected` passed including OpenAPI, commercial onboarding, billing, both production builds, type checks and 598 backend tests.
- The first Chromium run found an edit that left a checked box with a disabled submit button. A reactive form control now resets synchronously. The final `bun --bun run test:ui` passed 2,612 tests in 259 files with two scrollTo emulator warnings. The regression includes no-op changes, blank required terms, blocked prerequisites, confirmation invalidation and uncertain command recovery.
- `RUN_PERIOD_PLAN_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/fee-payments-ui.integration.ts` passed in 180.78s using pinned Node for Playwright, PostgreSQL 18.6 and the production Angular build. Chromium approved the initial plan, opened Commercial documents, changed the scope and removed exclusions. It then created a deliverables-only amendment with the revised scope and empty exclusions still present. Both forms fit at 390 and 1280 px, reset confirmation after editing, posted only the intended fields and returned to Generated. The synthetic fixture recorded each fresh authorization, dispatch and acceptance via the existing HTTP commands. Chromium then downloaded the final letter, checked its digest and approved the revised plan. No live correspondence or provider action took place.

D03 framework and adoption decisions remain open. Historical issued letters are unchanged.
