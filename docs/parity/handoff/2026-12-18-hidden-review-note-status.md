# Hidden review-note blockers after a planning change

The [manager handoff rule](2026-12-18-manager-anchored-note.md) still counts unresolved threads on retained results even when those results are no longer current. The [source keeps older result threads in scope](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Audit/ReviewNotesService.cs#L129-L146). This change does not port historical resolution or reopening.

The supplemental results workspace now reports a count when its normal filters hide results with open anchored notes. It reads only that aggregate within the same firm, client and engagement and through the existing authorization. It never returns the hidden result, note, excerpt, or action and does not change when an actor may respond or resolve. An open historical thread continues to block manager handoff.

The local PostgreSQL witness submits a real current supplemental result, opens an independent anchored note, and uses the existing reviewed planning command to record a new materiality draft. The assertions cover the count, no hidden response data, denied access to a mismatched engagement, the unchanged stale-note write refusal, and the manager handoff evidence. Angular accepts the typed count without enabling historical actions. No route count, authority, Records freeze, or release behavior changes.

The complete synthetic fee/fieldwork integration passed on disposable PostgreSQL 18.6 (249.69 seconds) under the existing hosted watchdog. The focused Angular suite passed four cases. Only disposable database startup replaced Docker; the same HTTP assertions, reviewer permissions and business rules ran as in the repository fixture.
