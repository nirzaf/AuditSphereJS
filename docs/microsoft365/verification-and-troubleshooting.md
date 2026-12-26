# Verify and maintain Microsoft 365 configuration

Run from the repository root with the project's pinned Bun runtime. Use only designated nonproduction folders.

## Control site reuse on setup reruns

On 2026-12-20, `bun test tests/m365-setup.test.ts` passed eight tests with a simulated tenant. The new regression reproduced the omitted saved control on base `b7f51851`. Reruns now validate that control, allow an explicit replacement and reject a pre-existing control grant before modifying the working-site grant. A local CLI check with a synthetic environment file rejected identical site addresses before sign-in and left the file unchanged.

The selected-resource and workspace-provisioning integration suites also passed with simulated Microsoft services. These checks do not prove live consent or runtime denial. AC-46 still needs an authorized nonproduction tenant run and D08 approval.

## Live storage acceptance

```powershell
$env:M365_ACCEPTANCE_ENV_FILE = '.env.m365.acceptance'
bun --bun run verify:task -- T156
Remove-Item Env:M365_ACCEPTANCE_ENV_FILE
```

The private file must contain `M365_ACCEPTANCE_NONPRODUCTION=1` and the [acceptance variables](application-configuration.md). The harness creates a unique synthetic text file in each folder, validates its bytes/hash through the normal read API and a private temporary-file streaming read, changes that fixture's current bytes and reads the original accepted version, then attempts a synthetic drive-root write that must fail with HTTP 403. Finally it deletes only its own uniquely named fixture and checks that reading its accepted version either remains byte-exact or fails closed with provider 404. Earlier acceptance files are not modified. A wrongly broad permission could allow the test-only root file to be created and cause the test to fail; inspect and correct the grant rather than treating it as success.

Expected result: 2 tests passed, 0 failures, 0 skipped. Redacted results are written under ignored `test-results/m365-live/`. Copy reviewed redacted summaries into `docs/evidence/T156/`; include tested commit, UTC time, hashes, deleted-item outcome, assertions and remaining gaps. Do not copy tokens, secrets or download URLs. Ordinary CI/unit tests do not run this credentialed harness.

Most recent rerun: 2026-10-04 Riyadh time, tested working tree based on `5751c89ae00aaea7afe42117716cd4aca91d7f8c`, 2 passed / 0 failed / 0 skipped. Both designated repositories passed the private-file streaming hash/size check, exact-version roundtrip, external-edit isolation, outside-folder 403 and deleted-item fail-closed checks. See [per-run evidence](../evidence/T156/live-storage-2026-10-04-streaming.json). The remaining T156 checks are still open.

## Staff sign-in acceptance

Start the API with Entra variables and development authentication disabled. Open the frontend on the registered `http://localhost:4200` origin and complete MSAL redirect sign-in interactively. A user-initiated sign-in requests `prompt=select_account`; choose the intended staff account or “Use another account” when the browser has an unrelated SSO session. On return, MSAL processes the authorization response in `provideAppInitializer` before Angular Router startup, then restores the selected account and checks `GET /api/v1/me`; the UI does not load engagement data automatically. A disabled or unmapped identity returns 401. Check that an assigned user can read only its intended engagement and an unassigned user/cross-engagement request is denied. Confirm approved mutations require their scoped capabilities. Sign-out uses the matching redirect interaction, and the app clears its in-memory token and engagement drafts/data on navigation; this does not revoke an already issued access token server-side. A local PostgreSQL/Fastify test covers the self endpoint, inactive-user denial and denial of a lifecycle command to a user with read-only access. Angular MCP unit tests cover the UI session outcomes. The dated nonproduction Staff Fixture sign-in, engagement selection and scoped read results are recorded below. An admin-center login, API consent or storage roundtrip alone does not prove this flow. Browser-initiated session revocation and the wider acceptance matrix remain pending.

Current nonproduction handoff (2026-10-03): the existing Staff Fixture identity is mapped to a local `PREPARER` record and one synthetic `LEAD_INGESTION` engagement. It has one engagement membership and one scoped `ENGAGEMENT_READ` grant; no mutation capability was granted. The built-in browser reached that account's password step after selecting “Use another account.” The account owner must enter the password and complete MFA; do not store either in the repository or test evidence. No authenticated SPA response or workflow acceptance is claimed until the browser returns and displays the assigned engagement.

