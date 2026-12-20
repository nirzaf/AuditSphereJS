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

- `/app/administration/users` is wider than a 390 px screen. `features/admin/access.ts` differs from the source in 35 diff lines, so this needs a side-by-side check before it is called a source defect or a port regression.
- `/app/audit/library` needs a published controlled audit programme catalogue in the fixture.
- `/app/accounting/rollforward` and `/app/accounting/restatements` need an external-source accounting profile with a draft period in the fixture.

## Not yet covered

The 37 routes that open a record (proposals, fee agreements, invoices, assessments, findings, reviews, releases, archives, accounting periods and evidence, engagement completion, confirmations, fieldwork, plan, statements and the portal) need records seeded before they can be opened.
