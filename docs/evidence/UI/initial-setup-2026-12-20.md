# Initial administrator setup · SEC-02 and AC-46

Baseline bfc7ce20 plus this change. Bun 1.5.0, the built Angular UI, Chromium, Fastify, a local Microsoft identity simulator and disposable PostgreSQL 18.6. No live credentials or tenant operations.

## Findings and changes

The setup identity does not yet have a staff session. On the baseline, Chromium observed a staff session request on entry and another on focus in addition to the setup request. The staff endpoint returns 401 for a setup-only identity. The shell now leaves session reads to the setup page on that route. Outside setup the normal guards and workspace session checks still run.

Three form regressions failed before the fix. The page accepted contradictory eligibility flags, allowed more input during submission and kept the form editable after an unknown outcome. The page now refuses inconsistent status, clears the proof and review together, disables input while pending, and requires fresh review after a definite refusal. An uncertain outcome leaves the form disabled and advises a fresh sign-in.

## Local verification

```sh
bun --bun run build:server
bun --bun node_modules/@angular/cli/bin/ng.js build ui
bun --bun run test:ui --include=apps/ui/src/app/features/admin/bootstrap.spec.ts --include=apps/ui/src/app/app.spec.ts --include=apps/ui/src/app/app-navigation.spec.ts
RUN_SETUP_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/m365-installation-bootstrap.integration.ts
```

- 31 focused Angular tests passed, including timer and focus checks and resumption outside setup.
- The browser-enabled installation test passed in 34.92 seconds. At 390 × 844, Chromium rendered the eligible form with a masked field, kept submission unavailable with review alone and displayed the setup sign-in destination. After the API driver established the administrator, the closed screen had no proof input and linked to a fresh sign-in for the tenant connection. Both screens fit the viewport, requested only the setup session and produced no failed API responses or page errors.
- The integration driver performed the write and verified one firm-wide grant, a consumed setup session, a fresh sign-in receipt and refusal of repeat binding. The browser did not enter a proof, submit the form or follow the sign-in links. The browser branch is opt-in and requires Chromium. CI retains the ordinary integration test.

No schema, server policy or contract change. Revert the shell and form changes with their tests and evidence to roll back. No live Entra authentication, consent, Graph access, site permissions or D08 operating targets were verified.
