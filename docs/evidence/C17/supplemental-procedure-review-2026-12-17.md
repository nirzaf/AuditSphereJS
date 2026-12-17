# Supplemental review inbox and inspection (17 December 2026)

GET `/api/ui/work/reviews` and GET `/api/ui/procedures/:id/review` are partial. The additional firm-wide NATIVE_PROCEDURE_INBOX capability allows discovery, not blanket access. A current higher-grade reviewer still needs exact membership, engagement read, fieldwork write, review resolution and supplemental-result review authority for each eligible engagement. Discovery fails closed beyond 100 eligible membership candidates. PostgreSQL orders real submission timestamps at microsecond precision with a stable result-ID tie breaker. A fresh pass rechecks scope and projection.

Only unreviewed, current workpaper-backed supplemental results with an approved planning basis are shown. Completed reviews leave this queue. Typed manual references, exact anchored threads and separately authorized descriptive custody associations are not uploaded or externally verified evidence. The displayed snapshot digest and original attestation digest have distinct meanings.

The fee-payments synthetic case exercises the firm and engagement restrictions, retained source identity, cursor pairing, withdrawal on independent approval and revoked discovery. RUN_NATIVE_PROCEDURE_INBOX_BROWSER follows Work to the authorized queue and inspection without mutation. Revoke NATIVE_PROCEDURE_INBOX to withdraw discovery without changing prior evidence; scoped review authority remains independently controlled.

This is bounded HTTP coverage on synthetic data. It does not certify a full replacement, enable a provider or deploy the API.
