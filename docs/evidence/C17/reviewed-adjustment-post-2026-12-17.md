# Reviewed adjustment posting through the original route (17 December 2026)

The journal POST route only accepts a reviewed POST intent with an exact request key, actor-visible review basis and preview digest. It delegates to the existing journal action transaction. The service checks current scope and authority before receipt lookup, refuses a mismatch even on replay, and returns the original boolean success shape. It does not manufacture assent or authorize a bare post.

The local C09 test submits an actual adjustment and rejects a missing body, missing CSRF, another actor, an unknown journal and an altered pre-commit intent. After posting it checks conflicting reuse, a changed digest, exact replay, actor-bound receipt recovery through the original command lane, unchanged history size and the posted revision. The existing source reflection and reversal checks remain in place. No external financial or provider activity is performed.

This is bounded HTTP coverage on synthetic data. It does not certify a full replacement, enable a provider or deploy the API.
