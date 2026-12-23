# Revision 2.3 decisions: firm adoption of 2026-12-23

Source: the private sign-off record "AuditSphere firm decisions D01 to D10", read
on 2026-12-23. The record was drafted by an AI for the project owner and states
that each decision becomes firm policy when its approver signs.

- D02 to D10 read Adopted, signed by name and dated 2026-12-23 by Mohamed
  Aashikkhan in every approver block, including audit methodology, records,
  signing authority, legal counsel, security, finance (D07), quality and group
  reporting.
- The final managing-partner block also reads Adopted by Mohamed Aashikkhan.
- **D01 is not signed.** Its engagement partner and finance owner blocks read
  Pending. It was requested for implementation but is not recorded as adopted.
- One person signed every adopted role. This repository records that fact; it
  does not verify identity, registration or professional authority.

The adopted rules are in `register.json` as `R23-D01` to `R23-D10`. The `R23-`
prefix keeps them apart from the earlier `D01` to `D12` task decisions.

## Open external gates

1. Read Law 8 of 2020 in full; only Article 37 was available to the draft.
2. Confirm whether that law's executive regulations are in force.
3. Counsel: whether the Ministry of Commerce and Industry and the General Tax
   Authority accept digitally signed audit reports.
4. Check current engagement letters for the balance-invoice trigger and the
   right to payment on early termination.
5. Confirm the firm's own figures: day 45, the 15% fee limit, quarterly access
   reviews and twice-yearly recovery tests.

## Code conformance

Adoption does not show that the software follows a rule. The traceability
register keeps each decision Partial until its behaviour is implemented or
confirmed. The sign-off record reports that D01, D02, D04, D05, D06, D07, D08
and D09 need changes as of `bf94424`. D03 and D10 need confirmation.
