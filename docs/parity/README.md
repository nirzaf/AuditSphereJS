# AuditSphere → AuditSphereJS parity register

**Status: CURRENT** · started 2026-12-14 · source `nirzaf/AuditSphere` `master` 693fb4d6 · destination `nirzaf/AuditSphereJS` `main`.

This register replaces percentage claims with a per-capability record. It is the Phase 0 output recommended by the 2026-12-14 parity audit (`AuditSphereJS_vs_AuditSphere_Audit_2026-12-14.md`, supplied by the owner). Audit claims were re-checked against the code at the heads above; where this register and the audit differ, the register states what the code shows.

Historical files stay as they are: `docs/requirements/CURRENT.md` (v2.1, byte-locked) and `docs/migration/*` are not edited. The source's current functional baseline is Revision 2.3 (`docs/requirements/auditsphere-requirements-index-current.md` in the source repository); the v2.1 → R2.3 crosswalk is row P0-2 below.

## 1. Owner direction

- Implement every AuditSphere feature in AuditSphereJS (owner, 2026-12-14).
- The UI and UX must match AuditSphere exactly: layout, navigation, colours, typography, spacing and components (owner, 2026-12-14).
- Commit and push to `main` step by step, at least once an hour (owner, 2026-12-14).

## 2. Surface at the reviewed heads

| Surface | AuditSphere (.NET) | AuditSphereJS today |
| --- | --- | --- |
| Angular routes | 108 (`source/routes.tsv`) | 3 lazy roots; 40 catalogue workspaces in `apps/web/src/module-catalog.ts` |
| HTTP operations | 859 in `contracts/auditsphere-openapi.json` (`source/operations.tsv`); 837 under `/api/ui/*` | 144 in `packages/contracts/openapi.json`, under `/api/v1/*` |
| Contract schemas | 1,711 | Zod schemas in `packages/contracts/src` |
| Persistence | 357 EF Core `DbSet`s; 367 migrations | 85 Prisma models; 76 migrations |
| Angular code | ~81,000 lines of feature/core TypeScript (`source/summary.json`) | ~2,400 lines |
| Backend code | ~155,000 lines of C# outside migrations | ~12,500 lines of TypeScript outside generated code |

Counts are inventory, not completeness. Regenerate the source side with `bun scripts/parity/source-inventory.mjs <AuditSphere checkout>`.

## 3. How identical UI is achieved

Both applications use Angular 22 with Material/CDK. The source UI (`src/AuditSphereOps.Ui`) is a self-contained SPA that talks only to its own same-origin `/api/ui/*` contract, a cookie session (`GET /api/ui/session`, `POST /api/ui/sign-out`) and the XSRF header Angular's `HttpClient` sends. Rewriting 108 screens by hand to "look the same" would drift. The destination therefore:

1. **Ports the source Angular application into `apps/web`** — shell, tokens (`styles.scss`), navigation, core services and each feature folder — so layout, colours and components are identical by construction.
2. **Serves the source `/api/ui/*` contract from NestJS.** Each endpoint is an adapter over a destination domain service; business rules stay in `packages/server/src/modules/*`, never in controllers or Angular. The source OpenAPI document is the acceptance contract for request and response shapes.
3. **Retires the current catalogue screens** (`module-catalog.ts`, `module-workspace.*`, the 22 session-only preparation forms) once their ported replacements are connected. Existing `/api/v1/*` routes stay until nothing uses them.

The source UI is ported in feature slices. A slice counts only when its screens load real persisted data through the destination API, with authorization, versions and audit on every command.

## 4. Capability register

Status values: **Done** (destination implements it and tests prove it), **Partial** (real code covers part of the source behaviour), **Missing** (no destination implementation), **Prep-only** (destination screen keeps a session draft only). UI is "Not ported" until the source screens run in `apps/web`.

