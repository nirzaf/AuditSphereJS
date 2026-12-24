# M2-07: the Partner can send work back to fieldwork

Date: 2026-12-24. Base: the M3-08 translation reserve milestone.

## The gap

The plan approval must still match when the report is signed. A changed schedule, team, risk or mapping after the manager's approval therefore stopped the opinion, the signature and the release of the report. Renewing the plan is possible only in fieldwork, and only the manager's stage could go back there. Once the engagement was with the Partner, no action could clear the block.

## What it does now

- In Partner approval, the assigned Engagement Partner sees **Return to fieldwork** on the audit plan, with the changed sections. A reason and a confirmation are required. Managers can no longer return work at this stage.
- The Partner then renews the plan. The team submits again and the manager approves again. A workprogram submission, manager approval, summary memorandum or clearance that still covers the current file is reused.
- An opinion or report signature recorded before the return stays on file but no longer counts. The Partner records and signs again. A required quality review must concur with the new report.
- The message at signing says where to return the work.
- The canonical state derivation ignores later-stage transitions recorded before a return, so a returned engagement no longer reads as further along than it is.

No migration, new route or new permission. The command `RETURN_FOR_REWORK` accepts one more starting state.

## What M2-07 asks for, and where it is proven

| Requirement | Proof |
| :--- | :--- |
| Scope, mandate, framework and edition, workprogram, risks, materiality, staffing, review routing and milestones in one versioned plan | [Earlier sections](handoff.md) and `tests/canonical-state-derivation.integration.ts` |
| Each significant risk names its procedures and responsible reviewer | [Named reviewers](../T087/handoff.md#2026-12-20--m2-07-named-reviewers) |
| New source data, materiality, risks or programme changes invalidate the approval | [Impact review](handoff.md#2026-12-20--m2-07-partner-impact-review), [completion checks](handoff.md#2026-12-21--completion-plan-comparison) and this change |
| An ordinary edit cannot delete a required procedure | [Applicability with reasons](../T092/handoff.md#2026-12-21--m2-07-procedure-applicability) |
| A non-audit service gets no audit plan | [Service applicability](../T156/handoff.md#revision-23-d03--m2-07--service-applicability-in-the-audit-plan-2026-12-20) |

## Evidence

- `tests/canonical-state-derivation.integration.ts`: a schedule change after the report was signed; refusal for the manager; return, exact retry, renewal, resubmission and second manager approval; the earlier opinion and signature refused; second opinion, signature, release and archive.
- `scripts/parity/plan-renewal.live.ts`, journey `partner-return`: the same return in Chromium at 1280 and 390 px.
- `apps/ui/src/app/features/audit/plan.spec.ts`.

## Limits

- After the report is authorized and before the documents are delivered, a plan change still blocks delivery and cannot be returned. The report is signed and the fee is booked by then. What the firm does with facts found after the report date is a professional decision (ISA 560), so nothing was assumed.
- The wording and scope of the three non-audit services stay with the D03 owner.

Rollback: revert the code. Engagements already returned stay in fieldwork, which the earlier code can continue.
