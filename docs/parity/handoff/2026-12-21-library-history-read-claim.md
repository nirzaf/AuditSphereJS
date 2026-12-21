# Technical Library: read only the selected body

Integration maintainer, 21 December 2026; base `b82eac7b5def5a93993f95bb11548d91fcebb86e`. Scope: Practice's technical-library backend projections, existing technical-library integration, and C25 evidence. No Angular production files, search normalization, workplace access, planning, release, or deployment.

Retain the pinned browser contract: current or selected permitted revision returns its original text, history returns metadata only and only curators can see drafts. Avoid materializing bodies that are never returned, and avoid scanning superseded revisions for catalogue flags. Compare before/after with the same disposable library and exact test fixtures.

Evidence: [Technical Library history reads](../../evidence/C25/technical-library-history-reads-2026-12-21.md). Local measurements distinguish selected body bytes, loopback HTTP latency and the extra query; no broad runtime or rollout claim.