| # | Capability | Source routes / operations | Destination today (verified in code 2026-12-14) | Domain | UI | Phase |
| --- | --- | --- | --- | --- | --- | --- |
| C01 | App shell, session, navigation, global search, profile | shell, `profile`, `search`; `/api/ui/session`, `sign-out`, `workspace-availability`, `search`, `profile` | Source UI ported as `apps/ui`. Cookie session: `/auth/sign-in` (development identity), `/api/ui/session`, `/api/ui/sign-out`, `StaffSessionGuard` with session-bound XSRF. `/api/ui/workspace-availability` (lists only ported destinations the user can read). `/api/ui/me/profile` GET and PUT served (`platform/ui-profile.ts`, new `UserProfile` table keyed by user because a user here can belong to several firms; roles list the engagement roles the user currently holds on readable engagements, where the source listed role-grant names). `/api/ui/search` served for clients, engagements and pages (`platform/ui-search.ts`); pages are offered only where their workspace is served, and PBC, lead, invoice, library, workpaper, package, document and evidence hits join as those workspaces land. Server-side Microsoft sign-in served (`platform/staff-oidc.ts`): `/auth/sign-in` starts the authorization code flow with PKCE, state and nonce in a signed one-time HttpOnly cookie scoped to `/auth/signin-oidc`; the callback verifies the id_token's issuer, audience, nonce, tenant and object ID, maps only an existing active user (`tenantId`, `entraObjectId`), refreshes the display name from the `name` claim as the source does, and sends an unmapped or inactive identity to `/auth/access-not-assigned` (403 page, no sign-out form because no local session exists). Settings `ENTRA_WEB_*` are all-or-nothing. The source's proof-backed initial administrator path waits on C03. Live acceptance against the real tenant has not been run | Partial | Shell, profile and search served | U1 |
| C02 | Administration: users and grants, groups, directory, oversight access, project progress | `admin/*` 7 routes; `administration` 55 ops | Role grants, staff access and session revocation exist; no administration screens | Partial | Not ported | 6 |
| C03 | Microsoft 365 tenant setup, consent, selected resources, provisioning | `setup/microsoft365`, tenant connection; `/api/setup/*`, `/auth/m365-consent/*` | Entra validation and Graph document storage only | Partial | Not ported | 6 (owner decision D-P3) |
| C04 | Portfolio and client directory, client profile, contacts, relationships | `portfolio`, `clients/*`; `portfolio` 9, `clients` 47 ops | Client directory, profile, parent, contacts (`commercial/directory.ts`, `contacts.ts`). `/api/ui/portfolio/workspace` and `/export` served (`practice/portfolio-ui.ts`); holds, operations, candidates, releases and packages read as zero until phases 4–5. `/api/ui/portfolio/context-choices` (session-bound signed continuation) and `/api/ui/clients/{id}` served (`commercial/workspace-ui.ts`; contact maintenance not advertised yet). `PUT /api/ui/clients/{id}/archive-state` served (`commercial/client-archive-ui.ts`, migration 202612140007): append-only `ClientLifecycleEvent` history gives the archive revision and last archive time, `Client.status` carries the state, authority is the client preparation scope, and profile status changes to or from ARCHIVED append the same history. `/api/ui/clients/{id}/contact-creation` state, preview, execute and receipt lookup served (`commercial/client-contact-creation-ui.ts`, migration 202612140008): reviewed creation advances `Client.inputGeneration`, replaces the client's primary contact when asked, and writes an append-only `ClientContactCreation` receipt; `canManageContacts` follows the client preparation scope. Under D-P6 the source's free-text role is `ClientContact.contactRole` and its one-per-client primary is `ClientContact.clientPrimary`; the dispatch routing role (`role`, now optional) and its per-role primaries are untouched, so a UI-created contact addresses no document until given a routing role, and the v1 contact list shows routing contacts only. Clients reachable only through a client or firm grant without a membership stay hidden (no role ceiling applies to them here; `platform/ui-scope.ts`). `/api/ui/portfolio/renewals` served (`commercial/renewals-ui.ts`): client-wide preparation authority means a COMMERCIAL_MANAGE grant scoped to the client or session firm plus a membership on that client whose role permits COMMERCIAL_MANAGE (`clientPreparationScope`); only engagements recorded with service route, service profile and a one-year period propose a successor; the prior fee is the source engagement's single accepted commercial proposal. Progress and deadlines wait on C08 workflow tasks, template steps and evidence rules, which they are computed from; `/api/ui/clients/{id}/profile-maintenance` (state, preview, execute, receipt lookup) served (`commercial/client-maintenance-ui.ts`, migration 202612140009): source LegalName is `Client.name` and `legalName`, TaxRegistrationNumber is `taxId`, EntityType is `legalForm`, and CommercialName, RegistrationNumber, Jurisdiction and RestrictedProfile gained columns; receipts are append-only `ClientMaintenanceReceipt` rows with the source's PascalCase before and after documents. `/api/ui/clients/{id}/contacts/{contactId}/maintenance` (state, preview, execute, receipt lookup) served in the same module (migration 202612140010): contacts gain phone, title, signatory authority, approved scope, effective window and active flag; the dispatch routing role and its primaries never change there, and dispatch resolution and proposal acceptance address only an active contact inside its effective window. `/api/ui/clients/{id}/routings` list, assign, revoke and resolve served (`commercial/client-routing-ui.ts`, migration 202612140011). `/api/ui/clients/{id}/hierarchy`, `/hierarchy-pages`, `/relationship-candidates` and `POST`/`DELETE /relationships` served (`commercial/client-relationships-ui.ts`, migration 202612140012): `ClientRelationship` is retained history (revoke only, never edited or deleted), parent and subsidiary links refuse ownership cycles, and a counterpart is shown, counted and offered only while the actor can prepare it. Two source defects are not copied: notes and revocation reasons are bounded at 2,000 characters (the UI decodes no longer notes), and an ownership percentage with more than six decimal places is refused instead of rounded by the column. `Client.parentClientId` stays the directory API's consolidation parent until books and consolidation (D-P4). Offboarding not yet served | Partial | Landing served | 2 |
| C05 | Leads, pipeline, proposals, quotations, commercial settings, client conversion | `commercial/*`, `practice/leads|pipeline|proposals`; `leads`, `pipeline`, `proposals`, `quotations`, `commercial-settings` ~45 ops | Leads, versioned proposals, quotation model, portal acceptance; several screens Prep-only | Partial | Not ported | 2 |
| C06 | Client acceptance and continuance | `acceptance/*`; `clients/{id}/acceptance*`, `acceptance` | Questionnaire, completion, Partner clearance. **F01 fixed 2026-12-14** (`docs/evidence/F01`). Source uses per-client assessments with decisions; destination is per engagement — crosswalk needed | Partial | Not ported | 1–2 |
| C07 | Engagement creation, activation review, engagement letter terms, fee agreements and settlements, advance billing | `clients/{id}/engagements/new`, `engagements/:id`, `finance/fee-agreements*`; activation, fee-agreements, fee-settlements | Engagement create, lifecycle commands, dual-key letter gate, invoices, payments, receipts; no separate terms acceptance, no fee-agreement allocation model. Engagement gains source `serviceRoute`, `serviceProfileId`, `periodStart`, `periodEnd`, `createdAt` (migration 202612140004). `/api/ui/engagements/{id}` served read-only: status maps lifecycle state to Draft/Active/Completed/Closed, holds read as none, activation not advertised. `/api/ui/clients/{id}/engagement-creation` state, preview, execute and receipt lookup served (`commercial/engagement-creation-ui.ts`, migration 202612140006): authority is the client preparation scope; execute creates one blocked draft (lifecycle LEAD_INGESTION) and an append-only `EngagementCreation` receipt keyed by actor and request; `Client.inputGeneration` (source ClientSafetyState.InputGeneration) advances on client profile and parent edits and stales the review basis. As in the source, creation adds no membership or grant, so the creator cannot open the new engagement until someone staffs it; team assignment (`platform/staff-access.ts`) lets someone with client preparation authority add the first approver while the engagement has no APPROVER membership (D-P5, user decision 2026-12-14; audit action `ENGAGEMENT_FIRST_APPROVER_ASSIGNED`); the approver then staffs the rest of the team. Annual preparation (`/annual-engagement/{sourceEngagementId}` and annual fields on preview or execute) is refused until workflow templates, historical mappings and milestone plans land with C08 | Partial | Engagement page read-only; creation served | 2 |
| C08 | Engagement workspace: planning, budgets, staffing, milestones, workflow tasks and templates, reminders, communications register | `engagements/:id` tabs; `engagements` ~60 ops, `practice/workflow-templates`, `reminder-rules` | Lifecycle history, materiality, risks; no budgets, staffing, workflow tasks or templates | Missing | Not ported | 4 |
| C09 | Trial balance and GL intake, native sources, source acceptance, completeness | `accounting/clients/:id/native-*`, `gl-sources/*`, `sources/*`; `datasets`, `gl-sources`, `tb-intake` | CSV/XLSX TB import, staging, validation, publication; no GL intake or source acceptance | Partial | Not ported | 3 |
| C10 | Mapping drafts, independent approval, statement layouts, financial statement packages, reviews | `accounting/mappings*`, `statement-layouts`, `packages/:id`, `reviews`; ~40 ops | Taxonomy, mapping approval, client mapping memory, statement split | Partial | Not ported | 3 |
| C11 | Adjustment journals, adjustment plans, audit differences, journal management (incl. portal response) | `accounting/journals*`, `adjustment-plans*`, `differences`; ~25 ops | Balanced adjustment journals and reversals | Partial | Not ported | 3 |
| C12 | Client books: charts, periods, operational journals, sales/purchase invoices and credit notes, counterparties, open items, settlements, roll-forward, restatements | `accounting/clients/*`, `periods`, `rollforward`, `restatements`; ~90 ops | None | Missing | Not ported | 3 (owner decision D-P4) |
| C13 | Reconciliation, valuation and analysis evidence | `accounting/reconciliations*`, `evidence*`; ~15 ops | None. Source generic TB/GL reconciliation is deliberately non-current (`independentControlAvailable = false`); do not clone as usable | Missing | Not ported | 3 |
| C14 | Currency configuration, FX rates, remeasurement | `accounting/currency-configuration`, `remeasurement`; 13 ops | None | Missing | Not ported | 3 |
| C15 | Group consolidation (scopes, advanced, journals) | `consolidation/*`; 42 ops | None | Missing | Not ported | 3 |
| C16 | Materiality and risks | engagement planning tabs, `risks/*` | Calculators, persisted assessments, approvals, risk bands (D19 policy differs from some source configurations) | Partial | Not ported | 3 |
| C17 | Audit plan, programme library (165 procedures in 20 sections), procedures, populations and sampling, workpapers, findings | `audit/*`, `engagements/:id/audit-plan|audit-fieldwork`; `audit`, `procedures`, `findings`, fieldwork ~65 ops | Deterministic sampling calculator; workprograms Prep-only | Missing | Not ported | 4 |
| C18 | PBC requests, client document requests, uploads, confirmations | `engagements/:id/pbc|confirmations`, `portal/requests/:id`; ~20 ops | Upload sessions, scanning, storage, document versions; no PBC request workflow or confirmations | Partial | Not ported | 4 |
| C19 | Review points, SRM, manager review, EQR, completion | `reviews/:id`, `completion/*`; `completion` 36 ops | Anchored review notes with no-self-review; later stages blocked by lifecycle gates | Partial | Not ported | 4 |
| C20 | Opinions, signatures, firm seal, deliverables, release candidates, final bundle | `releases/:id`; `signatures`, `firm-seal`, deliverable downloads | Document templates and PDF rendering only; reporting owns no release workflow | Missing | Not ported | 5 |
| C21 | Archive, records, amendments, holds, archive copies | `engagements/:id/archive`, `records/archives/:id`; `records` 10 ops | Audit chain and checkpoints only | Missing | Not ported | 5 |
| C22 | Firm ledger, firm books, invoices, receivables ageing, end-of-service provision | `finance/*`; `finance` 45 ops | Chart of accounts, periods, journals, reversals, invoices, payments, receipts, expenses, firm TB, monthly P&L | Partial | Not ported | 6 |
| C23 | Time and work records, rate cards, resources, practice insights | `practice/time|rates|resources|insights`; `practice` 42 ops | Charge-out rates, time snapshots | Partial | Not ported | 6 |
| C24 | Client portal: home, requests, financial package review, journal responses, proposal acceptance | `portal*`; `portal` 30 ops | Separate portal identity, proposal acceptance | Partial | Not ported | 2–5 |
| C25 | Technical library | `library`; 6 ops | None | Missing | Not ported | 6 |
| C26 | Operations console, operation commands, durable operations | `operations`; 9 ops | Outbox, queue, scheduler and recovery in the worker; no operations screen | Partial | Not ported | 6 |

