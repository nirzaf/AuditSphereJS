# Browser render check of ported screens (2026-12-20)

Recorded by Claude Duet. Run: GitHub Actions run 50609395896 (commit e7e00ad, integration (browser) job), 27 passed and 4 pending.

`apps/api/tests/screen-render-ui.integration.ts` (browser integration shard) seeds one firm in PostgreSQL 18.6 with an administrator, a firm-wide Partner holding every capability, a billing user with firm-wide finance grants, a client, an engagement and an approved rate card. It builds `apps/ui`, then opens each route in Chromium against the NestJS fixture, signed in as the role that may use it. A screen passes when its page heading shows, no error state or page error appears, no UI read answers 5xx or 403, it ends on its own route (or the source's own redirect) and it fits a 390 px viewport. Screenshots at 1440 and 390 px are written to `dist/parity-screens` in the run.

The source column compares the route's component files with the source UI at `1f452b1` (`src/AuditSphereOps.Ui/src/app`). Across the whole UI, 272 source files are byte-identical in `apps/ui`, 88 differ and none is missing; the global stylesheet is identical. A differing count is the number of `diff` output lines.

Limits: this is a render check of the JavaScript build against seeded data, not a side-by-side run of the .NET build, which CI cannot build. Several list screens render with few or no rows because the fixture seeds only the records above. Pending routes are opened and reported but do not fail the test, and stay unverified.

| Route | Role | Result | Heading | Source component | Problems |
|---|---|---|---|---|---|
| `/app/administration` | admin | Pass | Administration | differs: overview.ts diff(2) |  |
| `/app/administration/users` | admin | Pending | Users & Access | differs: access.ts diff(35) | wider than 390 px |
| `/app/administration/oversight-access` | admin | Pass | Administrator oversight access | identical |  |
| `/app/administration/microsoft365` | admin | Pass | Microsoft tenant connection | same redirect as the source |  |
| `/app/administration/microsoft365/tenant-connection` | admin | Pass | Microsoft tenant connection | identical |  |
| `/app/operations` | admin | Pass | Operations | identical |  |
| `/app/profile` | partner | Pass | My profile | identical |  |
| `/app/work` | partner | Pass | My work | differs: work-queue.ts diff(22) |  |
| `/app/overview` | partner | Pass | Portfolio | same redirect as the source |  |
| `/app/audit/library` | partner | Pending | Audit program library | differs: library.ts diff(34) | error state: Sign in with an authorized internal staff identity to view the audit program library. |
| `/app/library` | partner | Pass | Technical library | identical |  |
| `/app/finance` | finance | Pass | Firm ledger & financial operations | identical |  |
| `/app/finance/books` | finance | Pass | Firm books | identical |  |
| `/app/finance/fee-agreements` | finance | Pass | Fee settlements | identical |  |
| `/app/finance/invoices` | finance | Pass | Firm invoices | identical |  |
| `/app/finance/receivables-aging` | finance | Pass | Firm receivables ageing | identical |  |
| `/app/finance/end-of-service` | partner | Pass | End-of-service provision | identical |  |
| `/app/accounting/evidence` | partner | Pass | Accounting evidence queue | identical |  |
| `/app/accounting/rollforward` | partner | Pending | Period roll-forward | identical | GET /api/ui/accounting/period-maintenance answered 403; error state: This information is unavailable in your current scope. |
| `/app/accounting/restatements` | partner | Pending | Period restatements | identical | GET /api/ui/accounting/period-maintenance answered 403; error state: This information is unavailable in your current scope. |
| `/app/accounting/reviews` | partner | Pass | Audit file review | identical |  |
| `/app/accounting/differences` | partner | Pass | Audit differences | differs: records.ts diff(16) |  |
| `/app/practice/time` | partner | Pass | Practice time & task records | differs: time.ts diff(110) |  |
| `/app/practice/workflow-templates` | partner | Pass | Workflow templates | identical |  |
| `/app/practice/reminder-rules` | partner | Pass | Reminder rules | differs: reminder-rules.ts diff(49) |  |
| `/app/practice/rate-cards` | partner | Pass | Charge-out rates | identical |  |
| `/app/practice/resources` | partner | Pass | Resource planning | identical |  |
| `/app/practice/analytics` | partner | Pass | Practice analytics | differs: analytics.ts diff(56) |  |
| `/app/practice/commercial-settings` | partner | Pass | Commercial settings | identical |  |
| `/app/practice/pipeline` | partner | Pass | Opportunity pipeline | identical |  |
| `/app/practice/leads` | partner | Pass | Practice leads | identical |  |

## Pending

- `/app/administration/users` was wider than a 390 px screen; fixed in 14635b9, see Users and access width below.
- `/app/audit/library` needs a published controlled audit programme catalogue in the fixture.
- `/app/accounting/rollforward` and `/app/accounting/restatements` need an external-source accounting profile with a draft period in the fixture.

## Record screens

Run 50612003029 (commit ae3b27e, integration (browser) job): the fixture adds a qualified lead, its accepted opportunity and a priced, independently reviewed proposal. 12 record screens pass. 5 show the source's own gate for data the fixture does not seed, and are pending.

| Route | Role | Result | Heading | Source component | Problems |
|---|---|---|---|---|---|
| `/app/engagements/:id/archive` | partner | Pass | Engagement archive | identical |  |
| `/app/engagements/:id/pbc` | partner | Pending | Prepared-by-client requests | identical | error state: The current text-only PBC request cannot be changed. |
| `/app/engagements/:id/completion` | partner | Pass | Engagement completion checklist | differs: completion.ts diff(286) |  |
| `/app/engagements/:id/confirmations` | partner | Pending | Confirmations | differs: confirmations.ts diff(195) | error state: This register requires a native activated financial statement audit. |
| `/app/engagements/:id/audit-fieldwork` | partner | Pass | Controlled audit fieldwork | differs: fieldwork.ts diff(69), fieldwork.html diff(32) |  |
| `/app/engagements/:id/audit-plan` | partner | Pass | Audit plan & strategy | differs: plan.ts diff(409) |  |
| `/app/engagements/:id/statements` | partner | Pending | Financial statements | differs: statements.ts diff(88), statements.html diff(94) | error state: Select an approved mapping in one reporting context. |
| `/app/engagements/:id/reconciliation/new` | partner | Pass | Prepare reconciliation | differs: reconciliation-create.html diff(8) |  |
| `/app/engagements/:id/specialists/new` | partner | Pass | Prepare specialist schedule | differs: specialist-preparation.html diff(12) |  |
| `/app/practice/proposals/:id` | partner | Pass | Proposal | identical |  |
| `/app/practice/proposals/:id/client-conversion` | partner | Pass | Convert prospect to client | identical |  |
| `/app/completion/:id` | partner | Pass | Engagement completion checklist | differs: completion.ts diff(286) |  |
| `/app/audit/plans/:id` | partner | Pass | Audit plan & strategy | differs: plan.ts diff(409) |  |
| `/app/clients/:id/engagements/new` | partner | Pass | Create blocked engagement | identical |  |
| `/app/clients/:id/contacts/new` | partner | Pass | Add client contact | identical |  |
| `/app/accounting/clients/:clientId/operational-opening-balances` | partner | Pending | Native successor opening | identical | error state: This client has no accounting profile yet. Set it up for native bookkeeping in the accounting workspace before creating native sources or opening balances. |
| `/app/accounting/clients/:clientId/native-sources/new` | partner | Pending | Native trial balance source | identical | error state: This client has no accounting profile yet. Set it up for native bookkeeping in the accounting workspace before creating native sources or opening balances. |

## Seeded record screens

Run 50617613731 (commit aa11794, integration (browser) job): 44 routes pass, 10 are pending and none fail. The fixture now also converts the prospect through an accepted quotation, creates a reviewed fee agreement, publishes a technical library entry, and approves a native planning basis (reporting period, trial balance dataset and approved mapping) with separate preparer and reviewer users. The fixture serves the UI without the per-address rate limiter, because one browser opening every screen from one address is not the traffic that limiter guards. Rows below are new routes or routes whose result changed since the runs above; the earlier rows stay as the record of those runs.

| Route | Role | Result | Heading | Problems |
|---|---|---|---|---|
| `/app/assessments/:id` | partner | Pass | Client acceptance | redirects to the client's acceptance workspace, as the source does |
| `/app/assessments/:id/decision` | partner | Pass | Client acceptance | same redirect |
| `/app/library/:id` | partner | Pass | Technical library |  |
| `/app/finance/fee-agreements/:id` | finance | Pass | Client fee settlement |  |
| `/app/accounting/periods/:id` | partner | Pass | Accounting period |  |
| `/app/engagements/:id/statements` | partner | Pass | Financial statements | was pending; passes with the approved mapping |
| `/app/accounting/clients/:clientId/native-sources/:datasetId` | partner | Pending | Native trial balance source | 403: the seeded dataset is an imported source, not a native one |
| `/app/accounting/clients/:clientId/native-sources/new` | partner | Pending | Native trial balance source | source gate: the client keeps its books outside AuditSphere |
| `/app/accounting/clients/:clientId/operational-opening-balances` | partner | Pending | Native successor opening | same source gate |
| `/app/overview` | partner | Pending | Portfolio | source gate: no percentage without task and lifecycle evidence |
| `/app/accounting/rollforward` | partner | Pending | Period roll-forward | Unsupported response: see the gap below |
| `/app/accounting/restatements` | partner | Pending | Period restatements | Unsupported response: see the gap below |

The roll-forward and restatement screens are a destination gap, not a seed gap: the source screens decode the source period maintenance overview, and the JavaScript endpoint at that route answers the external-period projection instead. See `docs/parity/handoff/2026-12-20-period-maintenance-overview-gap.md`.

## Period maintenance and invoice

Run 50621094503 (commit 06e712e, integration (browser) job): 55 routes, 47 pass, 8 pending, none fail. The server now serves the source period maintenance overview (commit 26b9436), and the fixture authorizes, dispatches, accepts and verifies the engagement letter, then raises the agreed advance invoice as the finance user.

| Route | Role | Result | Heading | Problems |
|---|---|---|---|---|
| `/app/accounting/rollforward` | partner | Pass | Period roll-forward | was pending on the overview gap |
| `/app/accounting/restatements` | partner | Pass | Period restatements | was pending on the overview gap |
| `/app/practice/invoices/:id` | finance | Pass | Practice invoice | new |

## Activated audit records

Run 50622629807 (commit 8408b96, which includes df45878; integration (browser) job): 57 routes, 49 pass, 8 pending, none fail. The fixture posts the advance invoice under an approved finance profile, records the full advance, links the fee agreement to the engagement and activates it through the activation review, then registers a native finding and a population through their commands.

| Route | Role | Result | Heading | Problems |
|---|---|---|---|---|
| `/app/findings/:id` | partner | Pass | Finding | new |
| `/app/audit/populations/:id` | partner | Pass | Population record | new |

## Users and access width

Run 50625180145 (commit 850fbe7, which includes 14635b9; integration (browser) job): 57 routes, 50 pass, 7 pending, none fail. The width check logged the grant list's role label and scope text at 460 to 487 px on a 390 px screen. The source styles are the same, so the source screen overflows too. The fix only lets long role labels wrap and lets the narrow grant grid shrink (`minmax(0, 1fr)`); nothing else on the screen changes.

| Route | Role | Result | Heading | Problems |
|---|---|---|---|---|
| `/app/administration/users` | admin | Pass | Users & Access | was pending on width |

## Reconciliation, confirmations and PBC

Run 50627658470 (commit 3f6ab41, integration (browser) job): 58 routes, 53 pass, 5 pending, none fail. The fixture stores a retained bank reconciliation on the approved trial balance, as the period intake suite does. The confirmation register and PBC requests now open on the activated native audit.

| Route | Role | Result | Heading | Problems |
|---|---|---|---|---|
| `/app/accounting/reconciliations/:id` | partner | Pass | Reconciliation evidence | new |
| `/app/engagements/:id/confirmations` | partner | Pass | Confirmations | was pending on the activation gate |
| `/app/engagements/:id/pbc` | partner | Pass | Prepared-by-client requests | was pending on the text-only request gate |

Still pending: the three native-books screens (the fixture client keeps its books outside AuditSphere), `/app/audit/library` (needs a published audit programme catalogue) and `/app/overview` (the source shows no progress percentage without task and lifecycle evidence).

## Native books and the audit library

Run 50631139735 (commit c0c70ec, integration (browser) job): 58 routes, 56 pass, 2 pending, none fail. The fixture answers and decides a bookkeeping acceptance for a second client and sets up its native bookkeeping profile through the profile command. The audit library now shows the source's empty library after Codex's 6363b57.

| Route | Role | Result | Heading | Problems |
|---|---|---|---|---|
| `/app/accounting/clients/:clientId/native-sources/new` | partner | Pass | Native trial balance source | was pending on the native-books gate |
| `/app/accounting/clients/:clientId/operational-opening-balances` | partner | Pass | Native successor opening | was pending on the native-books gate |
| `/app/audit/library` | partner | Pass | Audit program library | was pending on the empty library gap |

Still pending: `/app/accounting/clients/:clientId/native-sources/:datasetId`, which needs a captured native trial balance (a native period with posted, independently reviewed journals, as the client acceptance suite builds), and `/app/overview`, where the source itself shows no progress percentage without task and lifecycle evidence.

## Native trial balance source

Run 50632424968 (commit 8dff07f, full CI green): 58 routes, 57 pass, 1 pending, none fail. The native-books client now has a chart published by an independent reviewer, a native period, an independently approved opening and a captured native trial balance, all through their commands.

| Route | Role | Result | Heading | Problems |
|---|---|---|---|---|
| `/app/accounting/clients/:clientId/native-sources/:datasetId` | partner | Pass | Native trial balance source | was pending: needed a native source |

The one pending route, `/app/overview`, shows the source's own message that no progress percentage is available without task and lifecycle evidence, which is the source behaviour for this data.

## Native general ledger source

Run 50663496315 (commit 31aaed5, integration (browser) job): 60 routes, 59 pass, 1 pending, none fail. The native-books client now has a sales journal drafted by the Partner and posted by an independent reviewer, and its general ledger captured against the native trial balance.

| Route | Role | Result | Heading | Problems |
|---|---|---|---|---|
| `/app/accounting/clients/:clientId/native-sources/:datasetId/general-ledger` | partner | Pass | Native general ledger source | new |
| `/app/accounting/clients/:clientId/native-gl-sources/:importBatchId` | partner | Pass | Native general ledger source | new |

## Valuation preparation and accounting evidence

Run 50665728916 (commit ebc216b, which includes a41e7b5; full CI green): 64 routes, 63 pass, 1 pending, none fail. Both valuation kinds and the evidence record open on the retained reconciliation; its blockers show as the source's own guidance.

| Route | Role | Result | Heading | Problems |
|---|---|---|---|---|
| `/app/accounting/reconciliations/:id/prepare/:kind` (ECL) | partner | Pass | Prepare source-bound valuation | new |
| `/app/accounting/reconciliations/:id/prepare/:kind` (INVENTORY) | partner | Pass | Prepare source-bound valuation | new |
| `/app/accounting/evidence/:kind/:id` | partner | Pass | Analysis evidence | new |
| `/app/accounting/evidence/:kind/:id/actions` | partner | Pass | Link and review accounting evidence | new |

## Review point

Run 50668736511 (commit 6d54544, integration (browser) job): 65 routes, 64 pass, 1 pending, none fail. The activated audit has its own approved planning basis; a preparer submits a supplemental procedure's signed workpaper, the Partner reviews it and raises a review point on it, all through their commands.

| Route | Role | Result | Heading | Problems |
|---|---|---|---|---|
| `/app/reviews/:id` | partner | Pass | Review point | new |

## Not yet covered

- Release candidates and records archives need the final deliverable release of a completed audit. Building those in this fixture would repeat the release suites. Their reads are covered at the API level by `apps/api/tests/fee-payments-ui.integration.ts` (supplemental review points) and `apps/api/tests/audit-release-archive-ui.integration.ts` (releases and archives), and they stay unverified in the browser.
- The portal's journal and request screens are covered by their own browser witnesses (see the parity matrix).

## Matrix reconciliation and overview comparison

[Browser job 156237186789](https://github.com/nirzaf/AuditSphereJS/actions/runs/50632424968/job/156237186789)
at `8dff07f20d5f237f4bd52178becb336e595dae0f` emitted 58 SCREEN records.
[The route, role and result extract](screen-render-50632424968.tsv) retains all
58 in job order. Only the 57 PASS records supply render evidence in the matrix.
The overview stays PENDING in this extract. Rendering alone establishes neither
functional equivalence nor completion of a requirements identifier.

On base `921ff4f2`, the separate progress fixture opened `/ui/app/overview`
through both the reference Angular build from AuditSphere `1f452b1` and the
destination production build. Both used the same disposable PostgreSQL 18.6
and Fastify application. This compares the two UIs only.

- With an unsupported engagement in scope, both redirected to `/ui/app`.
  The progress read returned 409 with no items or total and no caching.
  The panel explained why no percentage was available and showed no table.
- With supported work in scope, the same redirect showed two engagements.
  Expanding the gates showed restricted details. The completed two-step
  engagement stayed at 99% with its release gate open.
- Natural portfolio screenshots differed. At 390 px the panel started at
  704.421875 and 703.8125 CSS pixels in the viewport. At 1440 px the starts
  were 709.484375 and 720.984375. Content above the panel differs between
  builds. The comparison retains natural captures, temporarily shifts the
  page by at most half a CSS pixel to align the panel to a pixel boundary,
  checks that its size and horizontal position are unchanged, and compares
  the entire panel byte for byte. This does not certify full-page equality.

With Bun 1.5.0, pinned Node 26.15.0 for the Playwright CLI and
`AUDITSPHERE_REFERENCE_BUILD` pointing at the reference browser directory,
`RUN_PROGRESS_BROWSER=1 bun scripts/run-bun-tests.ts --integration apps/api/tests/engagement-creation-ui.integration.ts`
passed all three Chromium journeys and the PostgreSQL test in 32.62 s.
Aligned panels matched at both widths. Lint, production builds,
`bun --bun run verify:affected` (585 tests), the seven matrix tests and
`bun scripts/parity/traceability.ts --check` passed. No application,
schema or authorization changes.
