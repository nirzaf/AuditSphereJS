# T093 — Engagement-specific procedures

## 2026-12-21 — Staff additions

Base f77478ce on main. Existing fieldwork service and Angular audit plan. No dependency changes.

The editor records the audit area, procedure code, due phase, assertion, instruction and reason. Each addition belongs to the current engagement adoption. The workprogram editor opens the new paper and shows the recorded assertion and reason. Risk assignments remain a separate reviewed action. The source template stays unchanged.

## Files and contracts

- `prisma/schema.prisma` and `prisma/migrations/202612210005_custom_procedure_context/migration.sql` add two nullable columns with a paired context constraint. No backfill. The existing immutable procedure row owns the instruction (title), actor, time and new context.
- `packages/server/src/modules/fieldwork/workprogram-service.ts` and its README document the optional addition object on the existing command and the new staff read fields. Both request formats require planning or fieldwork execution. Editor requests include the adoption identity and procedure count under the engagement lock. A new procedure ID changes the existing plan digest. The adoption template version does not change.
- `apps/ui/src/app/features/audit/custom-procedure.ts`, `workprogram-editor.ts` and `workprogram-editor.spec.ts` handle creation, navigation protection and uncertain receipts.
- `apps/api/tests/audit-workprogram-catalogue-ui.integration.ts`, `tests/canonical-state-derivation.integration.ts`, `scripts/parity/plan-renewal.live.ts` and the T093 recipe in `scripts/verify-task.ts` cover persistence and the staff journey.

## Executed verification

Bun 1.5.0 on macOS with isolated PostgreSQL 18.6.

- `bun --bun run migration:rehearse` passed 108 to 321 migrations, replay, role provisioning and both synthetic firm restores.
- `bun --bun run verify:affected` passed production builds, types, boundaries and 599 tests. `bun --bun run lint` passed.
- `bun --bun run test:ui` passed 2,640 tests in 261 files including a mismatched receipt and a repeated click. Two DOM scrollTo warnings.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed 17 automated Chromium journeys and all 11 states in 67.97s on pinned Node 26.15.0. The first run identified the previous fixed nine-procedure expectation. The augmented fixture now requires ten reviewed planning steps and 123 procedures ready for submission. The separate period and amendment journeys retain nine. Playwright emitted loader and colour warnings.

## Acceptance and limits

- AC1. Chromium created ADHOC-LICENCE-01 and reloaded the recorded instruction, assertion and reason. The database recorded submission and independent review. The lifecycle reached the summary review memorandum and archive lock. No separate itemized SRM count was asserted.
- AC2. After workprogram approval both the old and new request formats refused a late addition and the row count stayed unchanged. No new reopening policy.
- AC3. All 165 original procedures remained alongside the addition at ordinal 166. The API rejected an outsider, empty assertion, short reason, wrong adoption and stale count. Simultaneous requests returned one 200 and one 409 with one audit event.

An existing procedure definition remains immutable. The form supports editing until confirmation. Risk links use the separate reviewed action. Legacy requests do not supply the additional context. No professional decisions are implied. Apply the additive migration before rollout. Revert application code first if necessary and keep committed procedures and columns. No production operations.

Final rerun of `bun --bun run verify:task -- T093` passed server build, contract checks and both PostgreSQL suites. `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` also passed the original nine-step planning fixture and all 11 states in 14.24s.

## 2026-12-21 — Partner approval release checklist

