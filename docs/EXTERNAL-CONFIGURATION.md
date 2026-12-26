# External configuration guide

Last updated 2026-12-24. This is the one list of setup that happens outside the code: the Microsoft 365 tenant, mail, retention, signing certificates and a staging environment. The application code for each item is in place and tested locally. Each item below stays partial in the [traceability register](parity/traceability/README.md) until it is configured and its acceptance check passes against the real service.

Never put a secret in the repository, a screenshot, a CI artifact or a chat. Keep values in a private `.env` or the server's secret manager, and record only where they live and when they expire. Restart the API and worker after changing any of them.

## Check the installation

`bun run setup:check`, or in the container `bun packages/server/dist/check-setup.js`, lists every missing or wrong setting at once. It then tries
the database, Redis, the virus scanner, the web pages and both Microsoft applications, and says what to do. It changes nothing and shows no
secret. Set `SERVICE_NAME=auditsphere-worker` to check the worker. It ends with 1 while something needs repair, so a deployment can stop there.

## What each item unlocks

| # | Setup | Unlocks in the register | Detailed guide |
|---|---|---|---|
| 1 | Microsoft 365 tenant, staff sign-in and installation | Step A; SEC-01 | [Tenant setup](microsoft365/tenant-setup.md), [Application configuration](microsoft365/application-configuration.md) |
| 2 | SharePoint and OneDrive storage, selected sites and workspace provisioning | Steps F, H; M1-06, M2-05, SEC-02; AC-06, AC-46 | [Tenant setup](microsoft365/tenant-setup.md), [Permission boundary](microsoft365/permission-matrix.md) |
| 3 | Outbound mail (one sender mailbox) | Steps F, J, U; ARCH-06 | [Application configuration](microsoft365/application-configuration.md), [Verification](microsoft365/verification-and-troubleshooting.md) |
| 4 | Purview retention labels and the secondary archive copy | Steps K, V; M4-08; AC-34 | [Spike SPK-02](evidence/SPK-02/spike.md) |
| 5 | Report signing certificate | Step J; M4-05 (D06) | [Owner decisions](parity/handoff/2026-12-20-owner-decisions-adopted.md) |
| 6 | Staging environment: hosting, backups, recovery, load and alerting | OPS-01 to OPS-04, ARCH-02; AC-48, AC-49, AC-53; D08 | [Recovery targets](guides/12-performance-and-recovery-targets.md), [Backup monitor](runbooks/backup-monitor.md), [Queue monitor](runbooks/queue-monitor.md) |
| 7 | Client exit: external access removal | Steps W, X | [Client archive and restore evidence](evidence/C04/client-archive-restore-2026-12-18.md) |

Work through them in this order: 1 and 2 first (everything else signs in or stores through them), then 3, 5, 4, and 6 and 7 last.

## 1. Microsoft 365 tenant and staff sign-in

You need a Microsoft 365 tenant where you are a Global Administrator, or someone who is.

1. Run `bun run setup:m365 --tenant <tenant ID> --web-origin https://<your app address> --site https://<tenant>.sharepoint.com/sites/<working site>` on a machine with this repository. Add `--control-site <a site the app must not reach>` and, for item 3, `--sender <mailbox>`. It signs you in as the tenant administrator, shows every change it will make (app registrations, consent, site grants) and makes them only after you confirm.
2. It writes the IDs and secrets to the environment file you name with `--env-file` (default `.env`), kept private to its owner. Copy them to the server's secret manager for staging and production; never commit them.
3. Set `AUTH_PROVIDER=entra`, `DEV_AUTH_ENABLED=false`, `M365_TENANT_ID`, `ENTRA_API_AUDIENCE`, `ENTRA_BROWSER_CLIENT_ID`, `ENTRA_BROWSER_API_SCOPE`, `ENTRA_BROWSER_REDIRECT_URI`, the three `ENTRA_WEB_*` values together, and `WEB_ORIGIN` (HTTPS in production).
   For client contacts also set `PORTAL_SECOND_STEP_KEY` on the API (32 or more random characters, for example from `openssl rand -hex 32`). Keep a copy apart from the database backups: if it is lost or changed, every contact must set up their phone again.
