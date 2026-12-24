# D08: closed engagement files are read-only (R23-D08, 2026-12-24)

Decision: `R23-D08`, adopted in
[the owner adoption record](../../decisions/R23-owner-adoption-2026-12-23.md):
"Closed files are read-only." and "Downloads stay open until the file is closed."
Requirements: M4-08 and the state `ARCHIVED_READ_ONLY`.

Most commands already refused a closed file, each with its own check. Some did
not check. This change puts the rule in the database, so that no command, worker
job or later feature can get around it.

## What changed

- **The database refuses every change to a closed file.** Adding, changing,
  deleting, and moving a record in or out are all refused, for every program
  that uses the database. A closed file cannot be reopened, renamed or moved to
  another client.
- **A change that starts while the file is being closed waits** for the closure
  and is then refused.
- **People get a clear answer.** If a command did not check first, the person
  reads "This engagement file is closed and read-only. Record a linked addendum
  instead." The server answers 409, not a server fault, and the workspace shows
  that sentence instead of its general one.
- **A queued import** of a file that was closed in the meantime ends as failed
  with that reason.
- **Client downloads end when the file closes.** A client contact can download
  the released bundle until then. Before, the download stayed open.

## What stays possible after closing

| Kind of record | Why |
| --- | --- |
| Team places, access rights and client logins | They decide who may read the closed file |
| Audit trail, receipts, scheduled jobs and messages | They record what happened |
| The archive, legal holds and linked addenda | These are how a closed file is kept and completed |
| Fees, invoices, payments, time and staffing | They are the firm's own records, and the balance may be paid later |
| Client acceptance and signed letters | They are kept per client |
| The client's own books | A separate, continuing service |
| Group accounts | They only refer to a component's package |

The test holds this list by table name. A new table that belongs to an
engagement fails the test until it is either protected or added with a reason.

## Files

- Migration `202612240001_closed_file_read_only`: two functions and one trigger
  on each of 203 tables. No new table, column or database right.
- `platform/closed-file.ts` recognizes the refusal; `platform/ui-errors.ts` (code
  `engagement.closed`) and `apps/api/src/problem-filter.ts` turn it into the
  answer above. `apps/ui/src/app/core/api.ts` shows it.
- `fieldwork/import-worker.ts`, `platform/portal-auth.ts`,
  `practice/native-simulated-task-applicability.ts` and
  `practice/native-verified-pbc-transfer.ts`.
- `apps/api/tests/closed-file-read-only.integration.ts` (new), and
  `tests/factories/closed-file.ts` for the five test files that change a closed
  file on purpose.
- `packages/server/src/platform/README.md` and
  `docs/guides/07-testing-and-invariants.md` hold the rule for new tables.
- No route, capability or dependency was added.

## Verification

Run on 2026-12-24 on top of `af2f0c7d`. The build, lint, unit, UI and contract
checks ran in a clean copy of the tree. The integration suites used PostgreSQL
18.6 in Docker, with every request and worker job limited to the rights of the
deployed database logins.

| Check | Result |
| --- | --- |
| `verify:affected` (boundaries, build, type checks, unit tests) | pass, 691 tests |
| `lint`, `build`, `contracts:check`, `verify-ci-workflow`, `db:typed-sql:check` | pass |
| `test:ui` | pass, 2,704 tests |
| Upgrade of a database with old records, and the worker monitor (`rehearse-upgrade.ts`, `rehearse-worker-monitor.ts`) | pass |
| All 165 integration suites | 162 pass here. `foundation`, `local-services` and `clamav` need services this computer does not have; CI runs them |
| Report, template and month-end suites, which need a browser sandbox | pass, run as an ordinary user. The month-end suite needed 210 s on this slower computer, so its 180 s limit was raised for that run only; CI keeps it |

Two test files changed for reasons of their own. `consolidation-ui` sent more
than 180 requests in one minute and was stopped by the request limit; it now
continues on a second listener. `fee-payments-ui` reopened a closed engagement
directly, which the database now refuses.

The new suite `closed-file-read-only` proves on PostgreSQL that:

- adding, changing and deleting records is refused, also with plain SQL, and so
  is moving a record in or out, or reopening or renaming the engagement;
- a change that waits for the closure is refused once the closure commits;
- the other engagement of the same client can still be changed;
- the real API refuses a mapping approval on the closed file with 409 and the
  sentence above, and accepts the same command on the open file;
- every table that reaches an engagement is protected or listed with a reason.

`audit-completion-releases-bundles-ui` closes a released engagement: the client
contact's download and receipt are refused, and a team member can still download.

**Replay on closed files.** A temporary test tool sent every staff request and
service call of the test suites twice: first with every engagement of the firm
closed, then as the test intended. Database triggers recorded and refused
anything that would still have been saved.

The repeated calls covered 932 different requests and service commands, 11,335
calls in 103 suites:

| What happened on the closed file | Different requests |
| --- | --- |
| Saved nothing (reads and previews) | 468 |
| Refused by the command's own check | 281 |
| Stopped by the database, with the clear message | 20 |
| Refused with a clear reason by a service that a test called directly | 8 |
| Still saved, all of them records from the table above or of the firm, its library and Microsoft 365 | 297 |
| Refused, but with an unclear answer | 1 |

A request can appear in more than one row. The last row was withdrawing the
approval that a task does not apply: the service turned the database refusal into
"outcome not confirmed". That service and the similar PBC transfer service now
pass the refusal on, and `fee-payments-ui` checks the answer. No other service
hides a database refusal.

The tool is not part of the repository.

**Cost.** Ten thousand records written in one statement take about 0.25 seconds
longer, or 0.03 milliseconds for each record (median of five runs, on a busy
machine).

## Interpretations for the firm to confirm

1. The second table lists what stays possible after closing. The firm should
   confirm it, in particular that staff may still record time and change the
   budget, and that the balance may still be invoiced and paid.
2. A client contact loses the download of the released bundle when the file
   closes. Until then the contact must save a copy.
3. The database refuses a correction for everybody, administrators and partners
   included. A correction is a linked addendum.

## Limits and follow-up

- The bytes in SharePoint are protected by the archive copy and its retention
  rule, not by this change. Microsoft Purview retention is an external gate.
- Whoever has the database owner's password can switch triggers off. The
  application never uses that login.
- The client portal does not list the released bundle yet. Creating client
  logins, their second sign-in step and that list come next.

## Deployment and recovery

Apply `202612240001_closed_file_read_only` before starting the new version. The
migration adds functions and triggers only and changes no record. The earlier
version works with it, but shows a general error where a command did not check.
Files that are closed already become read-only at once.

To undo it, drop the two functions with `CASCADE` in a new reviewed migration.
Never switch the triggers off to edit a closed file.
