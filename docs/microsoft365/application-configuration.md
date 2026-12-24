# Configure AuditSphereJS for Microsoft 365

Last reviewed: 2026-10-04. Variable names below are checked against `.env.production.example`, `platform/config.ts`, `platform/entra.ts`, `platform/repository.ts` and `platform/notifications.ts`.

## Identity and storage variables

Use a private local environment file or server secret manager. Preserve database/Redis configuration. Never place a server secret in Angular assets, committed examples, screenshots or CI artifacts.

| Variable | Value / meaning |
| --- | --- |
| `AUTH_PROVIDER` | `entra` |
| `DEV_AUTH_ENABLED` | `false`; production also rejects any `DEV_AUTH_TOKEN` |
| `M365_TENANT_ID` | Intended tenant UUID; shared by staff identity and storage |
| `ENTRA_API_AUDIENCE` | API application/client UUID for the selected v2 access token |
| `ENTRA_API_SCOPE` | `access_as_user` |
| `ENTRA_BROWSER_CLIENT_ID` | SPA application/client UUID |
| `ENTRA_BROWSER_API_SCOPE` | `api://<API client UUID>/access_as_user` |
| `ENTRA_BROWSER_REDIRECT_URI` | Exact SPA redirect, locally `http://localhost:4200` |
| `ENTRA_WEB_CLIENT_ID`, `ENTRA_WEB_CLIENT_SECRET` | Confidential web application used by the staff UI's server-side Microsoft sign-in (authorization code with PKCE); set all three `ENTRA_WEB_*` values together or none, in which case `/auth/sign-in` answers 503 |
| `ENTRA_WEB_REDIRECT_URI` | Exact web redirect ending in `/auth/signin-oidc`; HTTPS, or `http://localhost`/`127.0.0.1` outside production. The callback maps the `tid`/`oid` claims to an existing active user only and never creates one |
| `ENTRA_SIGNING_AUTH_CONTEXT` | ID (`c1` to `c99`) of the Conditional Access authentication context that a Partner satisfies before signing an audit report; without it no report is signed in production (docs/parity D-P77) |
| `WEB_ORIGIN` | Matching frontend origin; production requires HTTPS. The API and the worker need the same value: the worker builds the sign-in links of client contacts with it |
| `PORTAL_SECOND_STEP_KEY` | API only: at least 32 random characters, from which the keys of the client contacts' sign-in apps are derived. The API does not start in production without it. Keep a copy in the secret manager and apart from database backups; a lost or changed value means a new phone set-up for every contact |
| `STORAGE_PROVIDER` | `graph` |
| `M365_CLIENT_ID` | Separate storage application/client UUID, not the SPA/API UUID |
| `M365_CLIENT_SECRET` | Storage credential value from private configuration |
| `SHAREPOINT_DRIVE_ID`, `SHAREPOINT_FOLDER_ID` | Verified evidence fixture drive/folder |
| `ONEDRIVE_DRIVE_ID`, `ONEDRIVE_FOLDER_ID` | Verified working-file fixture drive/folder |
| `M365_TEMPLATE_ASSETS_DRIVE_ID`, `M365_TEMPLATE_ASSETS_FOLDER_ID` | Optional non-production fallback for firm-private approved template artwork; never reuse a client evidence/working folder |
| `NOTIFICATION_PROVIDER` | `disabled` by default; `graph` only after the separate Mail.Send app and mailbox are approved |
| `M365_MAIL_TENANT_ID`, `M365_MAIL_CLIENT_ID`, `M365_MAIL_CLIENT_SECRET` | Private credentials for a mail-only Graph application; never reuse the file-storage app registration |
| `M365_NOTIFICATION_SENDER` | Dedicated, licensed sender mailbox authorized for that mail-only application |

Graph notification dispatch is disabled in the current tenant: no `Mail.Send` consent or dedicated sender is recorded. Do not set `NOTIFICATION_PROVIDER=graph` until an administrator has reviewed and separately consented the mail-only application. The mail-only application holds no Entra application permission: Exchange role-based access for applications scopes `Mail.Send` to the sender mailbox, and the provider refuses, before `sendMail`, any token that carries an application role or names another tenant or app (`GRAPH_MAIL_TENANT_WIDE`, `GRAPH_MAIL_TOKEN_MISMATCH`; docs/parity D-P60). `bun run setup:m365 --sender …` registers it and prints the Exchange commands. Email remains outside database transactions; retries are manual after a definite provider rejection. A timeout or server-side error becomes `UNKNOWN` and cannot be resent until a billing/approver reconciliation records evidence. A Graph HTTP 202 records provider acceptance only, never recipient delivery.

