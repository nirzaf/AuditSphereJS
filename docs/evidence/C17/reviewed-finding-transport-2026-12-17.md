# Reviewed finding response and letter designation (17 December 2026)

The original finding response and management-letter-designation paths accept the same declared fields with explicit reviewed intent: request ID, current expected revision, review basis, expected request hash and assent. Both go through the existing finding transaction, its current staff and grant checks, retained history, and actor-bound receipt. They do not release a management letter, verify a response with a third party or close an audit.

The scoped synthetic HTTP case records a response and designation, then withdraws the designation, verifies exact recovery and immutable history, and refuses unreviewed, altered, cross-scope or unauthorised attempts. The accompanying Chromium run verifies the existing reviewed findings workspace, not a separate direct-client implementation. To roll back the transport, withdraw these handlers without changing the original command or retained history.

This is bounded HTTP coverage on synthetic data. It does not certify a full replacement, enable a provider or deploy the API.
