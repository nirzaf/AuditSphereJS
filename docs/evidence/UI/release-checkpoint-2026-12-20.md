# Release candidate review and checkpoint evidence

Local verification on a4856d53 plus this change used Bun 1.5.0 and synthetic records. The release endpoint checks the supplied bytes against the candidate and stores the checkpoint within the transaction. The returned identifier identifies that checkpoint. The screen now explains that the release reference is audited. No signing credential is required for this field.

Four new assertions failed before the fix. A slow earlier file could replace a newer selection, the issue reference survived an identity change, preflight alone enabled Issue while the checkpoint was pending, and the response described a queued worker operation. The issue action now requires the displayed ready candidate, verified checkpoint, complete preflight and a known command outcome. Refresh clears both references and the file review. Authorization and issuance rules on the server are unchanged.

## Reproduction

```sh
bun --bun run build:server
bun --bun node_modules/@angular/cli/bin/ng.js build ui
bun --bun run test:ui --include=apps/ui/src/app/features/audit/records.spec.ts --include=apps/ui/src/app/features/audit/release-candidate-read.spec.ts
RUN_RELEASE_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/audit-completion-releases-bundles-ui.integration.ts
RUN_ARCHIVE_COPY_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/admin-m365-pbc-records-copies-ui.integration.ts
```

The browser options require installed Chromium. Browser requests are limited to local reads. The integration driver performs the checkpoint and issuance commands against the disposable database. Neither browser flow establishes live signing, provider delivery, SharePoint verification or legal acceptance. No migration or contract changes. Revert the UI, test fixture and evidence changes together to roll back.

## Observations

All 30 focused tests passed. The release integration passed in 41.16 seconds. Chromium rejected the wrong file, accepted the exact bytes, required the review checkbox and kept Issue unavailable despite preflight readiness. At 390 × 844 there was no page overflow. After the API recorded the checkpoint, refreshing displayed the verified state, cleared both references and assent, and required a fresh issue reference. The API suite rejected mismatched bytes and unapproved issuance, issued after approval, checked staff and portal downloads and denied cross-firm and unrelated portal access. The archive workflow passed again in 48.35 seconds with the shared browser fixture.
