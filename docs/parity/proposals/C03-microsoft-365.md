# C03 Microsoft 365 setup: build proposal

Status: approved by the owner on 2026-12-16 with one instruction: make setup the easiest possible. The
"Easiest setup" section below records how, without weakening the source's security model.
Decision D-P3 stands: build it, and record live acceptance against a real tenant as not performed.

## What the source does

The source (`src/AuditSphereOps.Application/Microsoft365`, `Documents/ClientSharePointSites.cs`,
`Documents/EngagementWorkspaceProvisioning.cs`, `Infrastructure/Providers/Graph*.cs`, about 7,000 lines)
runs Microsoft 365 as an administrator control plane, not as fixed configuration:

1. **Installation and bootstrap** (`/api/setup/session`, `/api/setup/bootstrap`): the deployment names one
   approved Microsoft identity; that person signs in once and becomes the first firm Administrator.
2. **Tenant connection** (`/administration/microsoft365`, `prepare`, `connect`, `verify`,
   `/auth/m365-consent/callback`, `/auth/m365-consent/identity-callback`): a reviewed setup draft becomes an
   immutable connection revision. Admin consent is a one-use, hashed correlation; a second sign-in leg proves
   who consented (tenant and object id only are kept). Wrong tenants, replays and outside identities fail closed.
3. **Capabilities**: seven, each verified on its own and never implying another: sign-in, directory read,
   selected site, outbound mail, tenant user provisioning, guest invitation and group membership. Each is a
   separate Entra app identity with a certificate and exactly one Graph application role; a token carrying any
   other role is refused. A capability is usable only while it is switched on for the deployment and its latest
   verification for that exact tenant is current. Privileged directory-role administration is never supported.
4. **Selected SharePoint resources and folder templates** (`resources/save|verify|activate|activate-archive`,
   `templates/save|approve`): the administrator records the site the app may use (Sites.Selected), proves
   access with a disposable write and read-back, and approves versioned folder templates. The default layout is
   `/Client Name/Engagement Year/01-05`.
5. **Client sites and engagement workspaces** (`client-sites/*`, `workspaces/*`, `operations/{id}`,
   `operations/{id}/resume`): an isolated worker keeps one SharePoint site and staff group per client, reconciled
   every five minutes behind its own switch. When a Partner activates an engagement, its folder tree is created
   from the approved templates and its intake folder is tested. Every Microsoft change is a durable external
   operation (requested, authorized, dispatching, accepted, failed, unknown, reconciled, bound) with a stable
   idempotency key, never in the same transaction as the local write, and resumable by an administrator.
6. **Outbound mail authorization evidence** (`mail-authorization-evidence/enroll`): outbound mail stays
   unverified until the administrator enrolls signed evidence that the mail app is limited to its approved
   mailboxes (an Application Access Policy or Exchange RBAC scope). Sending refuses without it.

Directory search, user binding and user, guest and group provisioning (`/administration/directory/*`) use the
same capabilities but belong to C02 staff administration and are left for that decision.

## What AuditSphereJS has today

One Entra app with a client secret (`M365_TENANT_ID`, `M365_CLIENT_ID`, `M365_CLIENT_SECRET`) stores every
document in one fixed practice drive and folder (`M365_PRACTICE_DRIVE_ID`, `M365_PRACTICE_FOLDER_ID`,
`platform/graph-storage.ts`, `platform/repository.ts`). A second app with a secret sends notifications
(`M365_MAIL_*`, `platform/notifications.ts`) with no mailbox-scope evidence. Staff sign in through the
server-side Entra session (D-P2). None of the admin screens in `apps/ui/src/app/features/admin`
(`bootstrap`, `tenant`, `tenant-setup-editor`, `sharepoint`, `workspaces`) have a server.

## Proposed choices

| Choice | Proposed | Alternative and why not |
| --- | --- | --- |
| App identities | One Entra app per capability, certificate only, exactly one Graph role each, as the source. Certificate and key files come from a mounted secret path named in configuration and are never stored in the database. | Keep one app with a client secret: simpler to register, but one leaked secret then reaches every capability. That weakens the source's security model, so I don't recommend it. |
| Existing configuration | The current env-configured storage and mail keep working until a tenant is connected and verified through the new screens; after that, new work uses the verified connection. | Switch at once: would break any deployment that has no tenant connected yet. |
| Outbound mail gate | Enforced for a tenant connected through the new screens, as the source. Deployments still on env configuration send as today until you connect a tenant. | Enforce everywhere now: stops notification mail until evidence is enrolled. Never enforce: keeps a mail app with no proven mailbox limit. |
| Client sites | Build the per-client site worker behind its own switch, off by default, as the source. | Skip it: engagement folders in the selected site still work without it. |
| Document storage | Provisioning creates and records each engagement's folder bindings. Moving uploads from the fixed drive to those bindings touches fieldwork (Codex's area), so that switch is agreed with Codex and done separately. Existing files stay where they are. | Migrate existing files: not in the source, and risks evidence integrity. |
| Testing | Integration tests run against a local stand-in for the Microsoft sign-in and Graph endpoints, checking the exact requests and refusing unexpected ones. Live acceptance in your tenant is a manual step for you, recorded as not performed. | None: a real tenant isn't available here. |

## Easiest setup (owner instruction, 2026-12-16)

- **One setup script.** `scripts/m365/setup.ts` registers the Entra apps for the capabilities switched on,
  creates each certificate locally, grants each app its one Graph application role, and writes the deployment
  configuration (app ids and certificate paths, never key material in the database). It prints the one admin
  consent link the setup screen also shows. Re-running it is safe: it finds and reuses what it made before.
- **Only what's needed is on by default.** Sign-in, selected site and outbound mail. Directory read, tenant user
  provisioning, guest invitation and group membership stay off until switched on (they belong with C02), and the
  per-client site worker stays off.
- **No change until connected.** The env-configured storage and mail keep working until a tenant is verified.
- **As built (D-P56, D-P59, D-P60):** `bun run setup:m365` (`scripts/m365/setup.ts`) registers three tagged
  single-tenant apps (sign-in, SharePoint with Sites.Selected on the one chosen site, and mail with no Entra
  permission), writes client secrets only to the private environment file, and prints the Exchange commands that
  scope Mail.Send to the one sender. The runtime uses client secrets rather than certificates (D-P56, D-P57).
  Dedicated client sites were not built (D-P59), and signed mail evidence was replaced by a send-time token check
  (D-P60).
- **Not done:** merging the capabilities into one app with one client secret. It would save registrations, but
  one leaked secret would then reach every capability, which the owner's instruction not to weaken security rules out.

## Delivery order

Each step is a separate push to main with its migration, tests, CI shard entry and parity notes.

1. Installation bootstrap and setup session.
2. Tenant setup draft, connection revision, admin consent and identity callbacks, per-capability verification,
   and the administration workspace read.
3. Selected SharePoint resources, verification by disposable write and read-back, activation, archive
   activation, and folder templates with approval.
4. Durable external operations with resume, engagement workspace provisioning on activation, and the workspace
   reviews.
5. Client sites and staff groups behind their switch, with the request and review routes.
6. Outbound mail authorization evidence, the send-time gate, and the setup script.

## What you'd need to do for live acceptance

Run the setup script once as a tenant administrator, choose the SharePoint site for the app, then follow the
setup screens. Everything else is done by the script and the screens.