The production startup validator currently requires all four drive/folder variables. However, production repository resolution requires an active PostgreSQL `ClientRepository` binding for the exact `firmId`, `clientId`, `purpose` and `provider='graph'`. Migration `202610020007_repository_scope` adds a composite foreign key so the stored firm and client must belong together; the PostgreSQL integration test verifies a mismatched pair is rejected. Migration `202610020008_role_grant_scope_fks` applies the same firm/client/engagement hierarchy checks to scoped authorization grants, and its Testcontainers fixture rejects a client or engagement paired with a different owner tuple. Environment folders are a development fallback only; setting them does not provision production clients. Use `purpose='evidence'` for SharePoint and `purpose='working'` for OneDrive. Client repository provisioning/admin UI is not a completed workflow; do not assume setting tenant configuration creates those records. These schema checks do not prove live SharePoint/OneDrive acceptance or provision a tenant repository.

Approved firm template artwork, registration material, credentials, team CVs, signature images and seals use a distinct firm-private `FirmRepository` row with `purpose='template-assets-private'` and `provider='graph'`. Production resolution fails closed if that binding is absent; the optional `M365_TEMPLATE_ASSETS_*` environment pair is only a non-production fallback. Provision a dedicated private folder and its own resource-specific selected-folder `write` grant before live Graph asset acceptance. Never point this binding at either client evidence/working folder or the Practice receipt folder. The current acceptance tenant has no such folder binding or Graph grant; template asset integration currently uses a scoped fake Graph provider with PostgreSQL Testcontainers.

The opt-in T036 provider check reads `M365_ACCEPTANCE_TEMPLATE_ASSETS_DRIVE_ID` and `M365_ACCEPTANCE_TEMPLATE_ASSETS_FOLDER_ID` from the restricted `.env.m365.acceptance` file. These acceptance-only IDs are separate from the API runtime's `M365_TEMPLATE_ASSETS_*` fallback and do not provision a production `FirmRepository`. Run `bun --bun run test:m365:template-assets:live` only after checking that the dedicated folder's selected permission grants `write` to the storage app and no broader repository. The test records hashes rather than names, IDs, file bytes or credentials, and recycles its generated fixture.

The server reads environment configuration at startup and caches provider clients. Restart affected API/worker processes after identity or credential changes. Loading the acceptance harness's environment file does not change the separately running API.

For local browser sign-in, `.env` is the API runtime configuration. The default `bun --bun run setup:local` profile selects development authentication, so a Microsoft token will be rejected until the local API is explicitly switched to Entra. `.env.m365.acceptance` contains the separate Graph storage-test credentials and does not configure the running API's identity provider. For the current nonproduction tenant, use the public values in [the tenant inventory](current-tenant.md) and set:

```dotenv
AUTH_PROVIDER=entra
DEV_AUTH_ENABLED=false
M365_TENANT_ID=<tenant UUID from current-tenant.md>
ENTRA_API_AUDIENCE=<API client ID from current-tenant.md>
ENTRA_API_SCOPE=access_as_user
ENTRA_BROWSER_CLIENT_ID=<SPA client ID from current-tenant.md>
ENTRA_BROWSER_API_SCOPE=api://<API client ID from current-tenant.md>/access_as_user
ENTRA_BROWSER_REDIRECT_URI=http://localhost:4200
WEB_ORIGIN=http://localhost:4200
```

Restart `bun --bun run dev` after changing `.env`. Before signing in, `GET http://localhost:3000/api/v1/identity/config` must report `provider: "entra"`, the expected tenant and SPA client IDs, the API scope, and the registered `http://localhost:4200` redirect. If it reports `development`, the API process has not loaded the Entra settings. The local staff mapping must use the same tenant ID and the designated staff fixture's immutable Entra object ID; a successful Microsoft redirect alone does not prove that mapping.

The Angular SPA uses MSAL full-page redirect login and logout with authorization code + PKCE. `restoreSession()` awaits `handleRedirectPromise()` before any interactive request and then checks the returned account through `/api/v1/me`. A user-initiated sign-in sends `prompt=select_account` so an existing browser SSO session does not silently substitute a different staff or admin account. Do not combine popup and redirect interactions in this app. A redirect to Entra can succeed while `/api/v1/me` still returns 401 when the immutable tenant/object identity is not mapped to an active local `User`; do not resolve that denial by granting a business role implicitly.

## Staff assignment

Map the intended staff identity to `User.tenantId` and `User.entraObjectId`, using the immutable Entra object ID, not email alone. Add membership for the intended engagement and current scoped role grants, including `ENGAGEMENT_READ`; mutations need their own capabilities. Tenant Global Administrator status does not create local partner, reviewer or finance authority.

For the identity binding only, use the operator CLI after independently verifying the tenant object ID and the exact existing local user:

