# Microsoft 365 permission boundary

Reviewed: 2026-10-04. This is the approved nonproduction integration scope for AuditSphereJS, based on the user's Entra ID, Microsoft Graph, SharePoint and OneDrive selections. It does not authorize production tenant changes or blanket administrator consent.

| Surface | Runtime permission | Resource boundary | Status |
| --- | --- | --- | --- |
| Browser SPA | Delegated `api://<AuditSphere API client ID>/access_as_user` only | AuditSphere API; no Graph scopes in browser | Enabled for the acceptance tenant |
| AuditSphere API identity | Validates the API access token, then maps `(tenant ID, Entra object ID)` to an active local user | Local staff mapping, membership and scoped capability grant decide business access | Enabled; Entra directory roles do not create AuditSphere authority |
| Server file storage | Application `Files.SelectedOperations.Selected` | Explicit `write` grants on the two synthetic acceptance folders only; SharePoint for engagement evidence and OneDrive for working files. No `practice-private` or `template-assets-private` folder grant exists. | Enabled for those nonproduction folders only; firm-private Practice receipt and template asset storage remain unconfigured |
| Graph mail | None currently consented. The planned adapter requires application `Mail.Send` on a separate mail-only app registration and a dedicated sender mailbox | Only recipients captured from active, verified client contact-role records; no directory lookup or inbox read | Implemented behind `NOTIFICATION_PROVIDER=disabled` by default. Live sends remain unavailable until the separate app, least-privilege review and permission consent are completed. A Graph 202 response means accepted by Graph, not delivered to the recipient. |
| Graph directory lookup/sync | None | No tenant-wide user/group read | Disabled; identity mapping is administrator-managed locally |
| Runtime SharePoint site/folder provisioning | None | No site, list, or tenant administration permission | Disabled; setup is an administrator-operated procedure, not an API capability |
| Graph change notifications/webhooks | None | No Graph subscriptions or webhook callbacks; reads remain explicit adapter requests for selected file IDs | Disabled; no change-notification permission or subscription resource is approved |

The storage application registration requests only the selected permission above. Consent alone grants no access to a drive item; administrators separately grant that app `write` on each approved folder. T036 additionally requires a dedicated firm-private template-assets folder and its own selected-folder grant before live artwork acceptance; the existing client folders are not valid substitutes. Never add `Files.ReadWrite.All`, `Sites.ReadWrite.All`, `Mail.Send`, `User.Read.All`, or `Directory.Read.All` for convenience. Mail.Send is a separate unresolved tenant permission and must never be added to the file-storage registration. The admin consent is a distinct security-sensitive action; this code change does not authorize it.

When the optional Graph storage adapter is not selected, local nonproduction `STORAGE_PROVIDER=local-s3` uses the RustFS-compatible S3 fixture and does not acquire a Graph token or call Microsoft Graph. Production requires the Graph provider; disabling that requirement is not a supported production configuration. The SPA's API permission and local database authorization remain separate from storage access. Do not add Graph subscription/webhook permissions for convenience.

Acceptance account/app IDs, folder bindings, credential location, verification dates and known limits are tracked in [the current tenant inventory](current-tenant.md). Secret values must never be recorded here. Directory synchronization, tenant provisioning, change notifications, production retention and production service acceptance remain out of scope until their owning tasks approve them.

## Staff rights on SharePoint sites (R23-D08, replaces ADR-0006)

Adopted on 2026-12-23: only administrators hold Full Control on a document site, and staff open only the client files they are assigned to. ADR-0006 of the source product let assigned staff hold Full Control on a client site, which also opened the folders of that client's other engagements. That model is withdrawn here.

What the application does:

- It gives staff no right on any SharePoint site, library or folder. Staffing an engagement writes local records only, and dedicated client sites are not provisioned (D-P59).
- The storage access profile is always `APP_MEDIATED`: staff read and write files through AuditSphere, which checks their assignment to the engagement on every request. Since 2026-12-23 `DIRECT_STAFF_COLLABORATION` can no longer be saved, verified or activated. A draft saved with it earlier stays readable and must be saved again.

What the application cannot see or change: a right that somebody granted directly in SharePoint or Microsoft Entra. Before live client data goes in, a tenant administrator must confirm that no staff account or staff group has a right on the working site, the archive site or their libraries, and record the date, the site and the result in [the current tenant inventory](current-tenant.md). No tenant permission, site grant or group membership was changed or read for this note.