[Shard 6 on 683a26bc](https://github.com/nirzaf/AuditSphereJS/actions/runs/50736995464/job/156565919661) failed AC-30/35. The local `bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-deliverables-early-lock-amendments-ui.integration.ts` reproduced 409 instead of 200 at line 318. The initial phase restriction had also excluded an existing release checklist step due after signing.

The fieldwork service now permits POST_SIGNING_BEFORE_RELEASE during PARTNER_APPROVAL. The original success check remains. The same suite now attempts all three earlier phases with the same procedure code first, requiring three conflicts and then one successful release addition. The workprogram task recipe includes this suite. No schema, UI, role or dependency changes.

Bun 1.5.0 and isolated PostgreSQL 18.6. `bun --bun run verify:task -- T093` passed compilation, contracts and all three suites including AC-30/35 (8.49s). `bun --bun run lint` and `bun --bun run verify:affected` passed both production builds, types, boundaries and 599 tests. `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed 17 Chromium journeys and all 11 states in 56.52s with Node 26.15.0 and the existing loader and colour warnings. No change to late return policy.

## 2026-12-21 — M2-05 published firm procedure links

Base 34f71b35. Fieldwork's workprogram service and UI controller reuse the controlled catalogue read inside the addition transaction. The Angular custom procedure and paper editor support explicit source review and a separate engagement instruction. Existing unlinked steps still work. The fixture uses a synthetic policy, separate preparer and publisher, and one fictional permit procedure.

Apply `202612210006_firm_procedure_reference` before the application. It adds nullable reference fields, a composite foreign key and an insert guard. No new library table grants. If reverting application behavior, retain the migration and historical references. Do not copy library wording into audit events or remove adopted work.

- `bun --bun run migration:rehearse` passed the PostgreSQL 18.6 upgrade from 108 to 322 migrations, replay, role checks and isolated restore for two synthetic firms.
- `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed all 11 states. The new addition retained all 165 standard rows. The API refused draft, unreviewed, wrong row, wrong digest, wrong page and unauthorized links. Direct inserts failed on a wrong page and after revocation. The instruction remained readable after revocation, without the protected text.
- `bun --bun run test:ui` passed 2,649 tests in 261 files. The preview test covers a digest mismatch, authorized read, hide and denied reopen.
- `bun --bun run verify:task -- T093` passed contract and OpenAPI checks and three PostgreSQL suites covering adoption, independent review, tailoring and release. `bun --bun run lint` and `bun --bun run verify:affected` passed boundaries, types, both production builds and 599 Bun tests.
- With Bun 1.5.0 and the Playwright Node 26.15.0 fallback, `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed 17 local Chromium journeys and the lifecycle in 84.26s. The first run timed out on the exact label despite the visible option. The rerun used the combobox role and exact accessible name. It required review before saving and verified that the source was hidden by default, displayed on request and hidden again.

M2-05 remains partial. This verifies individual references, not whole template adoption, industry variations or live tenant access. No deployment or external provider was used.

### 2026-12-21 — M2-05 complete firm templates

Base 292f82f120d0a4822fd11ec147fa1e9d8dd17f92, synchronized with 68150d41 before final tests. Source 1f452b1068fc9efd1fe51c02a2d6eb97b07c2941 checks an exact published version, complete ordered procedure set and existing adoption in `AuditProgramService.AdoptAsync`. The independent firm catalogue uses separate LOCAL identifiers and access rules. Revision 2.3 requires retaining the 165 standard procedures. Accordingly, an eligible planning reviewer or approver can apply an entire published firm template as additional steps, preserving the original adoption. This does not establish equivalence of proprietary content.

The workprogram editor opens `firm-template.ts` on demand. The reviewer supplies the area, timing, assertion and engagement instruction for every published row, records the reason and confirms review. The UI keeps entries while moving between rows, resets confirmation when edited and requires a fresh read after an uncertain receipt. No autosave for unsubmitted template entries. Library wording is viewed separately and is never used as the default instruction.

The existing staff POST `workprogram/adopt` accepts the additional reviewed `firmTemplate` form. Under the engagement lock, `workprogram-service.ts` checks membership, authority, state, adoption, count, standard baseline, version, content digest, ordering and each section page. The transaction inserts all steps and one event. A version with existing references in that adoption is refused to avoid duplicates. The existing plan digest, risk links, applicability and independent review gates apply. No new migration, public OpenAPI route, package, or library database privilege. Roll back the command and UI together, retaining previously saved references.

- Disposable PostgreSQL and synthetic manifests, Bun 1.5.0. `bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed before (40.59s) and after (45.61s). A 102-row template spanning two sections and three pages produced exactly one successful concurrent request and a conflict. The test checked the changed plan digest, retained row pins, event, all 11 lifecycle states, denied roles, draft, incomplete, reordered, duplicate, stale and revoked access. The read after revocation retained the instruction without revealing source wording.
- `bun --bun run verify:task -- T093` passed the compiled server, contracts, OpenAPI and adoption, editor and release suites (9.64s, 9.12s and 9.28s). The first build caught incompatible promise types for the two receipts. Returning the inferred union from the async editor command corrected it.
- `bun --bun run test:ui` passed 2,653 tests across 262 files after the new form test waited for Angular to settle before clicking. `bun --bun run lint`, `bun --bun run verify:affected` (types, both production builds and 611 tests), `bun scripts/parity/traceability.ts --check` and `bun scripts/verify-ci-workflow.ts` passed. No new endpoint identity or matrix count change.
- `RUN_PLAN_RENEWAL_BROWSER=1 bun scripts/run-bun-tests.ts --integration tests/canonical-state-derivation.integration.ts` passed with pinned Node 26.15.0 for Playwright, 19 automated Chromium journeys and all 11 states (75.40s). At 390 × 844 the two-section template retained navigation edits, required explicit review, applied both rows, reloaded and revealed the linked wording only on demand. No interactive or live tenant check. Industry mapping, proprietary source equivalence and tenant acceptance remain open.

## 2026-12-22 · Pending release fieldwork

Base `8e88f7e7`. T093, R048 and M4-08. The baseline procedure and schedule
intake suite passed. After correcting a test variable name, a disposable
engagement in DELIVERABLE_RELEASE without a verifiable authorization transition
accepted a new ad hoc revision with HTTP 200.

The fieldwork module now shares its assembly check across workprogram edits,
procedure wording, tailoring, evidence links, sample follow-up and schedule
capture and review. The locked commands check scope and authority first.
Tailoring and schedule commands compare existing receipts before checking the
window for new work. The guard keeps the existing rules in other stages.

`bun --bun run build:server` and
`bun scripts/run-bun-tests.ts --integration apps/api/tests/fieldwork-procedures-intake-ui.integration.ts`
passed. All six new actions returned HTTP 409 with `protected-state.denied`.
Three exact replays returned the original results. Evidence and sample
revision counts stayed unchanged. T093 now includes this suite.

No migration, API contract, historical data or provider change. Revert the
application change as one unit only with affected writes suspended. D02
exception handling and live external retention remain open.

`RUN_ARCHIVE_CLOCK_BROWSER=1 bun --bun run verify:task -- T093` passed all
four suites, including two automated Playwright checks of the partner
deadline. The six new refusal cases ran through the API.
`bun --bun run verify:task -- T131` passed six clock tests and four integration
suites, including archive restore. Lint, verify:affected (types, both Angular
builds and 631 tests), contracts:check, traceability and CI workflow checks
passed on Bun 1.5.0 with PostgreSQL 18.6 and the pinned Playwright fallback.
