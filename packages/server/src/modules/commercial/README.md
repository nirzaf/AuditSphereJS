# Commercial
Purpose: own leads, corporate relationships, versioned proposals, quotations, commercial approvals and engagement-letter requests.
Owned use cases: proposal creation/presentation/client acceptance and immutable response evidence; Partner risk clearance; a dual-key engagement-letter gate pinning the accepted proposal revision; pure quotation fee model and configurable approval matrix (P5-01).
Owned tables: CommercialProposal, RiskClearance, EngagementLetterRecord.
Public services: createProposal, presentProposal, issueProposalAcceptance, readPortalProposal, acceptPortalProposal, recordRiskClearance, dualKeyStatus and listProposals. The legacy acceptProposal entry point always refuses staff acceptance. `public.js` exposes acceptedInvoiceContract and hasClientAcceptanceEvidence; the letter and invoice gates require a consumed portal credential bound to the exact accepted terms, client actor and revision.
Published events: none yet.
Consumed events: none.
Allowed dependencies: platform services and shared browser-safe contracts; Practice may use only the published `commercial/public.js` contract reader when issuing an invoice.
Forbidden dependencies: another module internals or owned-table mutations. Commercial never creates invoice/payment/ledger records or a second ledger implementation.
State transitions: proposals move from DRAFT to PRESENTED to ACCEPTED with version-checked commands; risk clearance and the issued engagement letter are immutable evidence bound to the exact proposal revision.
Client acceptance correction (B03/D28/D32): presenting snapshots service, period, fee, currency and revision. An APPROVER with scoped COMMERCIAL_MANAGE may issue a seven-day credential only to the primary Managing Director contact's active portal membership. Reading presented or accepted terms requires an active membership and the same current primary Managing Director contact check on each request. Platform credential helpers store only its hash and immutable proposal/membership/digest binding; reissue consumes earlier credentials. A proposal credential is never a portal login or upload grant. Acceptance requires an existing non-reset portal session, current membership, same-origin/CSRF checks and exact current terms; the token consumption, proposal update, PORTAL audit and receipt commit together. Same-key response replay requires current primary Managing Director authority before returning the receipt; a new-key used-token replay fails. Issuance receipts never store the plaintext code or rotate it on a retry. Accepted proposals and consumed credential bindings are immutable in PostgreSQL. Legacy staff-recorded acceptance remains historical evidence but cannot unlock a new letter or invoice. Full comprehensive rendering/notification dispatch remains T061/T062 work.
Critical invariants: rates are inputs, never looked up in the calculator; every pricing stage rounds to currency precision so the breakdown reconciles to the fee; out-of-range or missing inputs fail closed; an unconfigured firm still gets the documented fail-safe Partner approval. Proposal commands require scoped authorization, expected versions, idempotency and append-only audit; the letter requires both independent keys and pins the accepted fee/revision.
Relevant tests: tests/quotation.test.ts, tests/commercial-onboarding.integration.ts, tests/idempotency.integration.ts; fixtures/characterization/quotation.json; docs/migration/03-differential-report.md.

Functional source: docs/requirements/CURRENT.md (unchanged v2.1). Decision defaults: docs/decisions/register.json. Production evidence and task completion remain separate from this module scaffold.

## UI onboarding evidence

The source-compatible commercial UI uses `OpportunityProposal`, the exact dispatched quotation, `ClientAcceptanceDecision`, the separate letter terms records and `EngagementFeeAgreement`. The older v1 credential path above remains separate. The readiness query never credits a v1 credential as letter consent.

`onboarding-readiness.ts` requires current firm-wide commercial access and evaluates all cards within one repeatable-read snapshot. From the first staff assignment it opens only for the engagement's own team, within their role there (R23-D08); client acceptance follows the same rule for a firm-wide right, while a right that names the client counts as an assignment to it. The Partner action also needs the engagement assignment and both lifecycle and risk grants. Eligibility is checked through the governance facade. The display and the immutable activation receipt answer different questions after payment recall. Only the reviewed or direct command in governance can activate the engagement. Neither the report nor a portal intent grants access.

