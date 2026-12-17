# Configuration dependencies after code verification

This is a handoff, not a setup script or an activation record. The code phase uses synthetic fixtures, session-scoped grants and loopback services. Nothing below authorizes a live setting, a key, a grant or a deployment. Keep deployment values and private materials outside the repository.

| Later decision | Code boundary | Evidence needed before use |
| --- | --- | --- |
| Staff sign-in | [Staff identity policy](../../../packages/server/src/platform/staff-oidc-config.ts) | Verify the approved tenant, redirect and issuer policy in a test environment. Prove that an unassigned identity and a revoked session cannot enter. |
| Client terms | [Portal first sign-in](../../../packages/server/src/modules/commercial/native-portal-first-sign-in.ts) | Supply an approved version, exact text and matching SHA-256 together. Prove explicit consent after a real password rotation, rejection of an old digest and isolation between clients. A local receipt is not Microsoft sign-in proof. |
| Native accounting | [Bookkeeping and posting switches](../../../packages/server/src/modules/fieldwork/native-bookkeeping.ts), [journal controls](../../../packages/server/src/modules/fieldwork/native-operational-journals.ts) | Review bookkeeping, manual postings, invoice postings and credit postings separately. Verify current mandate, role separation and opening controls in each authorized client scope. An enabled switch alone must never confer authority. |
| Tenant storage | [Selected-site policy](../../../packages/server/src/platform/selected-site-config.ts) | Authorize a single intended site, then check audience, version, hash and custody against a real approved test transfer. Local staging, a site URL or an operation ID cannot establish transfer. |
| Firm policy and professional release | [Replacement witness](replacement-witness.md) | Confirm content rights, independently approved firm methodology, applicable jurisdiction, retention policy, signing authority and recovery custody. Check the relevant implementation exists before supplying values. Configuration cannot replace a missing command or professional decision. |

Record the reviewed policy version and environment, approval reference, positive and negative checks, rollback owner and remaining exceptions separately from API coverage. Do not put secret values, personal records, licensed methodology or client files into commits or test logs.
