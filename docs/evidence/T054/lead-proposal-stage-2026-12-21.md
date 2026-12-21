# Lead workbench stage follows retained proposal evidence

The pinned [.NET lead workbench](https://github.com/nirzaf/AuditSphere/blob/1f452b1068fc9efd1fe51c02a2d6eb97b07c2941/src/AuditSphereOps.Application/Practice/PracticeLeadQuery.cs#L79-L98) reports `LEAD_INGESTION` until a same-firm opportunity for that lead has a retained proposal; it then reports `PROPOSAL_OR_LATER`. On base `fb1fd60a`, signed-in JS still returned `LEAD_INGESTION` after persisting a draft. The Angular workbench already knows both labels.

The corrected read joins only the leads on the current page to proposal-backed opportunities within the same firm and repeatable-read snapshot. The signed-in regression verifies discovery alone and a legacy proposal-entry label do not advance the display; a retained draft on one opportunity is sufficient even when the same lead has another opportunity without a proposal. The similarly named lead stays in ingestion. The proposal remains a draft, the opportunity stays in discovery, and the lead's qualification and audit activity are unchanged.

Scope: T054 read projection. Run `bun --bun run verify:task -- T054` (the shared CRM and signed-in lead workbench fixtures use disposable PostgreSQL). No new workflow transition, permissions, schema, transport or provider action.
