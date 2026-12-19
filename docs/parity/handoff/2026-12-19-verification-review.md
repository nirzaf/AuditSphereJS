# Review of scenarios marked verified on 2026-12-18/19 (M.F.M Fazrin, 2026-12-19)

A scenario is verified only when its committed, tagged test exercises every part of its Revision 2.3
acceptance text (docs/parity/traceability/rev23.json). These were returned to Partial because the
tagged test covers only part of the scenario; each status note now says what is missing.

| Scenario | Missing from the tagged test |
|---|---|
| AC-50 | Duplicate client or profile merge (absent from the .NET source too); the note described another scenario |
| AC-20 | Schedules with unresolved differences preserved through review; bank, payables, asset and inventory schedules; threshold and colour display |
| AC-11 | A recorded public holiday, conflicting allocations, a changed deadline that keeps earlier decisions |
| AC-17 | Importing a trial balance that already contains the posted adjustment; a recorded client refusal with a conclusion |
| AC-03 | Changing the generated letter's terms, and an attempt to start protected work without renewed agreement |
| AC-23 | Any stored confirmation case: a critical non-response, an unreliable returned response, reviewed differences, alternative procedures; clearance is refused only from the request's own flag |
| AC-07 | The fact change made through a command (the test increments the generation in the database), renewals content, new consent, continuance and plan required, prior-year sign-offs kept historical |
| AC-16 | An opening balance that differs from the approved prior closing; a package showing figures are not silently substituted |
| AC-25 | A late-dated, wrong-period or replaced representation letter; unapproved final statements; report dating against the letter date |
| AC-19 | A client invoice or credit note posted into a closed client period, and reversing a posted client invoice (invoices, credits, over-allocation and cross-client refusal are now shown in the client acceptance suite) |

Checked and left verified: AC-01, AC-02, AC-15 (with the period intake chart and mapping cases added), AC-38.
Reviewed and left verified on what the notes and tests show: AC-26, AC-27, AC-28, AC-29, AC-31, AC-33 (AC-28's PDF case needs Chromium, which CI provides).