## 5. Audit findings: current state

| Finding | State on 2026-12-14 |
| --- | --- |
| F01 acceptance completeness and independence | Confirmed in code and **fixed** on `main` (147af9e): answers stay draft, edits reopen at a new version, clearance needs a recorded, different completer, row lock, database check constraint (`NOT VALID`), regression test. |
| F02 lifecycle cannot finish | Confirmed. Gates in `governance/lifecycle.ts` stay closed until their evidence records exist (phases 4–5). |
| F03 baseline obsolete | Confirmed. This register is the new baseline; R2.3 crosswalk is P0-2. |
| F04 .NET migration compile cost | Source-side; out of scope for this repository. |
| F05 session-only screens | Confirmed: the catalogue still has session-only preparation workspaces (22 per the audit). They are retired by the UI port, not upgraded in place. |
| F06 deployment parity | Open; phase 7. |
| F07 source limitations | Recorded on C13. Source defaults that disable live release and posting are carried as defaults. |
| F08 dependency audit | Resolved upstream; the Bun migration on `main` keeps the gate. |

## 6. Decisions needed from the owner

| ID | Question | Default used until answered |
| --- | --- | --- |
| D-P1 | Port the source Angular UI wholesale and retire the current AuditSphereJS screens? | Yes. It is the only way to make the UI identical. |
| D-P2 | Sign-in: the source uses a server-side Entra OIDC cookie session; AuditSphereJS uses browser MSAL bearer tokens. | Add a server-side cookie session to NestJS matching the source contract; keep dev-token sign-in for local use. |
| D-P3 | Microsoft 365 tenant administration (consent, selected resources, provisioning) needs a real tenant to accept. | Build it; mark live acceptance as not performed. |
| D-P4 | Native client bookkeeping (C12) and group consolidation (C15) are large domains. | In scope, after audit execution and release (phases 4–5) unless you reprioritize. |
| D-P5 | A newly created engagement has no members, and team assignment here needs an assigned approver already on the engagement (no self-assignment). The source needed no membership because client-scoped roles read every engagement of the client. | Answered by the user on 2026-12-14: a client-wide preparer adds the first approver. Built in `assignEngagementStaff`: the path opens only for an APPROVER assignment while the locked engagement has no APPROVER membership, never for self-assignment, and records `ENGAGEMENT_FIRST_APPROVER_ASSIGNED` with authority `CLIENT_PREPARATION`. Creation itself still adds no membership, as in the source. |
| D-P6 | Client contacts differ in model: the source keeps a free-text role or title, one primary contact per client, and purpose routing as separate assignments; this application uses three routing roles with one primary per role for dispatch. | Taken as a reversible default: add the source's free-text role (`contactRole`) and one client primary (`clientPrimary`) beside the existing routing role, which becomes optional, so document dispatch is unchanged. Purpose routings are still to be ported; replacing the routing roles with them is left until then. |