```powershell
bun packages/server/scripts/map-entra-identity.ts --local-user-id <existing-local-user-uuid> --tenant-id <tenant-uuid> --object-id <entra-object-uuid>
bun packages/server/scripts/map-entra-identity.ts --local-user-id <existing-local-user-uuid> --tenant-id <tenant-uuid> --object-id <entra-object-uuid> --apply
```

The first invocation is a dry run. `--apply` only binds an existing active `User` to the configured `M365_TENANT_ID` and immutable Entra object ID. It never creates users, memberships, role grants or business permissions, never changes the local role, and refuses inactive, already-bound, unknown or conflicting accounts. Repeating the exact mapping is idempotent. Restrict command history and operational records as appropriate for staff identifiers. Create engagement membership and least-privilege capability grants separately through the reviewed provisioning process; do not infer them from Entra directory roles. Do not use the tenant administrator identity for acceptance unless it is explicitly approved as the intended local test principal and its scope is bounded to synthetic data.

The backend validates tenant, v2 issuer, audience, RS256 signature, expiry and delegated API scope before looking up the local user. It binds `(tenantId, entraObjectId)` to an active local `User`; setting `User.active=false` immediately denies `/api/v1/me` and engagement routes with 401. The authenticated user's self endpoint returns only local ID, email and active status. Engagement routes additionally require local membership and current scoped grants; missing membership or grant returns 403. Directory administrator claims do not grant local partner, reviewer or finance authority. Use a bounded nonproduction identity fixture for acceptance. On an API 401, the SPA retries once after silently forcing MSAL to acquire a fresh token for the same account and scopes; a second 401 remains denied and requires staff-mapping review. This handles a cached API token invalidated by app-level session revocation without granting access or changing tenant configuration. No self-service provisioning screen is claimed.

## Private credentials

The current Graph adapter uses OAuth client credentials with a client secret. Certificate/managed-identity support must be implemented and verified before selecting it for this application; their availability in Graph PowerShell does not mean the runtime adapter supports them.

For local acceptance, `.env.m365.acceptance` is ignored by Git and restricted to the current Windows user. Verify without displaying its contents:

```powershell
git check-ignore .env.m365.acceptance
Get-Acl -LiteralPath .env.m365.acceptance | Select-Object Owner,AreAccessRulesProtected,AccessToString
```

The existing short-lived credential expires on **2026-10-08 at 22:16:16 UTC**. Rotate through the storage app only; update the private file directly and retain the value outside terminal output/history. Record the new expiry and verification date in [the inventory](current-tenant.md). Use a deployment secret manager for an eventual production environment. No production deployment is currently requested.

## Acceptance-only variables

The live harness uses distinct folder variables so a normal application environment cannot accidentally select its repositories:

```dotenv
M365_ACCEPTANCE_NONPRODUCTION=1
M365_TENANT_ID=<tenant UUID>
M365_CLIENT_ID=<storage client UUID>
M365_CLIENT_SECRET=<private value; never commit>
M365_ACCEPTANCE_SHAREPOINT_DRIVE_ID=<verified test drive>
M365_ACCEPTANCE_SHAREPOINT_FOLDER_ID=<verified test folder>
M365_ACCEPTANCE_ONEDRIVE_DRIVE_ID=<verified test drive>
M365_ACCEPTANCE_ONEDRIVE_FOLDER_ID=<verified test folder>
```

Supply the path using `M365_ACCEPTANCE_ENV_FILE`. The harness uses dotenv without overriding pre-existing process variables; run from a clean shell or remove conflicting M365 variables before selecting a tenant. Keep secrets and preauthenticated download URLs out of evidence and public build assets.

The direct storage-adapter acceptance uses `bun --bun run test:m365:storage:live`. To exercise the actual PostgreSQL upload sweeper with Graph, run `bun --bun run test:m365:upload-cleanup:live`; it starts an ephemeral PostgreSQL 18.6 Testcontainers database and writes only unique synthetic files into the two designated acceptance folders. Both commands require the explicit nonproduction gate above; neither is part of CI. The sweeper acceptance records hashes and provider outcomes, never credentials or provider item IDs.

## Engagement directory registration (2026-12-15)

Partner risk acceptance records the private five-category taxonomy in PostgreSQL. With Graph selected, the initial state is `WAITING_FOR_BINDING` when no active evidence binding exists for that firm and client, or `PENDING_PROVIDER` when one does. Neither value confirms remote provisioning. The receipt is immutable. Do not use a category prefix as a Graph folder ID or a permission grant.

The local PostgreSQL test exercised the missing binding without network traffic. No permission, tenant setting, repository binding or client grant was changed. Live folder creation and provider retry remain unverified.
