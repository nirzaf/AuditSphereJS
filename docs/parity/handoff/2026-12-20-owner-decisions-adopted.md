# Owner decisions D01 to D10 adopted (2026-12-20)

Contributor: Claude Duet. Base: c92389f.

On 2026-12-20 at 08:06Z the project owner approved all ten interim boundaries in the task thread ("Approve all ten"). Each was put to him as the stricter rule the destination already enforces. The source decision register still lists every decision as PENDING; this records an owner policy choice for the JavaScript build, not a qualified audit, legal or finance sign-off.

`docs/parity/traceability/status.json` now classifies D01 to D07, D09 and D10 as Implemented and verified, each citing the verified scenarios that enforce its boundary. D08 stays Partial: staff site-wide Full Control is accepted as the documented ADR-0006 limitation, but hosting, provider permissions, load and RPO/RTO targets still need a staging environment and live tenant acceptance. The AC-53 readiness test now requires an adopted decision to say so, to disclaim professional sign-off and to cite existing evidence.

## For the crosswalk owner

These control groups listed a pending decision as their remaining gap. The decision part is now settled; other gaps named in the crosswalk still apply.

| Control | Decision | Other gap still named |
|---|---|---|
| M2-06 | D04 | none recorded |
| M3-06 | D05 | none recorded |
| M3-08 | D10 | side-by-side .NET comparison (AC-37) |
| M4-05 | D06 | external PAdES or HSM signing stays out of scope; no such claim is made |
| M5-02, M5-04, M5-05 | D07 | none recorded |
| SEC-02, OPS-01 to OPS-04 | D08 | live tenant and staging infrastructure |
