# Reviewed workpaper draft and submission transports (17 December 2026)

POST `/api/ui/audit/workpapers/:id/draft`, `/draft/discard` and `/submit` use the same scoped command and immutable receipt as the existing workpaper editor. These are stricter variants of the original transports: require the current review basis, exact preview hash and explicit assent. Save uses saveId as its request key; discard and submit also require a requestId. Revisions are decimal strings, including values beyond the safe JavaScript integer range.

The PostgreSQL fixture exercises a separate working paper, saved and discarded drafts, a consumed final draft, replay, cross-scope refusal, stale or altered intent, holds, CSRF and a competing editor's reservation. The companion Chromium case verifies the existing reservation flow; the three direct transports are tested over HTTP, not a new browser autosave path. A submitted snapshot is neither a result approval nor an independent workpaper review. No change to the other command transport or permission defaults is required to remove these three handlers.

This is bounded HTTP coverage on synthetic data. It does not certify a full replacement, enable a provider or deploy the API.