## 7. Order of work

| Step | Content | Exit evidence |
| --- | --- | --- |
| P0-1 | This register and the generated source inventory | Committed under `docs/parity/` |
| P0-2 | v2.1 → R2.3 requirement and decision crosswalk | `docs/parity/requirements-crosswalk.md`, every R2.3 row with an owner and destination status |
| P1 | F01 and other control fixes | Done for F01 |
| U1 | Port the shell: tokens, header, sidebar, workspace context, session endpoints, portfolio landing | Ported shell renders against the NestJS session; side-by-side screenshots |
| 2 | Commercial and engagement activation (C04–C07, C24 portal parts) | Fresh engagement activates only with all independent evidence |
| 3 | Accounting and planning (C09–C16) | Same synthetic input gives the same numbers and refusals in both apps |
| 4 | Audit execution and review (C08, C17–C19) | A synthetic engagement passes every phase; stale or self-approved evidence cannot advance it |
| 5 | Reporting, signatures, release and archive (C20–C21) | Lifecycle gates open only for valid current evidence |
| 6 | Practice, administration, M365, library, operations (C02–C03, C22–C23, C25–C26) | Each works through UI, API and data |
| 7 | Data migration rehearsal and deployment parity | Exact reconciliation and restore evidence |

Progress is appended to `docs/parity/progress.md`.
