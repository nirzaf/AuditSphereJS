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