Browser recheck (2026-10-03): `pnpm verify:affected` passed on the current working tree (82/82 tests, server/type checks and Angular production build). The built-in browser exercised all 37 module screens and verified each module/view route while unauthenticated; all remained behind the staff identity gate and exposed no engagement data. The Staff Fixture sign-in is still at the password prompt, so `/api/v1/me`, assigned-engagement discovery and authenticated read/denial behavior have not yet been browser-accepted. This route sweep is not live identity acceptance.

## Failure diagnosis

| Symptom | Checks / response |
| --- | --- |
| Wrong tenant or account in PowerShell | Check `Get-MgContext`; disconnect and sign in to the intended tenant before mutations |
| Redirect mismatch | Match SPA platform and exact URI; current local setup uses `localhost:4200` |
| SSO returns to the SPA but no account becomes active | Ensure `handleRedirectPromise()` finishes during `provideAppInitializer` before Angular Router's initial navigation; do not defer redirect processing until a feature component is created |
| MSAL popup `timed_out` | This SPA uses full-page redirect interaction; verify the registered SPA redirect exactly matches `http://localhost:4200`, allow the browser to return to the app, and inspect the returned Entra/API error. Do not switch between popup and redirect APIs in the same app. |
| API 401 | Check API access token, tenant, v2 issuer, API client-ID audience, expiry, delegated scope and local `User` mapping |
| API 403 | Check membership, active scoped `ENGAGEMENT_READ` and mutation capability; global tenant role is not local business authority |
| Graph authentication failure | Check storage client ID, tenant and credential value/expiry; do not use the secret's key ID as its value |
| Graph upload 403 in approved folder | Check application-role consent, folder application grant, intended drive/folder and current credentials; inspect propagation before changing access |
| Root write succeeds | Runtime access is broader than the selected folder; stop acceptance, inspect this app's grants and correct the boundary |
| Version-content HTTP 400 | Current-version content is unsupported there; the adapter guards a current-item download using version identity/eTag/size plus SHA-256 checks |
| Historical version 404/hash mismatch | Do not substitute current bytes. Investigate version retention or external modification and preserve the recorded reference |
| Missing client repository | Production needs an active per-client PostgreSQL binding; environment defaults do not authorize production clients |
| HTTP 429 or provider outage | Preserve failure evidence; throttling/retry/reconciliation acceptance is pending, so do not claim guaranteed recovery |