### Offboarding grant review

In Users & Access, a firm-wide administrator can select a client and review the number of distinct users holding current local client or engagement grants. The server excludes revoked, expired, future and firm-wide grants. A disabled identity may still have assignments requiring disposition. Refresh the snapshot before acting. This read-only review grants no commercial permissions and makes no Graph calls. It cannot establish SharePoint, Entra or guest-access removal.

The local PostgreSQL administration fixture and Chromium mobile selection test verified this separation on 2026-12-19. Live tenant disposition remains pending.

On 2026-12-20 the local review added a separate count of unrevoked portal memberships per client. This counts each engagement membership, even for a disabled account, a pending activation or an archived engagement. One person can therefore account for several memberships. A zero indicates no unrevoked local membership in the snapshot. A missing count means the review is unavailable. Neither establishes the outcome of an external access review.

Only the existing firm-wide administrator can read this aggregate. The count comes from the same local database snapshot as staff grants and excludes all other firms. No portal identity details, credentials or session data are returned by this count. The review grants no authority to revoke access or archive a client. Verify guest, site, folder and sharing access separately in the authorized tenant.

[Local verification on 2026-12-20](../evidence/T156/handoff.md#2026-12-20--w-local-portal-membership-review) covered cross-firm separation, role withdrawal and the read-only browser workflow. Live tenant verification remains pending.

### Staff engagement memberships during offboarding

2026-12-22 · In **Users & Access**, select the client and expand **Review
staff memberships by engagement**. The count includes each local staff
assignment once per engagement, even for a disabled account or a user with
no current grants. One person on three engagements contributes three
memberships. A grant revocation leaves those records intact. Review the
named engagements separately before reconciling any direct SharePoint
permissions.

The existing firm-wide administrator restriction applies. The breakdown
returns counts against existing engagement IDs and names. It adds no
member identity, credential or directory details. Missing or inconsistent
membership data cannot establish a zero count. Refresh the assessment
before acting.

Local PostgreSQL and Chromium checks used synthetic memberships. These
counts cannot establish actual Microsoft access, confirm revocation, or
authorize client archival. Obtain independent tenant evidence for direct
rights, guest access and sharing links.

### Scheduled grants during offboarding

The Users & Access review uses the server assessment time for current grant counts and account status. A future assignment stays visible with its start time, history and revocation action. A user whose only grant starts later has no current access. Review scheduled assignments separately even if the current holder count is zero.

A scheduled invitation has no copy action until the grant starts. An existing staff session can acknowledge an earlier current invitation without acknowledging the scheduled one. These checks concern local grants only. They do not change Microsoft permissions, verify external access removal or create a scheduling feature.

Local PostgreSQL and automated Chromium verification passed on 2026-12-21. See [the timing checks and limits](../evidence/T019/handoff.md#2026-12-21--w-scheduled-grants-and-invitation-timing).

### Client assignment review

In Users & Access, choose a client and expand **Review staff assignments**. The summary counts distinct staff in each category. The list shows each person once with their current and scheduled assignment counts, including disabled accounts. A person with both kinds of assignment contributes to both totals. Review all pages with **Show more staff**. A client with no current holders may still have scheduled assignments.

The server uses the same firm snapshot for both counts. The list uses the administrator's existing roster, independent of local search and its page. Missing scheduled counts or a mismatch with the roster make the list unavailable. Refresh access before acting. No additional directory permissions or commercial access are granted.

[Local verification on 2026-12-21](../evidence/T156/handoff.md#2026-12-21--w-client-assignment-review) covered scheduled-only access and mixed client and engagement assignments. External provider access and revocation remain separate checks.

### Portal review by engagement

On 2026-12-21 the firm-wide administrator review added a breakdown of unrevoked local portal memberships. Select a client in Users & Access and expand **Review portal memberships by engagement**. Use the engagement ID to distinguish identical names. Each row counts memberships, including disabled accounts and archived memberships. Only engagements with outstanding memberships appear. Missing or inconsistent counts make the breakdown unavailable.

This read uses the existing local snapshot and returns no portal identities. Check external access separately in Microsoft 365. The review makes no Graph calls, revokes no permissions and cannot authorize archival.

## Local workspace database roles

On 2026-12-21 the disposable PostgreSQL test exercised two separate logins
against a simulated selected site. The local provisioner grants both roles
access to the connection, configuration and template fields needed to
resolve the approved workspace. The application verifies consent, scope
and approval before use.

| Login | Workspace work |
| --- | --- |
| `auditsphere_api` | Administrator review, manual retry deadline, reviewed folder provisioning, binding verification and reviewed operation rearm |
| `auditsphere_worker` | Activation discovery, authority checks, queued retry, folder publication and binding verification. It reads the manual wait and cannot change it. |

Both logins can append provisioning events and read back the inserted ID.
Neither can edit the template, activate the connection, reassign the
acceptance decision, change an existing repository root, read event
reasons or change prior administration events through these grants.
These database permissions confer no Microsoft Graph scopes. Live tenant
consent, provider access and deployed database permissions require separate
verification.

### Commercial mail recovery

As verified locally on 2026-12-21, only the worker among the three service
logins can execute `public.expire_commercial_mail(timestamptz, integer)`.
It receives a count of expired attempts. This permission grants no Graph access,
mailbox access, message reads, arbitrary delivery updates or retries.

### Commercial dispatch and operator review

Migration `202612210013_commercial_mail_dispatch` adds these separate local database permissions.

| Login | Allowed | Excluded |
| --- | --- | --- |
| Worker | Discover the oldest eligible notification, lock it, inspect its frozen message, current routing facts and associated document, start or block one attempt, and finish a started attempt | Direct reads of notification content, document bytes, contact emails or attempts. Direct notification updates and administrator review locks |
| API | Lock a notification by firm and ID for review, read attempts, and read or insert retained re-arms under the existing guard | Direct outcome changes, starting or completing worker attempts |
| Reporting | No dispatch or retry operations | Worker functions and API review locks |

The internal projection is unavailable directly to all three logins. Application
authorization still checks the administrator, command review and fresh recipient
authority. Database permissions do not enable a provider or grant Graph scopes.

### Invoice accounting

2026-12-24, verified locally. Migration `202612240010_invoice_income`. The API login reads and adds invoice settings, credit and
refund requests and income entries. It may write only the confirmation of a setting and the decision on a request, once each,
which the database checks for every login. The worker login reads the settings, because it drafts fee invoices. No Microsoft 365
permission changes.

### Balance invoice and overdue fees

2026-12-24, verified locally. Migration `202612240011_balance_invoice`. The API login reads and adds the letter's own invoice trigger
(`FeeBalanceTrigger`) and the Partner's assessments of overdue fees (`OverdueFeeAssessment`). No login can change or remove them. The
worker login reads the trigger, because it can draft fee invoices. No Microsoft 365 permission changes.

### Quarterly access review

2026-12-24, verified locally. Migration `202612240008_access_review`. The API login reads and adds confirmations and completed
reviews; it cannot change or delete them, and the database refuses that to every login. The worker and reporting logins have no
right. The review shows the rights inside AuditSphere only. The administrator checks the document sites in Microsoft 365
separately and writes down who did it.

### Sign-in links of client contacts

2026-12-24, verified locally. Migration `202612240005_client_logins` adds the logins of client contacts and their sign-in links.

| Login | Allowed | Excluded |
| --- | --- | --- |
| Worker | Ask whether a link waits, start one, record its outcome and expire a sending that was cut off, through four functions | Direct reads of client logins, links, contacts, passwords and sign-ins |
| API | Open and end logins and places, ask for a link, withdraw a link that waits; start, confirm and end a sign-in app and count its codes (migration `202612240006_portal_second_step`) | Starting or finishing a sending; changing whose app it is |
| Reporting | Nothing | Everything above |

The first link lets whoever reads the e-mail set up the login. Later links also need the app on the contact's phone. Graph is therefore told
not to keep a copy in Sent Items (`saveToSentItems: false`), unlike for every other e-mail. The recipient is the
address of the login, and only while its contact is active with that same address. No Graph permission is added:
this uses the planned `Mail.Send` application and sender. No such message has been sent to a real mailbox.

## Client-site staff review

2026-12-22 · Local administrator review only (D-P59). The API counts distinct active local users with preparer, reviewer or approver memberships in the selected firm and client. A missing or foreign tenant identity, a ready workspace in another tenant, or more than 500 staff blocks the entire review. Refresh after changes to the roster, workspace target, connection revision or latest receipt.

The production policy remains disabled. Synthetic requests record only `BLOCKED_EXTERNAL`. Membership here describes intended staff, never observed Microsoft access. Offboarding still requires separate evidence of external access disposition. No new Graph permission, commercial authority or live tenant operation is involved.

## Local directory search pages

The administrator search endpoint applies firm and tenant scope, prefix,
domain and browse eligibility before taking 25 results. Browse excludes
disabled accounts. Explicit search can find disabled identities for review.
The continuation includes the last returned Microsoft object ID and expiry.
A session-keyed MAC binds it to the administrator, firm, tenant, generation
and query for ten minutes. Each request checks current administrator access.
Restart if the boundary identity leaves the result set. This is a live query
and concurrent directory changes can reorder results.

At 00c772f the disposable administration API test returned zero of 26
matches after 100 earlier names. With the fix it returned 25 then one,
and six browse pages covered all 126 eligible fixture accounts exactly
once. The test excluded foreign-tenant and unassigned identities, checked
literal wildcard handling and refused altered, cross-session, changed-query
and stale-boundary continuations. Run the admin-m365-pbc-records-copies-ui
integration and the Angular directory.spec.ts suite to reproduce.

These are local identities. The directory UI remains gated by provider
configuration. No live directory search, external revocation, new Microsoft
permission or commercial authority is established by this test.

## Managed group observation during offboarding

The administrator access workspace lists active local approvals for its
firm and configured tenant. Retirement removes an approval from that list.
Neither approval nor retirement establishes Microsoft membership.

At 707a465 the member endpoint returned 200 with an empty page without
observing Graph. The preview also supplied a negative membership and a
local observation time. Both now return 409 external.unconfigured when
the reader is unavailable. Do not use that refusal as evidence of removal.
The Angular dialog test checks that neither an empty page nor a nonmember
claim appears and that saving without a preview sends no request.

Direct reviewed requests still record BLOCKED_EXTERNAL without contacting
Microsoft. The response boolean repeats the caller's expectation. New audit
events label that expectation as unverified. Replays match the actor, scoped
target, action, reason and original expectation, including older event labels.
The PostgreSQL API test covers denied reviewers, foreign identities and
groups, retirement, blocked adds and removals, exact retries and conflicts.
Pagination uses a separate test listener with the same security policy to
avoid consuming the archive fixture's rate budget.

Live Graph observation, external disposition and an authorized tenant
rehearsal remain open. The group dialog was component-tested. The browser
portion of the administration integration covers archive copies.

## Administrator operation receipts and access history

At 49cc0f4 the administrator workspace returned zero operations after the
fixture recorded four. The workspace now returns up to 200 immutable
operation receipts for the firm and current tenant, newest first. The
receipt creation time supplies both time fields. A target identity is
not a provider result. Result ID and result code remain null. The merged
history takes the most recent 400 rows from those receipts and up to 300
local grant and revocation records. It excludes raw setup events. The
provider outcome still requires independent verification.

New blocked group receipts retain the unverified expectation in their
reconciliation message. Exact replay checks the saved expectation without
requiring raw administration-event access. Older receipts can be matched
against the original event with table read authority. If that evidence is
unavailable the request conflicts. Never infer membership from a retry.

The disposable administrator API test verified four receipts, matching
history IDs, no idempotency keys, foreign firm and tenant exclusion,
and blocked group replay. The invitation integration verified revocation
actor, subject, capability and reason. These fixtures use the database owner.
The Angular history and group tests exercise components separately.

A separate access() probe in the workspace provisioning fixture under the
provisioned auditsphere_api login failed on FirmIdentityBinding SELECT.
The local invitation query also selects deliveryState, outside the current
column list for UserAccessInvitation. The ordinary provisioning test does
not exercise this workspace. Keep restricted API acceptance open pending
a local role decision. No grants or external identities changed.

### 2026-12-23: administrator access under the API login

Run against a disposable PostgreSQL 18.6 database with a password login as
`auditsphere_api`, five operations returned SQLSTATE 42501: the access
workspace, the overview, identity binding and both oversight history calls.

The local role provisioner now grants that role SELECT and INSERT on
`FirmIdentityBinding`, `AdministratorOversightAccessEvent` and
`UserAccessInvitation`, UPDATE on the invitation's recipient and delivery
columns, and SELECT on the setup, consent, capability, connection, template,
workspace configuration and repository binding tables. Those rows hold
identifiers and credential reference names, not secret values. No setup or
connection write was added. Database guards on the append-only tables are
unchanged.

`access-invitations-ui.integration.ts` now repeats the workspace, overview,
binding, preview, assignment with invitation, copy, revoke and oversight calls
in a child process that holds only the API login. It passed locally. The
Microsoft 365 setup writes, groups and operation commands were not exercised
under that login. Live Graph, tenant and D08 acceptance remain open. Deployed
databases need `bun --bun run db:roles` or equivalent grants; none was changed.

### 2026-12-23: quality partner role

The access screen can assign the Microsoft role name `QualityPartner` to an
active staff member of partner grade (`APPROVER`). It creates one firm-wide
local grant, `EQR_DECIDE`. A client or engagement scope is refused, and so is a
person of any other grade. No Entra group, directory role or tenant permission
changes. The quality partner's reviewer appointments create `EQR_REVIEW` and
engagement read grants limited to one engagement; replacement or withdrawal
revokes them.

Verified on 2026-12-23 against PostgreSQL 18.6 with synthetic records and the
`auditsphere_api` login
([C19 evidence](../evidence/C19/quality-partner-2026-12-23.md)). No live tenant
was used. Deployed databases need migration `202612230010_quality_partner`,
`bun --bun run db:roles`, and an administrator to assign the role.

### 2026-12-23: Microsoft 365 setup under the API login

Four suites were run with their requests limited to the `auditsphere_api`
rights. Installation, tenant connection and selected-site setup were refused
at the first read of `M365AdministratorBootstrap`. Operation enrolment was
refused at the first write of `M365SetupDraft`. This is the existing design:
the login holds no setup writes. The screens work only for a login that has
them, so the owner must decide between granting them to the API and leaving
setup to an operator. No grant, tenant setting or permission changed.
`login-table-rights.integration.ts` lists each withheld right.

### 2026-12-23: Recipients of queued mail

Migration `202612230011_outbound_recipient_check` lets only the worker execute
`public.outbound_recipients_current(uuid, timestamptz)`. For one queued message
it answers whether every frozen recipient is still an active, routed contact
with the same address. The worker may record the outcome of its delivery
attempt, and the API may record the outcome a person confirms for an unknown
one. The worker still has no direct reads of contacts, routing, commercial
document bytes or signed PDFs. Graph permissions are unchanged.

## Tenant isolation for operation recovery

On 4b8af9d the local administrator API returned HTTP 200 for an operation
from another tenant in the same firm. Operation detail and reviewed recovery
now require the current firm and configured tenant. Unknown, foreign-firm
and previous-tenant IDs return the same 404. Recovery locks the staff
session and rechecks administrator authority before recording a review.
A receipt from a previous tenant cannot replace the current client-site
operation or change its review token.

The directory binding endpoints reject a submitted tenant that differs
from the configured directory. Creation and invitation retries check the
tenant, requesting administrator and reason in addition to the original
target and scope. A mismatch leaves the existing receipt untouched.

The disposable admin-m365-pbc-records-copies-ui integration verified the
404 responses, reviewer denial, unchanged review-event count, rejected
foreign binding and retries, stable client-site review and current operation
recovery. The authentication boundary and tenant connection suites passed.
The directory and operations contract suites passed 23 Angular tests.
These are local HTTP and component results. No live identity was bound,
no provider operation was dispatched and no database grants changed.

## Directory binding evidence

At 876f869 the directory bind endpoint returned 200 for an unknown object
ID. It could create an active placeholder and label it VERIFIED_SIGN_IN
without observing a sign-in. The reference DirectoryUserBindingService
requires a fresh Microsoft read of the exact enabled member or guest.
The approved directory reader is disabled. The endpoint now returns 409
external.unconfigured for a valid reviewed request until that verification
is implemented. Credential strings alone cannot enable production search.

Use the existing approved-roster path for staff and the client portal for
client identities. Local binding lookup reports the matching local account
and disabled flag. Its verification timestamp, directory enabled state and
directory user type stay null without an independent Microsoft observation.
No earlier account or audit record was rewritten. An authorized administrator
should review historical DIRECTORY_IDENTITY_BOUND records against independent
identity evidence before relying on them, including existing identities
without placeholder email addresses.

The disposable administration integration checked reviewer denial, missing
review, unknown member and guest IDs and a known identity. Refusal created
no user, binding or success event. The separate approved roster request
retained its source and created zero grants. Active, disabled and roster
lookup paths supplied no Microsoft observation. Four integration suites,
20 Angular directory tests and 661 backend tests passed. The browser
fixture covers archive copies. Live directory binding and the restricted
API role remain open.

## Manual roster identity validation

Manual binding rejects an all-zero tenant ID or subject with HTTP 400
(`roles.invalid`) before any identity write. The disposable access invitation
test reproduced HTTP 200 for an empty tenant before the fix. It checks both
fields, a valid roster entry, a repeat verified sign-in for the same user,
and the absence of grants until reviewed assignment. The staff table's
`internal_role_check` excludes client accounts. This change leaves existing
records and database permissions unchanged.

When another firm already has a grant or binding for the same Microsoft
tenant and subject, the submitted address must match the shared account
after trimming and case normalization. This keeps the roster consistent
with the address used for invitations. A first binding locks the identity
while checking its address against concurrent changes.

The access invitation integration reproduced HTTP 200 for a mismatched
address. It now checks HTTP 409 for both kinds of prior association,
no local binding or success event, and denial of access preview. A case-only
match preserves the shared profile and creates no local grant. Existing
historical bindings are unchanged.

## Reviewed invitation recipients

The reviewed account includes the normalized address, identity, role and
active status. Changing those details invalidates a pending review and its
retry receipt. After this change, a preview produced by an older build
requires fresh review. A case-only address change preserves retry behavior.

The disposable invitation integration reproduced a successful assignment
after the address changed between preview and publication. It now expects
HTTP 409 and checks that no grant or invitation was added. After publication,
a changed address or disabled account prevents replay and copying. The
workspace shows Review required for these outstanding invitations. First
access also stops copying. A conditional update prevents a copy event if
first access wins the race. The access invitation integration holds the
invitation row and observes both writers in PostgreSQL's lock queue before
releasing them. When first sign-in wins, copying returns HTTP 409 and
preserves the previous attempt count, timestamp and event count. When
copying wins, acceptance preserves one copy and its audit event. Further
copies are denied in both cases. A disposable build without the conditional
update returned HTTP 200 in the first ordering and failed the regression
test. The restored build passed.

The admin project progress Chromium fixture compares changed and current
recipient cards at 390px. It checks the copy action without writing to the
clipboard. These tests use synthetic users and the disposable database
owner. Restricted API access to recipientEmail and deliveryState, live
onboarding and D08 remain open.

### Workspace provisioning during offboarding

Archived clients retain their workspace history. Administrators cannot request
dedicated site creation, staff reconciliation, client folders or engagement
repositories while the client is archived. A review includes the client status
and latest archive or restore revision. After restoration, refresh and review
the target again. A pre-archive approval cannot be reused.

The selected-site worker checks the client when planning and again before
publishing the repository binding. An archived client fails with
`workspace-provisioning-authority-changed`. If Microsoft already received a
request, reconcile any folders it created separately. The application does
not delete those folders or claim that external access has been revoked.

The disposable PostgreSQL scenarios in
`admin-m365-pbc-records-copies-ui.integration.ts` and
`m365-workspace-provisioning.integration.ts` cover the local checks with
simulated Microsoft responses. Live tenant exit still needs provider evidence.

### Report signing

2026-12-24, verified locally. Migration `202612240012_report_certificates`. The API login reads and adds accepted certificate
authorities (`ReportCertificateAuthority`) and signing Partners (`ReportSigner`). It may write only the confirmation and the end of
such a record, once each, which the database checks for every login. The worker login has no rights on them. The multi-factor
confirmation uses the existing sign-in application and asks for no new Microsoft permission. It needs an authentication context and
a Conditional Access policy in the tenant, which were not tested against a live tenant.

### Setup login

2026-12-24, verified locally. Migration `202612240014_setup_lock_for_archive_copies`. `auditsphere_setup` inherits the API login's
rights and may also write the setup tables: setup session and draft, administrator bootstrap, consent attempts, capability and
integration evidence, connection revisions, firm workspaces, folder templates and the location of the archive library. It cannot delete them. It is opened by an
operator for a setup change and closed afterwards ([how](../EXTERNAL-CONFIGURATION.md#changing-the-microsoft-365-setup)).

`auditsphere_api` still only reads these tables. It may execute `lock_m365_setup`, which holds one draft and connection still
while an archive copy is registered or requested, and returns only whether both exist. The other logins may not. No Microsoft
365 permission changes, and nothing was tested against a live tenant.

### Business settings

2026-12-24, verified locally. Migration `202612240015_firm_settings`. The API login reads and adds approvals (`FirmSettingRevision`); the
worker login reads them. Both read the limits (`FirmSettingLimit`), which only migrations change. No login can change or delete
an approval. No Microsoft 365 permission changes.

### Automatic fee invoice drafts

2026-12-24, verified locally. Migration `202612240016_fee_invoice_standing_order`. The API login reads and adds orders
(`FeeInvoiceStandingOrder`), the worker login reads them. No login can change or delete one. No Microsoft 365 permission changes.

### Portal terms and staff roles

2026-12-24, verified locally. Migration `202612240017_portal_terms_revision`. The API login reads and adds approved terms
(`PortalTermsRevision`); nobody changes or deletes them. Administrators now change the role of an identity (`User.role`) together
with its rights. No Microsoft 365 permission changes: local roles stay separate from Microsoft Entra roles.

### Representation letter

2026-12-24, verified locally. Migration `202612240018_manager_reviews_and_representation_letter`. The API login reads and adds the
text and signatory of a letter (`NativeRepresentationPolicy`, `NativeRepresentationMandate`, `NativeRepresentationScanPolicy`) and
reads the copies that were sent back (`NativeRepresentationScanReturn`). Copies, checks and returns are written only by the checked
database functions. Nobody changes or deletes one. A place on an engagement team now brings all rights its level needs, so more people
hold local rights for that one engagement. No Microsoft 365 permission changes.

Firm-wide Partners and managers also get the local right to keep the statement lines (`TAXONOMY_MANAGE`). People who have their role
already use the same right of their engagement team.

### Documents that the client sends

2026-12-24, verified locally. Migration `202612240019_pbc_document_decision`. The API login reads and adds the decision on a client's
file (`PbcDocumentDecision`). The database takes it only from the reviewer named in the request, for exactly the checked file, and
nobody changes or deletes it. Accepted files go to the evidence repository of the client with the application permission that staff
uploads already use. No Microsoft 365 permission changes. The transfer to a live SharePoint repository is not verified.

### Samples of ledger entries

2026-12-24, verified locally. Migration `202612240020_audit_samples`. The API login reads and adds samples, their entries, results and
reviews (`AuditSample`, `AuditSampleItem`, `AuditSampleResult`, `AuditSampleDecision`). Nobody changes or deletes one. The rights come from
the place on the engagement team. No Microsoft 365 permission changes.

### Working papers behind a finding

2026-12-25, verified locally. Migration `202612250002_finding_papers`. The API login reads and adds the links between a finding and the
exact version of a working paper (`AuditFindingPaper`). Nobody changes or deletes one. No Microsoft 365 permission changes.

### Library for archive copies

2026-12-26, verified locally. Migration `202612260001_archive_library`. Only `auditsphere_setup` adds a location (`M365ArchiveLibrary`);
the API login reads it. The API login reads and adds checks (`M365ArchiveLibraryCheck`), so an administrator can repeat one without an
operator. Nobody changes or deletes either. A check signs in with the application `M365_CLIENT_ID`, whose only permission stays
`Sites.Selected`. A SharePoint administrator must give it access to the archive site too. Nothing was tested against a live tenant.

### Documents of a release

2026-12-24, verified locally. Migration `202612240021_release_documents`. The API login reads and adds the files of a release
(`AuditReleaseDocument`). They are written once, with the release. No Microsoft 365 permission changes.