4. First installation: set the `SETUP_*` values from the setup output and open `/ui/setup/microsoft365` as the initial administrator. This creates the firm and its first administrator from a proof, once.
   The everyday database login may not save this. Use the [setup login](#changing-the-microsoft-365-setup) for this step and for connecting the tenant.
5. Map staff: each person signs in once, or an administrator binds them from an approved roster in Administration, then assigns roles and grants there.

Check: `GET /api/v1/identity/config` reports `provider: "entra"` with your tenant and client IDs, and a mapped staff member reaches the portfolio after Microsoft sign-in. An unmapped account lands on "access not assigned".

## 2. SharePoint and OneDrive storage, sites and workspace provisioning

1. In Administration > Microsoft 365, connect the tenant, choose the working SharePoint site and approve the folder templates. The app checks that it can reach only the selected site.
2. Set `STORAGE_PROVIDER=graph`, `M365_CLIENT_ID` (the storage app, not the browser or API app), `SHAREPOINT_DRIVE_ID`, `SHAREPOINT_FOLDER_ID`, `ONEDRIVE_DRIVE_ID`, `ONEDRIVE_FOLDER_ID`, and optionally `M365_PRACTICE_*` and `M365_TEMPLATE_ASSETS_*` for firm-private files.
3. Set `M365_TENANT_CONSENT_ENABLED=true` once consent is approved. Leave `M365_CLIENT_SITES_ENABLED` off: the dedicated client-site panel is reported as switched off, as in the source.
4. Set `M365_SELECTED_SITE_NEGATIVE_CONTROL_URL` to a site the app must not reach, so the boundary check can prove the refusal.
5. Activate a client and engagement as a Partner and confirm the worker creates their folders.

Check: `bun run test:m365:storage:live`, `bun run test:m365:upload-cleanup:live` and `bun run test:m365:template-assets:live` (they read the restricted `.env.m365.acceptance` file). Then upload a PBC file from the client portal and see it in the engagement folder. Record the run under `docs/evidence/T156/`.

Check to record (D08, adopted 2026-12-23): only administrators may hold Full Control on the working and archive sites, and no staff account or staff group may have a right there. AuditSphere grants staff nothing on a site. Remove any right that was granted directly in SharePoint, then record the date and the result in `docs/microsoft365/current-tenant.md`.

## 3. Outbound mail

Proposal, receipt and voucher emails, PBC reminders and release notices go out through Microsoft Graph from one dedicated mailbox.

1. Create a licensed mailbox for sending, for example `audit-notices@yourfirm`.
2. Register a separate mail-only Entra app (never reuse the storage app) with the application permission `Mail.Send`, and grant administrator consent. `bun run setup:m365 ... --sender <mailbox>` does this for you.
3. Limit that app to the one mailbox with an Exchange application access policy, so it cannot send as anyone else.
4. Set `NOTIFICATION_PROVIDER=graph`, `M365_MAIL_TENANT_ID`, `M365_MAIL_CLIENT_ID`, `M365_MAIL_CLIENT_SECRET` and `M365_NOTIFICATION_SENDER`.

Check: send a proposal to an address you control. The email arrives with the exact quotation attached, and the proposal shows it as accepted by the provider. Revoke the contact's routing on a second proposal before the worker runs: it is held as blocked, and an administrator can re-arm it from Operations once the routing is fixed. An uncertain outcome is never resent. See [Verification and troubleshooting](microsoft365/verification-and-troubleshooting.md) for the error codes.

## 4. Purview retention and the secondary archive copy

1. In Microsoft Purview, create the retention labels your records owner approves (the adopted firm policy keeps engagement files for ten years; do not turn on automatic deletion, and let a legal hold override every label) and publish them to the working site.
2. Create a separate SharePoint library for the archive copies, on the same SharePoint address as the working site. Give the storage app (`M365_CLIENT_ID`) read access to that site. AuditSphere only checks the library and writes nothing there. `setup:m365` does not do this step; a SharePoint administrator grants it for this one site (Microsoft Graph, `POST /sites/{site ID}/permissions`, role `read`).
3. In Administration > Second SharePoint archive, enter the site address, the site ID, the library ID and the folder ID. This is part of the setup, so the operator opens the [setup login](#changing-the-microsoft-365-setup) for it. Then choose **Check the library**. The check counts for 24 hours and can be repeated at any time without the setup login.
4. On the same page, choose the library and a staff group for each client. The page of a closed archive then prepares the list of files with their checksums.
5. Copy the files by hand and compare them with the list. AuditSphere does not upload them.

Check: freeze an engagement archive and prepare the list. The copy stays "blocked external" in AuditSphere, because no upload and no read-back exists yet. Run the SPK-02 label test in a test tenant and record it in `docs/evidence/SPK-02/`.

## 5. Report signing certificate

In production every issued audit report is signed by the Partner personally, with a certificate and a trusted timestamp (R23-D06, docs/parity D-P77). Until the first certificate is live, the signed and stamped paper original is the legal copy.

1. Have legal counsel confirm the provider: licensed in Qatar, or accepted by counsel. The provider must keep the private keys in secure hardware and offer PAdES signatures with a trusted timestamp (level B-T).
2. In Microsoft Entra, create an authentication context (for example `c1`) and a Conditional Access policy for it that demands multi-factor authentication with sign-in frequency "every time". Set `ENTRA_SIGNING_AUTH_CONTEXT=c1` on the API. Without it no report can be signed in production.
3. Allow the API to reach the provider's certificate status addresses (OCSP and CRL), which are named inside its certificates. Without an answer, signing is refused.
4. Commercial settings, "Signing audit reports": a firm-wide Partner accepts the certificate of the authority that issues the certificates, and that of the timestamps if it is another one.
5. Each signing Partner records their name, their number in the register of auditors and their certificate (never the private key). Another Partner or an administrator compares them with the papers and confirms.

From the first confirmed certificate on, the paper original is no longer accepted. To sign, the Partner confirms their identity on the completion page, downloads the report, signs it in the provider's tool and uploads it.

`REPORT_SIGNING_REQUIRED=true` applies the same rule outside production, for example on staging. `REPORT_SIGNING_CERTIFICATE_PATH` and `REPORT_SIGNING_PRIVATE_KEY_PATH` sign with a certificate file outside production only.

Check: sign one report for a test client with a real certificate and open it in Adobe Acrobat. Files with long-term validation data added after the signature (levels LT and LTA) are refused; tell us if the provider makes only those.

## 6. Staging environment

**What runs:** one API process, one worker, PostgreSQL and Redis. The API also serves the interfaces when `WEB_ROOT` names the
folder that `bun run build` writes (`dist`; the container image sets it). No second web server is needed. Put HTTPS in front of
the API and set `WEB_ORIGIN` to the public address.

| Address | What it is |
| :--- | :--- |
| `/` | Goes to `/ui/app`, the main workspace for staff |
| `/ui/portal` | The client portal |
| `/portal` | Where client contacts sign in |
| `/workspace` | The earlier engagement workspace, still used for document templates |

If a load balancer or another proxy stands in front of the API, name its address or range in `TRUSTED_PROXIES`. Otherwise every
visitor seems to come from the proxy, and the limits for sign-in attempts and other requests without a session count for all of them
together. Name only proxies that set `X-Forwarded-For` themselves.

If another web server delivers the files, leave `WEB_ROOT` empty and give it the same addresses, the same security headers and the
`web/browser` and `ui/browser` folders of the release archive `web.tar.gz`.

Most operational controls need a production-shaped environment to measure against. You need PostgreSQL 18, Redis, the API and the worker behind HTTPS.

1. Hosting and owners: choose the region, in Qatar where possible. A firm-wide Partner records it under Commercial settings before the first engagement letter. Record the accountable owners for operations, security and records.
2. Database roles: run `bun run db:migrate` then `bun run db:grants` so the API, worker and report logins get only their own rights ([how](#database-rights-on-a-server)). Use the [service-specific database settings](#service-specific-database-settings).
3. Backups: turn on base backups and WAL archiving. Schedule `bun scripts/check-backup.ts` with `BACKUP_MONITOR_DATABASE_URL`, `BACKUP_VERIFIED_AT` and `BACKUP_MAX_AGE_SECONDS`, and page database operations on any failure. For physical backups, supply the independently pinned `BACKUP_EXPECTED_SYSTEM_ID` and the matching receipt’s `BACKUP_RECEIPT_SYSTEM_ID` together ([Backup monitor](runbooks/backup-monitor.md)).
4. The firm adopted an RPO of 15 minutes and an RTO of 4 hours (R23-D08), with a timed recovery test before the January–April season and then twice a year. Use the staging backup provider’s approved procedure to restore a verified physical base and replay archived WAL to the chosen point on an isolated target. Keep outbound effects disabled. Match the independently recorded cluster identity to the backup and promoted server. Verify a committed transaction before the target and exclusion of one after it. Reconcile invoice and journal totals, document versions and hashes, access restrictions and pending operations. Record observed data loss and elapsed time from incident declaration through service verification in T162, including provisioning and transfer. The [local physical drill](evidence/C26/ac49-physical-recovery.md) uses synthetic containers. `bun scripts/parity/rehearse-upgrade.ts` exercises logical dump and restore during upgrades and cannot establish point-in-time recovery.
5. Load: run the adopted workload of 25 staff and 20 client users against staging, recording p95 latency and failures ([Recovery targets](guides/12-performance-and-recovery-targets.md)).
6. Alerting: scrape the metrics listener (`OBSERVABILITY_METRICS_HOST`, `OBSERVABILITY_METRICS_PORT`) with `OBSERVABILITY_METRICS_TOKEN`, and alert on queue age and failed jobs ([Queue monitor](runbooks/queue-monitor.md)) and on signing failures.

Check: the restore meets the adopted RPO and RTO with matching hashes and totals, the load run meets or honestly misses its budgets, and a forced queue and backup failure each page the named owner.

## 7. Client exit

When a client is offboarded, the app records the review, archive and restore locally. Outside the app:

1. Remove the client's guest accounts and sharing links in the tenant.
2. Apply the approved retention or disposal to the client's SharePoint folders.
3. Confirm no mail or provisioning job for the client is still queued in Operations.

Check: the client's portal sign-in is refused, its folders carry the approved label, and the offboarding review shows no open external items.

## People and decisions the firm still owes

Partners and administrators see which of these are still missing under **Administration, Settings**.

Software cannot supply these. Product questions that software could settle are in
[D33](decisions/D33-delegated-product-choices.md).

| Needed | From | Without it |
| :--- | :--- | :--- |
| Name the quality Partner (R23-D09) | The firm's Partners | No new audit report can be signed |
| Sign the balance-invoice rule (R23-D01) | An engagement Partner and the finance owner | The rule runs, and D01 stays unverified |
| Name a second Partner with a commercial right | The firm's Partners | Nobody can name the first engagement Partner, accept a signing authority or confirm ledger accounts prepared by the only Partner |
| Name a second administrator | The firm's Partners | The quarterly access review cannot be completed, because nobody confirms their own rights |
| Record the VAT setting and ledger accounts, and have a Partner confirm them (R23-D07) | Finance owner | No billing entry can be prepared |
| Choose where client data is kept (R23-D08) | A firm-wide Partner | No engagement letter can be written |
| Approve the terms of the client portal | A firm-wide Partner, after a lawyer read them | No client contact can use the portal |
| Choose the certificate provider (R23-D06) | Partner and legal counsel | The paper original stays the legal copy |
| Read the report wording and the rule for withdrawing a report before delivery | A qualified audit Partner | Both run on source wording and D33 without professional review |
| Accept a worked group example with a foreign subsidiary (R23-D10) | A qualified group-reporting owner | The method owner should not accept the foreign method for any group yet (the system asks for that acceptance per group) |
| The five legal and firm checks | Counsel and the firm | Listed in [the adoption record](decisions/R23-owner-adoption-2026-12-23.md) |

## Updating an installation that already runs

1. Back up the database, then run `bun run db:migrate` and `bun run db:grants` ([how](#database-rights-on-a-server)).
2. Put everyone who works on an engagement on its team first. Take those who are on it already off and put them on again: a place on the team
   brings new rights.
   Afterwards staff reach only engagements they are assigned to.
3. Set `PORTAL_SECOND_STEP_KEY` on the API.
4. Send each existing client contact a new sign-in link. They set up the second step on their phone with it.
5. Unsigned opinions recorded before the update must be recorded again before the report is signed.

## After each item

1. Run its check and keep the redacted result under `docs/evidence/`.
2. Ask for the register entry to move from partial to verified, quoting the evidence file.
3. Update [Current tenant inventory](microsoft365/current-tenant.md) with the date and scope, never the secret values.

## Service-specific database settings

Supply `DATABASE_URL` to the API and `WORKER_DATABASE_URL` to the worker.
Use separate least-privilege PostgreSQL logins. Keep `MIGRATION_DATABASE_URL`
with the migration process and `REPORT_DATABASE_URL` with the report process.
The production worker no longer needs an API credential. Only development
and tests retain the worker fallback to `DATABASE_URL`.

Before rolling out, provision the worker setting and verify the effective
login and grants in staging. Specify the database host and name. Use
`DATABASE_TLS_CA_FILE` for a private CA. Omit URL TLS overrides or use
`sslmode=verify-full`. The pool and startup validation use the same URL.
The container smoke checks that missing worker configuration and disabled
TLS stop startup without printing connection secrets. It cannot establish
that the deployed accounts are distinct or have appropriate grants.

### Database rights on a server

`db:roles` only works on the local development database. On a server, run this from the release, as the database owner:

```bash
MIGRATION_DATABASE_URL=<owner> bun run db:grants --confirm <host>/<database>
```

It applies the rights of the API, worker, report and setup logins in one transaction. It changes no data and sets no password. A
login that is missing is created without permission to connect; set its password and `LOGIN` yourself. Run it after every
migration. Repeating it is safe.

### Changing the Microsoft 365 setup

The everyday API login reads the Microsoft 365 setup but cannot change it (decision [D33](decisions/D33-delegated-product-choices.md)).
An administrator who tries reads that nothing was changed and that the operator has to open setup. To install, connect the
tenant, save or verify the SharePoint library, enter the archive library, or activate a resource:

1. Run `db:grants` as above with `--setup open`. Give `auditsphere_setup` a password.
2. Start the API with `auditsphere_setup` in `DATABASE_URL`, reachable by the administrator only.
3. The administrator makes the change in the application.
4. Start the API with its everyday login again.
5. Run `db:grants` with `--setup closed`. This ends open connections of the setup login and blocks new ones.

The setup login has the API's rights plus the setup tables. It cannot delete setup records.

### PostgreSQL certificate verification

The [node-postgres TLS configuration](https://node-postgres.com/features/ssl)
explains how connection-string options can replace the pool's TLS object.
When the driver rebuilds that object the production connection URL now
includes the configured CA path as `sslrootcert`. If you supply both
`DATABASE_TLS_CA_FILE` and `sslrootcert`, use the same path. Conflicting
paths stop startup. Avoid logging connection strings.

The disposable PostgreSQL 18.6 test in `tests/database.integration.ts`
reproduced a certificate rejection with `sslmode=verify-full` and a trusted
fixture CA before the fix. The production-mode API and worker pools now
connect with different logins and report TLS through `pg_stat_ssl`. The
worker refuses both an untrusted certificate and a trusted certificate
for a different hostname. Redis health is simulated. These are synthetic
logins and certificates. Confirm the deployed trust chain, effective roles
and rotation procedure during staging.

### PostgreSQL readiness checks

The API and worker refuse production startup with
`DATABASE_ROLE_OVERPRIVILEGED` if the current role, login or a role
reachable through PostgreSQL `SET ROLE` has any of these privileges.

- Superuser, database or role creation, replication, or row-security bypass
- Creation in the current database or its public schema
- Effective membership in the predefined roles for reading or writing all
  data, reading or writing server files, or running server programs

Review the login, membership chain and grants with the database owner.
Use the dedicated service account and rerun readiness. Do not grant the
service migration authority to resolve missing application permissions.

The PostgreSQL 18.6 tests run the production query against disposable API
and worker pools with a simulated Redis health response. They also cover
session-role reset, inherited data access and indirect role switching.
They do not verify staging credentials, TLS, per-table grants, ownership
or the behavior of custom privileged functions.