Microsoft documents the [current-version content restriction](https://learn.microsoft.com/en-us/graph/api/driveitemversion-get-contents?view=graph-rest-1.0). The adapter permits only HTTPS SharePoint download redirects and does not forward the Graph bearer token to the preauthenticated URL.

## Credential and grant maintenance

Rotate the current acceptance credential before its inventory expiry: create a replacement on the storage app, store it directly in the restricted private file, restart any running service using it, and repeat live tests. After successful validation and confirming no other consumer uses the old credential, remove the old credential. Record new expiry and redacted evidence. Never rotate an unrelated app's existing secret.

Resource grants and app-role consent are independent. Before changing either, identify the exact storage principal and folder, inspect current grants, and record the intended access. Revocation testing should be bounded to this acceptance app/folders, record denial, restore only the same intended grant and verify recovery. This drill has not yet been performed.

Before reusing a folder for durable evidence, verify versioning, retention, ownership, sharing and client isolation. Hash/version checks detect substitution; they do not establish a regulatory records/retention policy. Keep acceptance fixtures separate from client records.

After any change, update [current-tenant.md](current-tenant.md), the relevant setup/configuration section, and [T156 evidence](../evidence/T156/tenant-readiness.md). Mark a check as pending when it was not executed. No recurring unattended administration or monitoring is configured by these guides.

Latest execution: commit `9f6b9e0daa10a25129475e5e7aad53d881108a76`, 2026-10-02, **2 passed / 0 failed / 0 skipped**. Both designated synthetic folders passed version roundtrip, external-edit isolation and outside-folder denial; this run deleted its own synthetic fixture and confirmed a 404 fail-closed response for its accepted-version read. See [redacted per-run evidence](../evidence/T156/live-storage-delete-2026-10-02.json). Earlier evidence is retained separately.

## Authenticated staff acceptance update — 2026-10-03

This update supersedes the earlier pending-password and unauthenticated-browser status above. In the built-in browser, the designated Staff Fixture completed Entra sign-in, `/api/v1/me` resolved to the active mapped PREPARER, and `/api/v1/me/engagements` exposed exactly its one synthetic `LEAD_INGESTION` engagement. Trial Balance imports, Materiality records, Review Notes and Commercial Proposals returned empty lists. Practice ledger access correctly returned 403 because no firm-wide Practice grant was assigned; the UI now displays that missing permission clearly. No write command, tenant permission change, Graph grant change or client record access was performed.

The API app registration was read-only checked and already requests v2 access tokens, matching server validation. The redirect callback now runs in Angular's async app initializer before Router startup. Local `pnpm db:migrate` applied the outstanding reviewed migration and `pnpm db:roles` restored the runtime role's least-privilege access to the session-revocation table; the table had no revocation records. `pnpm verify:task -- T019`, `pnpm verify:affected` (82/82 Vitest tests), Angular CLI MCP tests (48/48) and Angular CLI MCP build passed. No Entra registrations, permissions, credentials or SharePoint/OneDrive contents changed. Browser-initiated session revocation, token expiry, grant revocation/recovery, throttling, retention, client-bound workflow UAT and the broader T156 matrix remain pending. Earlier paragraphs recording the Staff Fixture at the password prompt remain historical; this dated acceptance supersedes them.

## Browser-initiated app-token revocation — 2026-10-03

The SPA Sign out action now calls the protected `/api/v1/me/revoke-sessions` endpoint using the active Entra bearer token, then clears local identity, engagement state and drafts before starting MSAL logout. The built-in browser returned to the signed-out workspace, and a local count confirmed one revocation record for the mapped Staff Fixture. The database cutoff invalidates previously issued AuditSphere API access tokens; it is not a Microsoft account logout or global refresh-token revocation. If the endpoint is unavailable, the app still clears local data and reports that the server could not confirm revocation. Unit, PostgreSQL cutoff, Fastify boundary, Angular sign-out and affected-project checks passed; see [T019 handoff](../evidence/T019/handoff.md#browser-initiated-session-revocation-closure--2026-10-03). Broader token-expiry, tenant-grant, throttling and storage-retention acceptance under T156 remains pending.

## Cached API token recovery — 2026-10-03

An API `401` can also mean the browser reused an Entra access token whose `iat` predates the app's persisted sign-out cutoff; the UI should not imply an unmapped identity before checking a fresh token. Internal identity, engagement-list, Fieldwork and Practice API requests now retry once with `acquireTokenSilent({ forceRefresh: true })` for the same active account and API scopes. The API still validates the refreshed token and checks the same local mapping, membership and grants. If the retry also receives `401`, access stays denied and the message asks the user to sign in with the designated Staff Fixture and have an administrator verify its local `(tenantId, entraObjectId)` mapping. No token, password or MFA data is displayed or logged by this recovery path.

Local state checked during this fix: the designated Staff Fixture is active with role `PREPARER`, its local tenant matches the configured API tenant, it has one membership and one scoped `ENGAGEMENT_READ` grant, and its existing revocation cutoff is earlier than the current check. The API readiness and identity configuration routes return successfully. Angular tests passed 58/58, the Angular CLI MCP build passed, and `pnpm verify:affected` passed (84/84 Vitest tests). The built-in browser is currently signed out after reload, so the refreshed-token roundtrip still needs user-operated sign-in; this is not post-change live identity acceptance.

## Staff identity error recheck — 2026-10-03

The user-visible “could not confirm an active staff identity” message was rechecked from a signed-out browser state. Selecting the already signed-in Staff Fixture account (auditp0-staff@easyguide.onmicrosoft.com) returned to AuditSphere with the active PREPARER identity and the single assigned synthetic engagement. Engagement selection succeeded. The local mapping is active and matches the API tenant; it has one membership and one current scoped ENGAGEMENT_READ grant. Client X (auditp0-client-x@easyguide.onmicrosoft.com) is a client persona, not the internal staff account, so the internal workspace must deny it. Practice can still be denied separately because it has no firm-wide Practice grant. The browser started signed out, so this confirms the fresh sign-in path and does not exercise stale-token forced refresh. If the error recurs while signed in as the Staff Fixture, record the displayed correlation ID and check the API's configured tenant, identity provider and local immutable object mapping without collecting the bearer token, password or MFA data.

T033 live cleanup check — 2026-10-04: `M365_ACCEPTANCE_ENV_FILE=.env.m365.acceptance pnpm test:m365:storage:live` passed 2/2 with zero skips. The test added provider-adapter staging cleanup against the existing synthetic SharePoint and OneDrive folders; it verifies exact-version/hash checks, guarded recycle-bin deletion and fail-closed follow-up reads. Only the test-created synthetic files were recycled. See [redacted T033 evidence](../evidence/T033/m365-graph-cleanup-2026-10-04.json). This does not prove the credentialed PostgreSQL maintenance-worker path or wider T156 scope.

T033 sweeper follow-up — 2026-10-04: `M365_ACCEPTANCE_ENV_FILE=.env.m365.acceptance pnpm test:m365:upload-cleanup:live` passed 1/1 with zero skips. The test used an isolated PostgreSQL 18.6 Testcontainers database and the actual upload-sweep function; for both providers, it claimed an expired synthetic `StoredObject`, verified/recycled the exact staged Graph item, committed `CLEANED`, and confirmed a 404 on follow-up read. Only the unique synthetic files in the designated acceptance folders were touched. This does not exercise the long-running worker process, persistent/production databases, retention or legal hold. See [redacted sweeper evidence](../evidence/T033/m365-upload-sweep-2026-10-04.json).

Current identity and Practice gate recheck — 2026-10-04: the built-in browser currently reports `auditp0-staff@easyguide.onmicrosoft.com` signed in and returns the single synthetic engagement. The active-staff-identity error is not present in this session. Client X and Client Y are client personas, not internal staff identities. Practice separately requires a firm-wide Practice capability, which this fixture does not have; do not treat that expected denial as an identity-mapping failure or widen its grant as part of sign-in troubleshooting. If the identity error recurs while using the Staff Fixture, reload once and verify API `AUTH_PROVIDER`, tenant, audience, and the local immutable `(tenantId, objectId)` mapping. Preserve the displayed correlation ID; never collect bearer tokens, passwords or MFA codes.

### 2026-12-16 � Administration overview

The overview uses local connection, capability, resource, template and workspace records. The transport configuration and mail permission checks are separate. Investigate pending or stale results through Tenant connection. Staff grant history describes local access only. The current implementation has no retained deployment epoch and reports missing safety state. Synthetic tenant tests cannot establish live consent, directory access, selected-site access or mail delivery.

### 2026-12-16 � Revoking a local grant

Review the specific client or firm grant in Users & Access, enter the reason and confirm the review. A second administrator must handle a change to the acting administrator. Use the engagement team workflow for an engagement assignment. Revocation affects local authority only. It leaves Microsoft directory membership and consent unchanged. If the selected firm changes, the affected staff member must sign in again.

## 2026-12-16 Reviewing a local assignment

In Users & Access, select an existing staff identity and review the displayed capability, scope and expiry. A local assignment does not change Entra roles, Microsoft groups or engagement membership. Directory status remains unverified. The affected staff member must sign in again after assignment or replacement.

A stale review requires a fresh preview. If the client has an independence hold, resolve it in acceptance before granting access. Review any missing or conditional clearance. Use a different administrator for self-changes. Group and engagement scope are unavailable through this command. No live Microsoft directory verification was performed.

## Graph mail retry decisions

For the durable outbound notification queue, check the attempt state and code
before asking an authorized sender to retry.

| Observed result | Operator action |
| --- | --- |
| `FAILED` with `GRAPH_AUTH_TIMEOUT`, `GRAPH_AUTH_UNAVAILABLE` or `GRAPH_AUTH_RESPONSE_INVALID` | Authorization failed before the mail request began. Resolve the provider issue, then record the reason for a manual retry of the existing message. |
| `UNKNOWN` with an unexpected `GRAPH_HTTP_2xx` or `GRAPH_HTTP_3xx` | Only HTTP 202 records acceptance. Check the provider trace and reconcile the existing attempt before considering another submission. A request ID alone cannot establish acceptance. |
| `UNKNOWN` after a submission timeout, ambiguous provider response or expired sending lease | Check provider evidence and reconcile the existing attempt. Do not create a replacement message or retry blindly. |

For older `FAILED` or `REJECTED` entries with unexpected 2xx or 3xx submission
codes, escalate for provider evidence review. Manual retry and commercial
re-arm are blocked. Migration 202612230004 also excludes previously re-armed
commercial messages from dispatch. An engagement retry queued before upgrade
moves to UNKNOWN without a provider call. Check the original submission when
reconciling it. Do not rewrite retained failures or create a replacement.

For repeated uncertain attempts, the first message receipt remains immutable.
Read the ordered attempt states and retained reconciliation actions for later
decisions. Only an evidenced NOT_SENT decision permits a subsequent manual
retry. A historical failure still marked FAILED or REJECTED requires escalation
outside the UNKNOWN workflow.

The commercial mail worker separately defers a failed preliminary authorization
check before it starts a delivery attempt. Existing unknown records still
require reconciliation. The change does not reclassify historical deliveries.

On 2026-12-20, `bun scripts/run-bun-tests.ts --integration tests/notifications.integration.ts`
reproduced an authorization timeout classified as unknown on base `433975e4`.
After correction, simulated authorization timeouts, transport errors, malformed
JSON and incomplete responses made zero mail submissions. Each recorded one
failed attempt and one successful attempt after explicit retry. A timeout
during submission stayed unknown and refused manual retry. PostgreSQL was
disposable and the provider was simulated. No external mail was sent.

A worker can lose the database write after the provider accepts a message.
Allow the original sending lease to expire and reconcile the resulting
`UNKNOWN` attempt against provider evidence. A missing local receipt alone
cannot justify a resend. On 2026-12-20 the [T037 recovery test](../evidence/T037/handoff.md)
confirmed a single simulated submission across a forced receipt write failure,
lease expiry and reconciliation. This did not exercise a live mailbox.

### 2026-12-20 · Historical archive copies

A copy can reference an earlier reviewed manifest. Compare its verification plan with the operation's manifest and target revision. A mismatch prevents display. The [local reviewer test](../evidence/UI/archive-copy-2026-12-20.md) exercised the blocked state and historical plan. If the destination drive is now known as a working library, use a different secondary archive target: the API refuses new requests and withholds the plan but retains historical operation evidence. The [local drive check](../evidence/C17/archive-working-library-2026-12-21.md) is not provider verification. Live permission readback and retention verification remain outstanding.

### 2026-12-20 · Initial administrator binding

The initial setup page checks its own setup session. A staff workspace session is unnecessary at this stage. If submission is interrupted, sign in again to check the recorded binding before retrying. A definite refusal clears the review and proof. Enter the proof only in the designated setup form.

[Local Chromium and PostgreSQL checks](../evidence/UI/initial-setup-2026-12-20.md) covered the open and closed screens with a simulated identity. Live tenant acceptance remains pending.

### Secondary archive target and staff changes

If a verification plan becomes unavailable, keep the original operation as historical evidence. Compare the current client target revision and its separate library with the destination originally requested. Check current engagement assignments, read grant dates and Entra bindings for the target tenant. The plan requires between 1 and 200 distinct eligible staff identities. Do not expand access just to obtain a plan. After an authorized change, request a new local plan against the current target.

[Local checks on 2026-12-21](../evidence/C17/archive-target-recheck-2026-12-21.md) covered target replacement, changed staff and mismatched permissions. Local identity bindings cannot confirm actual group membership, SharePoint permissions, file delivery or retention.

### Pages for file storage and the second archive

2026-12-26, verified locally only. Administration has **File storage** and **Second SharePoint archive**. The second page lists activated libraries and says why one cannot be
chosen. No permission changed. Neither page was used with a live tenant.

### Check of the archive library

2026-12-26, verified locally with a [simulated provider](../evidence/C17/archive-library-2026-12-26.md) only. The archive library has its own record and its own check, beside an active daily library.
A check counts for 24 hours with the present connection and consent. The newest check decides: a refused, interrupted or older check stops new destinations, new file lists and
the comparison list of an earlier request. Repeat the check to continue; destinations stay valid as long as the location is the same. Another location needs its own check, and each client needs its destination again.

The page names the reason of a refusal. Usual causes: the application has no access to the archive site, an ID belongs to another site or library, or the unrelated site
(`M365_SELECTED_SITE_NEGATIVE_CONTROL_URL`) is missing, is on another SharePoint address, or can be opened by the application. A library for daily work is always refused.

### Client binding for secondary archive destinations

After applying `202612210007_client_archive_target`, include the client's UUID as `clientId` in `POST /api/ui/records/archive-copy-targets`. A missing client returns 400. The administrator must have current firm-wide authority and the client must belong to that firm. Each client has its own revision sequence. Use the returned target ID for that client only.

Older firm-wide destinations have no proven client. Their operation history remains available, but a firm administrator must review the destination and register a new client-specific revision before another local copy request. Do not infer ownership from a previous copy or rewrite a retained revision. The [local verification](../evidence/C17/archive-client-target-2026-12-21.md) does not establish a verified SharePoint namespace or permission to upload.

### Secondary archive activation evidence

This describes the route `resources/activate-archive`, which no screen uses since 2026-12-26. Use the page above.

For `resources/activate-archive`, review the exact draft revision and its verified connection. The submitted capability ID must be the newest selected-site observation for this firm and tenant. A pending, failed, future or more than 24 hours old check cannot authorize activation. Confirm that the consent attempt and consent record match the draft, connection, tenant, administrator identity and consent time. The selected site, drive and root each need a successful Graph boundary read from the same observation time and runtime identity. A newer mismatched observation supersedes an earlier pass.

If verification is refused, resolve the mismatch and repeat the authorized selected-site check. Do not reuse an older capability ID. An activated archive drive cannot become a working library, and an existing working library cannot be activated for the secondary archive.

Activation records a local binding. It does not upload archive bytes, change Microsoft permissions or establish retention. [Local checks on 2026-12-21](../evidence/T156/handoff.md#2026-12-21--secondary-archive-activation-evidence) used synthetic identities and a simulated provider.

### Copy target activation binding

2026-12-21 · Apply migration `202612210008_archive_resource_binding` before enabling the updated API. Keep copy requests suspended during a mixed-version rollout or application rollback. Retain the migration and historical records.

A firm administrator must activate the exact secondary tenant, site, drive and root, then register the destination for each client. Supply the tenant UUID. Existing targets without an activation link require a new revision. Never backfill by matching names or paths. A new verification observation supersedes the previous proof, even for the same library. If a plan reports `archive.copy-resource-unverified`, check consent, the connection and draft revisions, and the latest selected-resource observations within 24 hours. After successful verification, activate again and register a new target revision before requesting a new plan. Prior evidence remains available to authorized readers.

These are local eligibility checks. They establish neither provider access nor successful copying, external permissions or retention.

## Workspace retry deadlines

On 2026-12-21, the local selected-site fixture exercised HTTP 429 and 503
during automatic workspace provisioning. For a throttled token request,
folder request or upload probe, check the operation's next attempt time.
The worker waits at least five minutes from the response and honors a
later Retry-After expressed as integer seconds or a standard GMT HTTP date.
Missing, invalid or unrepresentable values use the five-minute minimum.
A deferred operation has no active worker lease. The tenth unsuccessful
attempt requires operator review.

Rearming does not shorten the deadline. Cancellation stops the queued
work and retains the deadline for manual provisioning. Refresh the client
or engagement review after the indicated time. If probe cleanup fails,
investigate the residual file before retrying. The worker cannot guarantee
that a remote write failed just because its response was lost.

Apply migration `202612210010_workspace_provider_retry` before starting
the updated services. Drain older workers first. On rollback keep the
column and pause provisioning until outstanding deadlines have elapsed,
since older workers cannot enforce them. These checks cover synthetic
responses. Live tenant recovery and outbound delivery remain open.

### Administrator requests

A manual request can receive HTTP 429 or 503 before the first background
operation exists. On 2026-12-21 the local provider fixture reproduced an
immediate retry after such a refusal. Reopen the target review to see the
earliest retry time in UTC. The wait applies to the client's primary
workspace and its engagement folders, including new worker claims. Another
client can still proceed. A wait alone leaves the previous repository
verification intact. Before an operation exists, check the workspace
review for its deadline.

For queued provisioning, the operations list, exact lookup and command
review show the latest applicable time among the active workspace wait,
the operation's provider deadline and the worker lease. A manual wait
alone shows `RETRY_WAIT` without creating a lease. This is the earliest
time a new claim is possible. Quarantine and authorization checks still
apply. Refresh an outdated preview if the displayed deadline changes.
A saved command receipt continues to show the state at execution.

The service records the administrator, target, reason and UTC deadline
under `WORKSPACE_PROVISION_DEFERRED`. It never schedules a replay of the
manual request. Once the deadline passes, check persisted state and review
again before submitting. A concurrent change can invalidate the review.
Requests already in flight cannot be recalled.

Apply `202612210011_manual_workspace_retry` before updating the API or
worker. Drain old instances first. On rollback retain the nullable column
and keep both provisioning paths paused until outstanding deadlines expire.

### Monitoring uncertain deliveries

On 2026-12-21, the local engagement mail fixture showed one unresolved
submission after a simulated provider failure and zero after evidence-backed
reconciliation. The [worker gauges](../runbooks/queue-monitor.md#uncertain-external-outcomes)
separate engagement and commercial mail. Verify the sample time before
interpreting either count. Live mailbox checks and paging remain open.

### Workspace database permissions

If local provisioning fails with PostgreSQL 42501, confirm that the
development database has the current migrations and rerun
`bun --bun run db:roles` against that local database. Keep the API and
worker on their own logins. Do not switch either process to the migration
owner. Verify the [local role boundary](permission-matrix.md#local-workspace-database-roles)
with `bun --bun run verify:task -- T064`. Its provisioning fixture creates
an isolated database and uses a loopback Graph service. It does not
inspect or repair a deployed environment.

### Disabled commercial mail recovery

On 2026-12-21 two disposable worker sessions recovered one expired commercial
send exactly once with delivery disabled. Check migration
`202612210012_commercial_mail_expiry` and worker EXECUTE on
`public.expire_commercial_mail(timestamptz, integer)` if the commercial mail
pass reports a permissions failure. An expired lease leaves the result UNKNOWN.
Reconcile against provider evidence before taking further action. This exercise
used no tenant credentials and establishes no live send capability.

### Restricted commercial dispatch

On 2026-12-21 the isolated commercial mail integration reproduced PostgreSQL
42501 on notification discovery under the worker login and attempt review under
the API login. After applying `202612210013_commercial_mail_dispatch`, the
restricted worker submitted the frozen proposal to a simulated provider once
under contention. A revoked route remained blocked after review. A definite
refusal allowed a single reviewed retry through the restricted API. An ambiguous
response remained UNKNOWN and the API refused a retry.

Check [database permissions](permission-matrix.md#commercial-dispatch-and-operator-review)
and the migration before diagnosing a Graph outage. Leave uncertain messages
for reconciliation. This exercise did not use a real mailbox, tenant or consent.

### Secondary copy result checks

On 2026-12-21 the disposable archive fixture reproduced an unsupported
`OBSERVED` state on archive and workflow reads. Both summaries now report
`BLOCKED_EXTERNAL` when the result has no verifiable receipt support.
An exact read returning `archive.copy-result-unverified` requires investigation.
Keep the operation and obtain independent file and permission evidence.
Do not edit the status to clear the warning.

On 2026-12-22 the local AC-34 fixture exposed a missing workflow warning
for a retained bundle without an authorization transition. A unique receipt
can supply the archive copy status. If receipts conflict or an authorization
transition is invalid, investigate the history before relying on a summary.
No provider operation or permission change is authorized by this read.

For `archive.copy-plan-invalid`, compare the original reviewed manifest,
profile version, release, artifact and checkpoint references and client
workspace. If the primary workspace changed, request a new plan after review.
No live secondary library or retention label was exercised.

## 2026-12-22 · Selected-site binding observations

The worker's protected metrics now show recorded access failures, local
target drift, future test dates and the oldest currently verified test.
Follow the [binding runbook](../runbooks/queue-monitor.md#selected-site-repository-bindings)
to distinguish stale telemetry from stale verification evidence. Sampling
uses existing worker read permissions. It makes no Microsoft request and
does not refresh, revoke or grant access.

In local PostgreSQL with simulated Graph, one failed upload probe remained
visible when a newer draft was added. A replacement active connection caused
both older bindings to be reported as drifted. Rolling back the simulated
replacement cleared drift and retained the upload failure. Live tenant
verification, the retest interval and production notification delivery remain
open under D08.

## Selected-site capability after a recheck

Verified locally on 2026-12-22 with simulated Graph. The tenant capability
table uses the latest selected-site observation for the firm and tenant.
A recheck records a block before contacting Graph. If the control site
unexpectedly allows access, the block remains even after the request ends.
The diagnostic `boundary-verification-in-progress` alone cannot tell you
whether the probe is still running.

Review the selected site, library, root and unrelated control site. Resolve
the access issue and repeat the specific resource check. A general capability
refresh cannot restore a prior pass. A `selected-resource-verification-mismatch`
requires checking the current connection, consent, Sites.Selected permission,
probe result and observation time. Activation independently checks the bound
resources and freshness. Live tenant acceptance and D08 remain open.

## 2026-12-22 · Rechecking an engagement after a connection change

A previous VERIFIED result belongs to the original engagement binding.
Reviewing the client workspace on a replacement connection does not transfer
that result, even when Microsoft returns the same drive and folder IDs.

If the administrator review reports a different working repository binding
or automatic provisioning reports `pbc.binding-conflict`, have the Microsoft
365 administrator compare the retained workspace, connection revision,
tenant, site and drive with the intended target. Known conflicts stop before
the provider call. Publication also checks the engagement folder and PBC
folder returned by the provider. Preserve the old evidence. Do not delete
or edit the binding, widen permissions or retry against a substitute site.
Escalate an intended change to the tenant and records owners for an approved
transition. For an unchanged target, use the existing reviewed recheck and
verify its new result.

Local PostgreSQL and simulated Graph reproduced the replacement-connection
case. The refused recheck left the prior evidence unchanged. No live
credential rotation, site access or tenant approval was tested.

## 2026-12-22 · Stale workspace and repository status

The administrator list and target review compare prior successes with the
current active, consent-verified site configuration. A READY workspace must
still match the connection revision, tenant, site, library and configured
root folder and have a client folder. A VERIFIED engagement also needs that
current workspace and a binding for the same workspace and connection scope.

STALE means that the earlier success cannot establish current access. The
original test date stays visible. A failed test remains FAILED. These reads
use PostgreSQL only. They cannot confirm a live SharePoint grant.

Check the active configuration before reviewing the client workspace.
Refresh open reviews after an upgrade or a location change. Old review
tokens no longer authorize provisioning. A new client review can restore
READY while the engagement remains STALE. In that case follow the
[connection change guidance](#2026-12-22--rechecking-an-engagement-after-a-connection-change).
Do not transfer a capability result to a replacement connection.

The local integration fixture uses simulated Graph and a disposable
database. No live tenant configuration was changed.

## 2026-12-22 · Finding later engagement repositories

In **Client and engagement workspaces**, the administrator overview shows up
to 25 clients and the first 25 engagements for each client. **More engagements**
opens the second page for that client. Use **Previous engagement page** or
**Next engagement page** to browse the history. **Back to client workspaces**
returns to the original client page. Changing pages closes the selected review.
After a lost provisioning response, refresh persisted status before navigating
or retrying.

The administrator endpoint accepts an optional client ID. Without it, the
zero-based page selects clients. With it, the page selects engagements for
one primary workspace in the administrator's firm. Every page orders
engagements by creation time and then ID. Listing and reviewing do not make
Graph calls or change access. An earlier server without the new pagination
metadata cannot offer the extra pages. Update the API and UI together.

The local test used 2,501 synthetic engagements for one client and checked
that another client's rows remained available. Automated Chromium opened
a later review on desktop and mobile widths. No live tenant was used.

## Client workspace readiness totals

Open **Administration → Client workspaces**. **Ready on the active site**
counts primary workspaces with a saved ready state and a remote item on
the active connection, tenant, site, library and root folder. **Needs
attention** includes every other saved primary workspace. If there is no
eligible active site, all saved primary workspaces need attention. Clients
without a workspace do not contribute to either count.

Choose **Review client workspaces** to inspect individual records. After
a connection change, even an unchanged folder can show as stale. Compare
the current site and folder before provisioning. Refresh the overview if
provisioning finished while it was open. The totals read local records
and do not test live access or grant permissions.

## Application identity at the Graph boundary

Both the selected-site and mail adapters inspect the application identity on the response from their configured token endpoint. At least one of `appid` or `azp` must be present. Every supplied identifier must name the configured application. Delegated scopes and an explicit identity type other than `app` block use. Selected-site checks also reject an expired or invalid expiry and an invalid or future `nbf`. Check the configured application and clock before requesting a fresh verification. Never copy a token into an incident record.

The selected-site adapter requires exactly the Sites.Selected role and checks both the resource token and the separate control token. Mail retains its separate Exchange-scoped policy and rejects application roles. Do not add roles to remedy a blocked check.

On base `c665455` a synthetic conflicting application identity returned HTTP 200 during boundary verification and the simulated mail send did not reject it. Local regression tests check rejection before resource reads or mail submission. A conflicting control token stops after the site, drive and root reads, before a control read or passing evidence. Matching identifiers and a single authorized identifier remain supported. This is simulated evidence only. Live grant and unrelated-site denial verification remain outstanding.

## Graph mail authorization lifetime

For a new mail attempt, `GRAPH_MAIL_TOKEN_MISMATCH` may indicate a missing or incorrect Graph audience, an invalid or expired `exp`, or a future or malformed `nbf`. Check the configured application, clock and token endpoint. The mail adapter requires a positive integer `expires_in` in seconds. It uses the earlier of that lifetime and the token expiry and refreshes cached authorization within 60 seconds of that limit. A failed authorization check occurs before submission. Do not change permissions or forward token contents to diagnose it.

The selected-site and mail adapters accept the same Graph audiences and validity window. Each retains its own role checks. These checks apply to direct application token responses only. They do not authenticate staff sessions or prove mailbox delivery.
