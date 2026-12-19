# AC-13 and AC-14 HTTP intake evidence (2026-12-19, task-7)

Scope: `apps/api/tests/period-intake-ui.integration.ts` only (test file; no production code, schema, migration, contract or traceability-register change).
The single C09 suite is now tagged `[AC-13] [AC-14] [AC-15] [AC-44]`; the existing `[AC-15]` / `[AC-44]` evidence and behaviour are unchanged.

## Added assertions

- **AC-13 (refusals through the upload interface):** on an isolated listener, five HTTP `POST /api/ui/engagements/:id/tb-intake/preview` uploads return `canImport:false` with the exact actionable message: wrong-client period (`No reporting period WRONG-CLIENT exists for this client.`), closed period (`Period CLOSED-2023 is closed.`), currency (`Period 2026 currency does not match the source.`), multi-entity (`Period 2026 must contain exactly one legal entity.`), unbalanced (`Period 2026 does not balance (net 0.01).`). No row was added to `PeriodDataset`, `PeriodSourceDecision` or `BackgroundOperation`, and the wrong-client case proves a period with that code exists for another client but is not usable by this client.
- **AC-13 (original-file lineage):** accepted source keeps `sourceFileSha256` equal to SHA-256 of the uploaded bytes, 64-hex `rawFileSha256Hex` / `normalizedDatasetDigest` exposed by `GET /api/ui/datasets/:id/source`, and rows at the original file `sourceLine` 2 and 3. Validation leaves hashes, amounts and source lines unchanged.
- **AC-14 (repeat / duplicate):** a fresh preview after import resolves both existing datasets and a repeat `import` returns the same result with no new source, row, audit seal or population; the same content re-exported with another column order (different raw hash, same normalized digest) previews clean but `import` is refused with `400 import.duplicate` and leaves the population at 2 datasets / 4 rows.
- **AC-14 (atomic acceptance, replacement):** a new period `AC14-2030` receives source A via preview -> import -> `validatePendingPeriods()` -> independent acceptance; source B is then uploaded, validated and its acceptance review still shows source A as `selected` (prior source stays authoritative, `receipt` empty). Only after accepting B at the next generation does `selected` move to B, generation increases and the old decision stays immutable (update/delete rejected). First acceptance receipt is read as an accepted decision; the second acceptance read reports the retained receipt.
- **AC-14 (worker):** the existing and new checks call `validatePendingPeriods()` and assert `Accepted` operation state; the new slice asserts exactly one validation per newly sealed source.

## Commands and results

- `./node_modules/.bin/tsc -p tsconfig.tests.json --noEmit` -> exit 0.
- `bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts` -> `1 pass`, `0 fail`, 108.91 s (run after the final state; output tail in `/tmp/period-intake-ac13-ac14.log`).

## Test harness notes / risks

- The added uploads use their own `listen()` instances. The main listener's `uploads` budget is 20 per minute and adding five previews to it produced a 429 in an intermediate run.
- `ClientReportingPeriod` rows cannot be deleted (PostgreSQL `23514 ClientReportingPeriod rows cannot be deleted`); the new `WRONG-CLIENT` (foreign client) and `CLOSED-2023` periods, plus `AC14-2030` and its two datasets, remain for the rest of the suite. No later assertion enumerates reporting periods or counts datasets after the new slice.
- The slice creates temporary `RoleGrant` rows (client-wide `FIELDWORK_WRITE` for the preparer and engagement-scoped `ENGAGEMENT_READ`/`FIELDWORK_FINALIZE` for the reviewer) and revokes them in a `finally`; `createReportingPeriod` needs a client-wide (engagementId null) write grant, which is why the grant is not engagement-scoped.
- The AC-14 period is created directly through `db.clientReportingPeriod.create` (like the AC-13 fixtures); the HTTP `POST /accounting/clients/:id/periods` route is already exercised by the earlier AC-15 part of the same suite.

## Remaining gaps (not claimed)

- Crash-before-seal transaction isolation is still covered only by `tests/period-source-acceptance.integration.ts` (DB-level, existing AC-14). No HTTP hook can abort `importPeriod` mid-transaction without new production code; no such hook was added.
- The legacy single-file trial balance upload (`FieldworkController` `/api/engagements/:engagementId/imports` -> `service.upload` -> `parser.ts`, columns `code,name,current,prior`) has no currency/entity/period concept and was not touched. That remains the AC-13 decision question (retire the path or add validation + schema); it is not claimed as closed here.
- `docs/parity/traceability/*` was not edited; the lead must regenerate the register/status notes. The added tags claim AC-13 and AC-14 only for what the new assertions show.
- No external provider or unresolved owner decision was used to claim acceptance.
