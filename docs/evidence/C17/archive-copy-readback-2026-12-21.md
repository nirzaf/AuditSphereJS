# AC-34 · Secondary archive observation and source checks

Base `5226c8da` on main. Bun 1.5.0, PostgreSQL 18.6 in disposable containers,
synthetic records and automated Chromium. The baseline archive copy suite passed.
An expanded fixture then stored an operation with `OBSERVED` and a plausible
digest but no file or permission receipts. The archive and workflow both
reported success, and the exact evidence and plan GETs both returned 200.

## Result

Reporting now distinguishes requests from provider results. Archive and
workflow summaries show `BLOCKED_EXTERNAL` for an unsupported result. Authorized
evidence and plan GETs return 409 `archive.copy-result-unverified`. The original
operation remains intact. The test also covers a status alone and a digest alone.
A real observation still requires an implementation that verifies the remote
files and permissions. No tenant, mailbox, retention label or production data
was accessed.

Plan creation and verification use the same derivation for the profile, release,
artifact and checkpoint. A checkpoint uses the original reviewed manifest, so a
later rebuild does not silently change a valid historical plan. The workspace
must match the primary workspace for this firm and client. A stale plan requires
a new request, including when a workspace was added later. The exact evidence
of an ordinary blocked request remains readable after a destination change.

## Verification

`RUN_ARCHIVE_COPY_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/admin-m365-pbc-records-copies-ui.integration.ts`
passed in 25.55 s with the pinned Node 26.15.0 Playwright fallback configured.
The signed-in reviewer opened the original two-file plan after a rebuild.
A second Chromium session saw the affected operation ID, blocked state and
missing-receipt warning. HTTP checks rejected substituted profile IDs and
versions, artifact and checkpoint IDs, an unrelated workspace and a missing
workspace. The read-only harness rejected unexpected requests and page errors.
Type checking initially found TS7022 in the new fixture. Its result now has an
explicit ID type.

No schema or contract change. If rolling back, suspend reliance on secondary
copy status until the checks are restored. Keep all records for reconciliation.
Live SharePoint upload, permission read-back and retention remain open.