The tests in `apps/api/tests/engagement-letter-terms-ui.integration.ts` and `apps/api/tests/fee-payments-ui.integration.ts` cover authority, verified terms, holds, allocation and current versus retained evidence. See [the dated C07 evidence](../../../../../docs/evidence/C07/handoff.md).

### Scope of the engagement CRM routes

The directory and contact APIs receive the actor from the internal guard. Staff with engagement read permission see only the assigned client and its contacts. The firm directory, including parent references, requires current firm-wide commercial authority. Creating new clients and editing relationships require that authority too. A scoped commercial manager can edit that client's profile or add a routing contact. Firm leads have no engagement owner and require firm commercial authority in both APIs. See `tests/commercial-crm.integration.ts`.

### New and returning clients

A client without engagements has no team. While nobody works on any of a client's engagements, a commercial right that covers the firm or names the client, held in a partner's role, therefore prepares that client: its page, contacts, routing and engagements (`clientPreparationScope`, docs/parity D-P5). The first team closes the file to everybody else. The client page lists the engagements that still wait for an approver, and only to those who may prepare the client.

`ClientPortalIntent` holds one row for each accepted proposal, because each opens its own engagement. `activatePortalIntent` ties the row to the engagement activated for that proposal, whoever the contact is by then; the sign-in link goes to the contact who holds the login. Work on an engagement, and its client portal, need the row of exactly that engagement, here (`commercialOnboardingCleared`) and in the database functions. `apps/api/tests/returning-client.integration.ts` takes one client from the lead to an active engagement twice, for two years.

A contact with several open engagements works in one of them at a time (D-P69). `financeIdentity` in `platform/portal-auth.ts` puts the chosen one first, otherwise the one opened last. `requireNativePortalTerms` answers that engagement once its terms are accepted, for exactly this place, its version and the current text. When staff choose a contact, use `portalContactTerms` with the engagement and the place: it does not depend on what the contact has open. `apps/api/tests/portal-engagement-choice.integration.ts` covers both, with the browser.

A client contact has one login, for one company, with a place for each engagement (D-P70). `client-login-records.ts` opens and ends logins and places inside a transaction that holds the lock on the client's row; the activation calls `openClientPortal`, administrators use `ClientLoginService`, and a changed e-mail address ends the login. `platform/portal-auth.ts` accepts a login only while its contact is effective. `client-login-mail.ts` runs in the worker and sends one link in each pass. It makes the link at that moment, keeps only its digest, and never repeats a sending with an unknown outcome. Never store or log a link. A link works for an open engagement, and for a released one until its file closes (`portalPlaceOpens`, D-P72). `platform/portal-second-step.ts` holds the second sign-in step (D-P71): the key of a contact's app is derived from `PORTAL_SECOND_STEP_KEY`, shown once and never stored; `endLostPhone` ends it with the password, the sign-ins and the links. `apps/api/tests/client-logins-ui.integration.ts` covers all of it, with the browser.

`client-data-place.ts` holds where client data is kept, approved by a firm-wide Partner (D-P74). `generateEngagementLetter` and `amendEngagementLetter` need the current record, print it when it is outside Qatar and store its id on the letter. `letterTellsPlace` decides whether a letter is still right; use it wherever that question comes up.

The signed letter is confirmed on every engagement and portal check. The database compares its stored bytes with the recorded checksum; whether the PDF opens is remembered for each checksum (`platform/pdf-readability.ts`), so do not load the file for a check.

When planning replays an accepted letter, the commercial reference includes the accepted proposal revision and SHA-256 of its verified quotation. When an agreement exists, planning and billing require its decimal fee and currency to match the approved quotation. Compare the contract currency independently of the trial balance and reporting currencies. The planning view reads only that firm and client's immutable accepted revision. Proposal profile, scope, deliverables, exclusions, timeline and responsibilities require current firm-wide commercial authority in addition to the assigned planning Partner checks. The projection excludes fees, contacts, response evidence and document bytes.

