# Gated going-concern assessments (17 December 2026)

## Partial coverage

Six original HTTP operations under /api/ui/engagements/{id}/completion/going-concern-assessments: state for an exact date, prepare preview and execute, independent review preview and execute, and actor-specific receipt lookup. The audit plan links to a narrow assessment page for eligible staff. This is **not** the entire completion workspace. No implication of opinion readiness, verified forecasts, governing assessment, report release or external file verification.

Only an active financial-statement engagement with the exact staff role and seat, unheld professional access, and current NATIVE_GOING_CONCERN_PREPARE or NATIVE_GOING_CONCERN_REVIEW authority is supported. Each request binds the current actor, session, revision, selected date and reviewed input. The limited route uses procedureId null, but this does not waive supporting evidence. Every exact label must resolve unambiguously to one independently reviewed supplemental result on this engagement, with the same approved definition, applicability, planning, accounting inputs, and evidence digest. The service independently replays planning; an open review note prevents reliance on that result.

A preparer declares the forecast observations, uncertainty and disclosure assessment, coverage horizon and rationale. An eligible independent reviewer can confirm a current assessment only when its disclosure conclusion allows review. Revision history is append-only. A replacement clears the previous review on the current version; retained receipts remain historical facts. There is no implicit clearance on adequate-looking dates or a supplied free-text reference alone.

## Local verification

Synthetic PostgreSQL 18.6 migration/role rehearsal, dump/restore and authenticated live HTTP tests cover genuine approved planning, unreviewed and unknown references, changed authority, stale revision, amended disclosures, open-note blocking, and receipt recovery. A two-actor Chromium journey discards a successful acknowledgement, recovers the exact receipt, then confirms a refreshed independent review on revision two. Focused Angular tests, production builds, Bun and repository checks run locally; no live service or customer data used.
