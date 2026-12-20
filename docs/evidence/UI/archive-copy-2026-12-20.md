# AC-34 — reviewing a historical archive copy

On main at 93d3c8af plus this change, an archive reviewer can inspect a copy made from an earlier reviewed manifest. The screen distinguishes that manifest from the latest archive. Plans and results must match the selected operation, archive, manifest version and digest, and destination revision. The response must belong to the signed-in firm and engagement. A result must also match the evidence client.

Before the fix the component accepted a mismatched plan. The new regression failed before the change. At 390 pixels wide the permissions digest also extended beyond its panel. The copy panel now wraps long values without shortening the digest. The isolated browser fixture needed both portfolio and workspace controllers to serve the navigation requests. The final run retained the failed-response checks.

## Local reproduction

Bun 1.5.0, Angular production UI, disposable PostgreSQL 18.6 and synthetic staff sessions. Run from the repository root with Chromium installed.

```sh
bun --bun run build:server
bun --bun node_modules/@angular/cli/bin/ng.js build ui
bun --bun run test:ui --include=apps/ui/src/app/features/audit/records.spec.ts --include=apps/ui/src/app/features/audit/archive-record.spec.ts
RUN_ARCHIVE_COPY_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/admin-m365-pbc-records-copies-ui.integration.ts
bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-release-archive-ui.integration.ts
```

- 67 focused Angular tests passed, including rejection of mismatched readbacks.
- AC-34 passed in 23.56 seconds. Chromium opened the reviewer route, read operation evidence and then the two-file plan at 390 × 844. It showed the original digest, the manifest difference, the complete permissions digest and the external block. No page error, failed API response, external request, write or horizontal page overflow was observed. The API suite also rejected a reviewer target change and incomplete plans and accepted the 1,000-file boundary.
- Release and archive integration passed in 32.26 seconds, including scoped handoff, build and review replay, self-review denial, export and isolated restore.

The browser step is opt-in. Ordinary integration runs exercise the API checks. No live SharePoint transfer, permission readback, Purview retention, independent custody or production recovery was verified. AC-34 remains partial. No schema, provider configuration or API changes. Rollback consists of reverting the UI and its associated tests and evidence.
