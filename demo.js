import { reconcile, formatMinor, stringifyReport } from './index.js';

// Entirely invented sample data; no real business, transaction or account.
const sample = {
  transactions: [
    { id: 'demo-sale-a', type: 'sale', currency: 'USD', grossMinor: '10000', costMinor: '4000',
      fees: { commissionMinor: '1000', acquiringMinor: '200', acquiringTreatment: 'included', otherMinor: '500' } },
    { id: 'demo-return-b', type: 'refund', currency: 'USD', grossMinor: '2000', costMinor: '800',
      fees: { commissionMinor: '-200', acquiringMinor: '-40', acquiringTreatment: 'included' } },
    { id: 'demo-adjustment-c', type: 'adjustment', currency: 'USD', settlementAdjustmentMinor: '-100' },
    { id: 'demo-sale-d', type: 'sale', currency: 'EUR', grossMinor: '7200',
      fees: { commissionMinor: '500', acquiringMinor: '150', acquiringTreatment: 'separate' } },
  ],
  settlements: [
    { id: 'demo-payout-a', currency: 'USD', amountMinor: '6600' },
  ],
};

const report = reconcile(sample);
for (const r of report) {
  const render = v => v === null ? 'unknown' : formatMinor(v);
  console.log(`${r.currency}: net revenue ${render(r.netRevenueMinor)} | expected payout ${render(r.expectedSettlementMinor)} | actual ${render(r.actualSettlementMinor)} | difference (actual - expected) ${render(r.discrepancyMinor)} | contribution ${render(r.contributionMinor)}`);
}
console.log('\nLossless JSON report:');
console.log(stringifyReport(report));
