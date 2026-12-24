# M2-07: the Partner can withdraw a report that was not delivered

Date: 2026-12-24. Decision: [D33](../../decisions/D33-delegated-product-choices.md). Follows
[the return from Partner approval](m2-07-return-from-partner-2026-12-24.md).

## The gap

After the report was authorized, a changed schedule, team, risk or mapping stopped the delivery of the documents. Nothing
could clear the block, because the plan can be renewed only in fieldwork.

## What it does now

- While no bundle was issued, the assigned Engagement Partner sees **Withdraw the report** on the audit plan, with the
  changed sections. They give a reason and confirm that no signed copy has left the firm.
- The engagement goes back to fieldwork. The plan is renewed, the team submits, the manager approves, and the Partner
  records the opinion and signs again. A required quality review must concur with the new report.
- The withdrawn report and its signature stay on file. They cannot be authorized or delivered again.
- Withdrawal is refused once a bundle was issued, and once the 60 days to complete the file are over.
- While the report is withdrawn, no balance invoice can be drafted because of the release. An invoice that was already
  drafted or posted stays as it is, and no second one is drafted later.
- The message at delivery says where to withdraw the report.

No migration, new route or new permission. `RETURN_FOR_REWORK` accepts one more starting state, and the audit plan answer
has `rework.withdrawsReport` in that state only.

## Evidence

- `tests/canonical-state-derivation.integration.ts`: a schedule change after authorization; delivery refused with the hint;
  the manager refused; withdrawal and exact retry; renewal, second approval, new opinion and signature; the withdrawn
  signature refused at delivery; withdrawal refused after the bundle was issued; release and archive.
- `scripts/parity/plan-renewal.live.ts`, journey `report-withdrawal`: the same in Chromium at 1280 and 390 px.
- `apps/ui/src/app/features/audit/plan.spec.ts`.

## Limits

- The system cannot know whether a signed copy was handed over outside it. The Partner confirms this.
- After the bundle was issued, a change of the plan or team still blocks the last step to the 60-day period until the
  plan matches again. Complete that step right after issuing the bundle.
- A qualified auditor has not reviewed this process.

Rollback: revert the code. Withdrawn engagements stay in fieldwork, which the earlier code can continue. The earlier code
would count an opinion given before the withdrawal, so finish the new opinion first.
