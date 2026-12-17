# Same-origin staff entry and sign-out

The root redirects to /ui/app. The staff landing endpoint sends an anonymous visitor to the guarded staff app; for an existing staff cookie it checks the actual current session. A revoked, expired, inactive or unassigned identity cannot turn a cookie or a future-dated grant into authority. The response is not a sign-in and ignores arbitrary return addresses. Portal selection and external identity-provider handoff are not added by these routes.

The original web sign-out endpoint and the Angular sign-out endpoint share session resolution, staff anti-forgery validation, revocation and cookie expiry. The web action redirects locally to the root. The Angular endpoint keeps its existing empty 204 response. This is local sign-out of the exact session, not a global identity-provider logout.

The synthetic staff-session integration covers current and unassigned identities, scheduled grants, ignored external return URLs, missing and wrong-session anti-forgery values, both expired cookies, old session denial, and continued access in a separate live session. The root is intentionally excluded from the versioned API prefix and recorded explicitly in the operation matrix. No production identities are used.
