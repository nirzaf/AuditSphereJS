# AC-03 — letter amendment and commencement terms gate (2026-12-19)

## What changed

- `prisma/schema.prisma`: `CommercialDocument.supersedesDocumentId` (self relation) and `amendmentReason`; unique `CommercialDocument_supersedes_key` makes the letter chain linear (one successor per document).
- `prisma/migrations/202612190004_engagement_letter_amendments/migration.sql`: adds the columns, FK and a check (both amendment fields together, reason 10–2000 chars, no self-link). It replaces `CommercialDocument_quotation_kind_key` with partial uniques so non-letter documents stay one-per-quotation and an engagement letter has one root version; amendments add linked versions for the same quotation.
- `packages/server/src/modules/commercial/commercial-documents-ui.ts`: new `amendEngagementLetter` and `POST /api/ui/proposals/:id/documents/:documentId/amendment`. Only a firm-wide Partner can amend a currently accepted letter; the new immutable version re-renders the template with changed `scope`/`deliverables`/`timeline`/`exclusions`/`dependencies` plus an `Amendment to agreed terms` section, links to the superseded letter, and needs its own authorization, dispatch and client acceptance. `generateEngagementLetter` now returns the newest letter for the quotation if one exists.
- `packages/server/src/modules/commercial/engagement-letter-terms-ui.ts`: `engagementLetterTermsState` (accepted / not-accepted / absent for the engagement's exact commercial scope); `hasAcceptedTermsForFeeAgreement` now judges only the newest linked letter rather than requiring exactly one letter per quotation; `hasCurrentLetterAcceptance` accepts a read client.
- `packages/server/src/modules/commercial/{onboarding-readiness,engagement-lifecycle-ui,activation-evidence}.ts`: current-letter lookups consistently ordered newest-first (`createdAt desc, id desc`).
- `packages/server/src/modules/commercial/workspace-ui-controller.ts`: amendment route; `public.ts` exports `engagementLetterTermsState`.
- `packages/server/src/modules/governance/lifecycle.ts`: `START_FIELDWORK` now evaluates `engagementLetterTermsState`. Unaccepted current terms fail with `CLIENT_ACCEPTANCE_STALE` (an existing lifecycle gate code; contracts were not edited). If no letter exists the gate also fails when the engagement has an activation or a linked fee agreement. A directly seeded PORTAL_ACTIVE_PLANNING engagement with no commercial basis at all (the lifecycle fixture) is left to its legacy planning preconditions — that is the deliberate compatibility limit.
- `apps/api/tests/engagement-letter-terms-ui.integration.ts`: AC-03 coverage for a materially amended letter and the commencement block. Amends after v1 signed acceptance; asserts v2 link/sha/reason, v1 bytes and all evidence unchanged, zero v2 acceptance, read model GENERATED, readiness TERMS_UNACCEPTED, `hasAcceptedTermsForFeeAgreement` false, advance state AWAITING_ENGAGEMENT_TERMS_ACCEPTANCE, and START_FIELDWORK gate unmet `CLIENT_ACCEPTANCE_STALE`; then new authorization, dispatch, EMAIL acceptance and asserts ISSUED / accepted terms / gate cleared / v1 acceptance remains.

## Verification (2026-12-19)

| Command | Result |
|---|---|
| `bun --bun run build:server` | pass |
| `bun scripts/run-bun-tests.ts --integration apps/api/tests/engagement-letter-terms-ui.integration.ts` | 1 pass / 0 fail |
| `bun scripts/run-bun-tests.ts --integration tests/lifecycle.integration.ts` | 1 pass / 0 fail |
| `bun scripts/run-bun-tests.ts --integration apps/api/tests/acceptance-commercial-planning-ui.integration.ts` | 1 pass / 0 fail |
| `bun scripts/run-bun-tests.ts --integration apps/api/tests/engagement-letter-ui.integration.ts` | 1 pass / 0 fail |
| `bun --bun run boundaries` | pass |
| `bunx --bun eslint <changed source/test files>` | pass |

## Limits / risks

- No new lifecycle gate code was added to `packages/contracts` (outside the write scope): `START_FIELDWORK` uses the existing `CLIENT_ACCEPTANCE_STALE` code. The message names the engagement letter terms explicitly.
- The commencement gate is evidence-based: an engagement with no commercial basis at all (no letter, activation or linked fee agreement) is treated as the legacy lifecycle fixture and is not blocked by this new predicate. A real activated engagement always has an activation/fee agreement, so unaccepted or amended terms block it.
- The amendment changes scope/deliverables/timeline/exclusions/dependencies. Fee/period changes still go through a new proposal revision and offer acceptance (AC-02); no fee change is offered in this slice.
- The amended-letter acceptance in the new test uses the existing EMAIL channel; the signed-PDF path was already proven for v1. No UI control for amendment was added (not in the AC-03 server scope).
- Prisma schema cannot represent the two partial unique indexes created in the migration; they are migration-only invariants (migration parity tooling could report them).
- No shared traceability/status registers updated (lead integrates).
