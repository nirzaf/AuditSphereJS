# Urgent fixes and repairing records

## Urgent fix

An urgent fix uses the same way as every change. There is no shortcut around the tests.

1. **Write down** what is wrong, since when, who is affected, and whether figures, access or a report are involved.
2. **Limit the damage first.** Revoke rights, switch off e-mail (`NOTIFICATION_PROVIDER=disabled`) or stop the worker. Queued work
   stays in the database.
3. Reproduce the fault with a test that fails. Fix it. Run `verify:affected` and the suites of the area.
4. Merge to `main` and wait for its CI run. The release archive and the image of that commit are the only things to install.
5. Back up, then run `bun run db:migrate` and `bun run db:grants` if the change has a migration.
6. Replace the worker, then the API. Both finish what they are doing when they get the normal stop signal.
7. Check `/health/ready`, one sign-in, one read and one queued job. Write down the commit, the time and the person.

**Going back:** install the previous release. A migration is not undone automatically. Most are additions that the previous
release ignores; the evidence file of each change says so under "Rollback".

## Repairing records

Posted journals, approvals, signatures, audit events and closed files are never edited, also not in the database. The database
refuses it.

1. Find exactly which records are affected. The audit trail of the engagement and the security events name the person, the time and
   the record.
2. Use the correction the application offers:

| Record | Correction |
| :--- | :--- |
| Posted journal or invoice | Reversal or credit note |
| Approved mapping, materiality or plan | A new version |
| Authorized report, not delivered | The Partner withdraws it |
| Closed file | A linked addendum |
| A wrong setting | "Use these values" on an earlier version |

3. If none fits, write a migration. It adds correcting records, names the affected ones and is reviewed by a second person. Test it
   on a restored copy first (`scripts/parity/rehearse-upgrade.ts` shows how).
4. Tell the owner of the data. If personal data left the firm, counsel decides about the notice under Law 13 of 2016.

Anything that changes production data needs the written approval of the firm. This runbook does not give it.
