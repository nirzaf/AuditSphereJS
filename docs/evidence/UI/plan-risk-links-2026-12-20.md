# M2-07 · Significant risk and procedure links

Baseline b5988948 plus this change. The audit plan now groups the authorized retained procedures by their current risk link. It shows the procedure code, title and status alongside the risk assertion, execution owner and Partner review status. A historical Partner clearance with an unavailable name no longer prints “null”. Neither an owner nor a procedure link is treated as reviewer approval.

Only applicable procedures on the displayed engagement are included. A mismatched engagement is refused before any procedure is displayed. Without the management view the plan indicates that links are unavailable, so an empty restricted response cannot be mistaken for an unlinked significant risk. A significant risk without an applicable link has a visible warning. An editable identified risk offers a link back to the existing fieldwork review process.

## Reproduction

Use Bun 1.5.0, the pinned Playwright Node fallback 26.15.0, Chromium and disposable PostgreSQL. The existing period intake fixture creates the retained procedure and both risks.

```sh
bun --bun run verify:task -- T087
bun --bun run test:ui --include=apps/ui/src/app/features/audit/plan.spec.ts
bun --bun run verify:affected
RUN_NATIVE_PROCEDURE_RISK_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/period-intake-ui.integration.ts
```

Three new assertions failed on the baseline. All 36 focused tests passed after the fix, covering the wrong engagement, insufficient authority, missing links and excluded procedures. T087 passed the risk integration, server build and contract checks.

## Limits

These are current retained procedure links. They do not establish complete coverage of supplemental procedures, a named future reviewer, one versioned plan approval or invalidation of that approval after every relevant change. The non-audit profiles still require D03 confirmation. The UI reads existing data and changes no authorization, contracts, migrations or workflow commands. Roll back the UI, test and evidence changes together.

## Browser and integration results

The final PostgreSQL period intake integration passed in 100.49 seconds. Chromium passed the reviewed procedure journey (3.0 seconds). The test attached BANK-71 to Cash deposits, moved it to the significant risk النقد and detached it. Each plan read displayed the link only under its current risk. The significant risk warning returned after removal. At 390 pixels the review link fit and opened the correct engagement's fieldwork register. The browser also exercised the retained fieldwork controls at 1440 pixels. Playwright emitted Node loader deprecation and terminal color warnings.

## 2026-12-21 — Refreshing the current procedure links

At AuditSphereJS 4e26b45d (source 1f452b1068fc9efd1fe51c02a2d6eb97b07c2941), a plan refresh could display the earlier AWP-01-01 procedure after rereading the same engagement. The new regression failed while the other 63 plan tests passed. The existing mapping selector deliberately shares engagement-wide procedure data. An explicit refresh now clears that data, waits for a readable plan and then fetches the authorized procedure view again. A denied plan cannot start another fieldwork request. A denied fieldwork request leaves coverage unavailable. Switching mappings alone retains the original behavior.

In the automated Chromium risk-link journey a second tab opens a plan with no applicable procedure linked to the significant risk. The first tab previews and confirms a link to WF-02-01 on the isolated server. The second tab still has the old view until the reviewer clicks **Refresh plan**. A fresh fieldwork read returns HTTP 200 and the plan displays WF-02-01 in place of the warning. A separate page reload checks persistence. No automatic cross-tab updates are claimed.

In the canonical lifecycle journey the reviewer tries to refresh while entering each applicability reason for WF-01-09. The workprogram stays open and retains the reason. After saving, **Close and refresh plan** loads current fieldwork data on both exclusion and restoration. The existing guard handles unfinished edits. No permission or approval rule changed.
