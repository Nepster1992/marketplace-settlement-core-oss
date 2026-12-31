# Marketplace Settlement Core

[Документация на русском](README.ru.md)

A small, dependency-free ES module that turns already normalized marketplace
events and settlement records into exact, per-currency financial summaries.
No live integrations, actual
financial data, account IDs, internal references or external calls are included.

Useful when a report includes payment processing (acquiring) inside commission
and a second report shows it as a separate deduction: choose the correct mapping
per event, rather than deducting the same amount twice.

## Run locally

Requires Node.js 20+. No install step, dependency download, network request,
telemetry, database or credentials.

```sh
npm test
npm run demo
```

The example prints a synthetic USD report with sales 100.00, refunds 20.00,
fees 13.00, settlement adjustment -1.00, expected and actual payout 66.00,
contribution 35.00; the synthetic EUR report has neither actual payout nor
known cost and correctly reports both as unknown.

## Library API

```js
import { reconcile, formatMinor, stringifyReport } from './index.js';

const [report] = reconcile({
  transactions: [
    {
      id: 'example-sale-1',
      currency: 'USD',
      type: 'sale',
      grossMinor: '10000',
      costMinor: '4000',
      fees: {
        commissionMinor: '1000',
        acquiringMinor: '200',
        acquiringTreatment: 'included',
        otherMinor: '500'
      }
    },
    {
      id: 'example-return-1',
      currency: 'USD',
      type: 'refund',
      grossMinor: '2000',
      costMinor: '800',
      fees: {
        commissionMinor: '-200',
        acquiringMinor: '-40',
        acquiringTreatment: 'included'
      }
    }
  ],
  settlements: [
    { id: 'example-payout-1', currency: 'USD', amountMinor: '6700' }
  ]
});

console.log(formatMinor(report.expectedSettlementMinor)); // 67.00
console.log(formatMinor(report.discrepancyMinor)); // 0.00
console.log(formatMinor(report.contributionMinor)); // 35.00
console.log(stringifyReport(report)); // all bigint amounts encoded as strings
```

### Data contract

- `reconcile({ transactions, settlements = [] })`: strictly validates rows and
  returns a sorted array containing one report per currency observed in either
  input. Does not mutate input. Unknown fields and duplicate IDs within each
  collection and currency are rejected; there is no silent de-duplication.
- Money: pass **integer minor units** (bigint, canonical decimal integer string
  or safe integer JS number). Prefer strings at JSON boundaries. No floating
  point math or inferred exchange rates. Caller normalizes currency units
  and ensures identical scale within each currency; `USD` cents, `JPY` yen, etc.
  Currency codes are structurally validated as three uppercase letters. Actual
  ISO membership and scale must be validated by the caller.
- Each transaction is a plain object with unique `id` within its currency,
  `currency`, and `type`. A sale or refund includes nonnegative
  `grossMinor`. Optional `costMinor` is nonnegative, explicitly zero,
  or null/omitted for unknown. Sale cost is expensed; refund cost is restored
  to inventory. Use zero refund cost where inventory was not recovered.
- Sale/refund can have `fees`; a standalone `fee` event requires
  `fees` and no gross/cost values. Omitting `fees` on sale/refund means
  there were no fee amounts to include on this event. Do not omit known but
  unmeasured fees: obtain complete figures before relying on reconciliation.
- `fees` is a plain object with required `acquiringTreatment`, optional
  `commissionMinor`, optional `otherMinor`; positive amounts are charges,
  negative amounts are credits, **including on refund events**. No automatic
  sign reversal for fees. Omitting a fee amount is zero, not an unknown.
    - `included`: `acquiringMinor` required, stated commission is total,
      acquiring is its same-sign component; commission excluding acquiring =
      reported commission minus acquiring, total deduction is reported commission.
    - `separate`: `acquiringMinor` required, commission excludes acquiring;
      total charge is commission plus acquiring.
    - `none`: acquiring absent or zero, commission excludes acquiring.
  Include exactly one representation of each charge/credit at normalization.
- A standalone `adjustment` event requires signed
  `settlementAdjustmentMinor`: e.g. a payout timing/hold adjustment or release.
  This changes expected payout only, not profit. Do not put an operating
  expense on this type.
- Each settlement is `{ id, currency, amountMinor }`, signed (negative when
  debited), with an ID unique within currency in settlements. Zero actual
  payout may be represented explicitly. If no actual record exists for a
  currency, `actualSettlementMinor` and `discrepancyMinor` are null.
- `formatMinor(value, fractionDigits = 2)`: exact decimal representation,
  explicit precision 0–9; does not determine currency's fraction digits.
- `stringifyReport(report, space = 2)`: JSON serialization with bigint
  encoded as decimal strings and null preserved; do not coerce to Number.

### Calculation and sign conventions

Gross sales and refund totals are nonnegative; all net totals can be negative.
Fee totals can be negative if credits exceed charges. Per currency:

```
netRevenue = grossRevenue - refunds
commission (exclusive) = reported commission - included acquiring
totalFees = commission (exclusive) + acquiring + otherFees
netAfterFees = netRevenue - totalFees
expectedSettlement = netAfterFees + settlementAdjustments
discrepancy = actualSettlement - expectedSettlement
netCostOfGoods = sale costs - recovered refund costs
contribution = netAfterFees - netCostOfGoods
```

Actual and expected are compared only for the same selected reporting scope.
Status is `matched`, `different`, or `notProvided`. Negative difference
means less paid than expected; positive means more. A report with transactions
missing and an actual payout still shows a discrepancy; it does not invent sales.

Fields: `currency`, `transactionCount`, `settlementCount`,
`grossRevenueMinor`, `refundsMinor`, `netRevenueMinor`,
`commissionMinor` (exclusive), `acquiringMinor`, `otherFeesMinor`,
`totalFeesMinor`, `netAfterFeesMinor`, `knownCostOfGoodsMinor`,
`unknownCostEventIds`, `costOfGoodsMinor`, `contributionMinor`,
`settlementAdjustmentsMinor`, `expectedSettlementMinor`,
`actualSettlementMinor`, `discrepancyMinor`, `settlementStatus`,
`waterfall`. Amounts are bigint except explicitly unknown values, which are
null. When any sale/refund has unknown cost, cost and contribution remain null;
known partial cost is separately visible.

The waterfall contains `netRevenueMinor`, `contributionMinor`, and lines
(sales, refunds, commission, acquiring, other fees, costs), each with
`kind`, signed `deltaMinor`, and `runningTotalMinor`. Unknown cost yields a
null contribution endpoint rather than a misleading profit estimate.

## Limits

This is not accounting/tax advice or a general ledger, nor a marketplace SDK.
It does not parse real platform CSVs, verify field semantics, perform VAT,
FX, inventory costing or cash/accrual adjustments automatically. It does not
match individual payouts to individual sales or prove that real fees and
settlement records are complete. Caller must select matching dates, seller,
scope, currency units and correctly normalize signs/modes; never mix different
sellers or periods in a run. Contribution is sales minus returns, listed
fees and net COGS, not net business profit; taxes, salaries, overheads, etc.
are outside scope unless modeled upstream. No claim of production testing or
external users. A real integration would require separate schema validation
and a review of the relevant report before use.

## License and project status

MIT (see [LICENSE](LICENSE)). Version 0.1.0 is an initial implementation tested
against synthetic data only. It is not published to npm. Contributions and
reproducible, synthetic bug reports are welcome. Never upload real statements,
credentials or personal information to this repository.
