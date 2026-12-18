# Manager handoff: unresolved anchored reviews

[Revision 2.3's fieldwork completion evaluator](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Audit/Fieldwork/AuditFieldworkService.Completion.cs#L60-L64) blocks completion for every unresolved review thread, including a note on an earlier procedure-result revision. The manager summary and lifecycle checks use fieldwork completion evidence.

AuditSphereJS's existing manager handoff gate now reads both the legacy engagement note evidence and the native anchored procedure-result threads for the exact firm, client, and engagement. An immutable, independently admitted resolution removes the native blocker; a preparer's response does not. The read does not require the anchor to be on the newest result revision. Neither the original procedure result nor any prior event is rewritten. No new transition, report approval, or release authority is added.

The existing fixture submits a real local result and opens a review note against its exact excerpt, then verifies the same gate evidence reader still sees it after the preparer's response. The independent reviewer resolves it through the existing endpoint. The fixture also checks that changing the firm or engagement does not reveal the note identifier. A path that resolves older native notes after a change of review context is not established here.

The separate programme submission, Summary Review Memorandum, confirmation, signing, and Records requirements remain unchanged. No backend was deployed.

The complete fee/fieldwork integration fixture passed on disposable PostgreSQL 18.6 in 262.25 seconds with the repository's existing hosted job watchdog mode; the original 240-second local budget was too short for this run. The legacy review-note regression also passed in 6.65 seconds. Only disposable database startup was substituted for Docker; no business assertion, permission, or CI workflow was changed.
