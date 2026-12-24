# M3-08: a foreign subsidiary keeps its translation reserve

Date: 2026-12-24. Base: the D06 milestone on top of `822e0dd8`.

## The gap

A group with a foreign subsidiary could be consolidated for one year only. The next year required a reserve of exactly zero for every foreign component, which happens only when exchange rates do not move. Service, database and offline restore all refused the rest. R23-D10 opens the launch to wholly owned subsidiaries in a foreign currency, so this belonged to the launch scope.

## What it does now

- The next year reads last year's equity, result and reserve from the approved translation. Nobody types these amounts.
- Each equity line keeps the amount translated in earlier years. Only this year's change uses a historical rate, dated within the year. An unchanged line needs no rate.
- The preparer names the equity line that received last year's result and, if it moved, last year's other comprehensive income, and explains it. The reviewer sees this.
- The closing reserve is last year's reserve plus three differences at closing: opening net assets, changes in equity, and the result of the year. It is never a balancing figure. A difference that these do not explain stops the translation, rounding included. That rule is unchanged.
- PostgreSQL accepts a carried reserve only if it equals the approved one of the same client in the selected prior run (migration `202612240013_translation_reserve_opening`).
- The offline restore of several years requires the component to continue in the same currency and unchanged equity to cite the prior closing rate.
- Records made with a zero reserve keep their format and replay unchanged.

## Worked example, tested

| | 2026 | 2027 | 2028 |
| :--- | ---: | ---: | ---: |
| Closing rate | 0.25 | 0.28 | 0.27 |
| Opening reserve | 0.00 | 52.50 | 92.00 |
| Opening net assets | 0.00 | 37.50 | -15.00 |
| Changes in equity | 50.00 | -1.00 | 0.00 |
| Result of the year | 2.50 | 3.00 | 0.00 |
| Closing reserve (credit) | 52.50 | 92.00 | 77.00 |

Capital 1,000 at 0.20. Results 250, 300 and 100. Dividend 50 in May 2027 at 0.26.

## Evidence

- `apps/api/tests/consolidation-reserve-carry-ui.integration.ts`: three approved years through the API on PostgreSQL, refused inputs, six forged records refused by the database, and the 2027 translation prepared in Chromium at 1440 and 390 px.
- `packages/server/tests/component-translation.test.ts`: calculation, placement, omissions and an independent proof of the reserve.
- `packages/server/tests/group-restore.test.ts`: offline history with a reserve, and refusals for another rate, currency or client.
- `apps/api/tests/consolidation-period-alignment-ui.integration.ts`: the zero-reserve path is unchanged. Its check that a reserve blocks the next year was replaced, because that is the behavior this change removes.

## Limits

- A real worked example still needs the partner's acceptance under D10.
- With 2-decimal amounts, a closing rate of more than 4 decimals can leave a rounding difference of a millionth, which stops the translation. This is the earlier rule. The group-reporting owner may want to allow it.
- Partial ownership of a foreign subsidiary, acquisitions and disposals stay closed under D10.

Rollback: revert the code and restore the four functions from migrations `202612200011` and `202612200017`. Do this before a carried translation is approved; afterwards correct forward.