For engagement letters, select the latest applicable Partner decision before checking its opportunity. If it names another opportunity, readiness must flag stale clearance and letter generation and planning must refuse it. Never fall back to an older matching decision. Client-level decisions without an opportunity still follow the first-period and recurring-engagement rules. An engagement of a follow-up year needs a decision of its own. A later acceptance of the client for another year is not applicable to it and leaves that decision in force. After a decision against the client it needs a new one, even if the client has been accepted again since.

A client has two counters. `inputGeneration` counts changed facts about it, and a decision, a letter or recorded audit work is stale once it moves on. `evaluationRound` counts its acceptance evaluations; the acceptance and assessment routes, their answers and their receipts call it `generation`. Starting an evaluation raises only the second one, so open engagements keep working until the Partner decides. A changed fact raises both: the trigger `client_evaluation_round` does it for every writer. A new `ClientAcceptanceDecision` stores the client's current value of both.

An engagement letter dispatch must be dated at or after the exact Partner authorization. Earlier retained dispatches are stale for replay, acceptance and planning. The planning projection matches the accepted proposal revision and digest, client, letter ID and digest, dispatch and response. Only firm-wide commercial authority can see the letter history and download the accepted document. No contact, response narrative or signed PDF bytes enter the plan projection.

A further engagement letter amendment inherits scope, deliverables, timeline, exclusions and dependencies from the exact previously accepted amended DOCX. Read only the digest-verified generated letter. Never infer missing terms from the original proposal after amendment or read the client-uploaded PDF as the source. Missing optional sections remain cleared. Unrecognized term layouts block further amendments. Keep the reader and its fixtures aligned with the amendment renderer. The original proposal remains a separate comparison for commercially authorized planning Partners.

The commercial document workspace offers editable terms only for the accepted current letter with firm-wide Partner authority and no letter generation blockers. The first amendment starts from the accepted proposal. Subsequent amendments read the exact accepted amended letter. Planning and activation queries do not grant amendment rights. Each request binds the prior document and SHA-256, includes only changed fields, and requires a reason. A new version starts without authorization, dispatch or acceptance.

### Client archive and restore

Profile updates that enter or leave ARCHIVED require the same client preparation authority as the archive-state endpoint. Keep the engagement capability check and lock the client row before comparing status. A waiting writer must see the latest committed status and check authority again. The dedicated archive-state endpoint also checks its expected lifecycle revision.

An exported v1 snapshot must contain every recorded revision from 1 through the terminal archive, with alternating events. A client archived before recording began can have RESTORED as its first event. Export and isolated restore reject inconsistent history and duplicate closeout receipts. Preserve the source evidence for review if verification fails. Never fill in missing events. A local archive does not revoke external access or establish offboarding completion.

When replaying or exporting an offboarding review, compare its acknowledged actions with the retained findings and its archived flag with the lifecycle event at the reviewed revision. For revision zero, use the first recorded transition or the locked client status if no events exist. Do not recalculate the review from today's obligations. A v1 isolated restore has only the receipt summary, so it can check the acknowledgement vocabulary and uniqueness but cannot attest the underlying findings. Administrator grant review and external access disposition remain separate.

## Nest composition

`commercial.module.ts` registers this module's controllers. Providers belong there too; `AppModule` only imports the module.

### When the balance is invoiced (R23-D01)

`FeeBalanceTrigger` belongs to this module: the clause of a signed letter that sets its own day, append-only. `balanceMayBeInvoiced` is the
one rule for the balance: the report is released (`statementsReleasedAt` of governance) or the letter names a day. `draftBalanceOnRelease`
runs after the release has committed and never undoes it. `finalFeeNote` is the fee note of the final bundle. Test:
`apps/api/tests/balance-invoice-ui.integration.ts`.

### Stage and progress of an audit

`audit-stage-summary.ts` describes the stages after planning. It trusts the recorded step into a stage, never the stage name alone, and
reads the open evidence for the assigned Partner. `engagement-lifecycle-ui.ts` joins it with the commercial stages. An engagement whose
records allow no figure stays in the progress lists and says so. The audit team sees the open evidence; the reason of a hold stays with
firm-wide management.
