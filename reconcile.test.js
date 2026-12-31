import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcile, formatMinor, stringifyReport } from './index.js';

const sale = (overrides = {}) => ({ id: 's1', type: 'sale', currency: 'USD', grossMinor: 10000, costMinor: 4000, ...overrides });
const refund = (overrides = {}) => ({ id: 'r1', type: 'refund', currency: 'USD', grossMinor: 2000, costMinor: 800, ...overrides });
const fees = (commissionMinor, acquiringMinor, acquiringTreatment = 'separate', otherMinor = 0) =>
  ({ commissionMinor, acquiringMinor, acquiringTreatment, otherMinor });
const payout = (amountMinor, id = 'p1', currency = 'USD') => ({ id, currency, amountMinor });

test('embedded acquiring is counted once and broken out in the waterfall', () => {
  const [r] = reconcile({
    transactions: [sale({ fees: fees(1000, 200, 'included', 500) })],
    settlements: [payout(8500)],
  });
  assert.equal(r.commissionMinor, 800n);
  assert.equal(r.acquiringMinor, 200n);
  assert.equal(r.totalFeesMinor, 1500n);
  assert.equal(r.expectedSettlementMinor, 8500n);
  assert.equal(r.contributionMinor, 4500n);
  assert.equal(r.discrepancyMinor, 0n);
  assert.equal(r.settlementStatus, 'matched');
  assert.equal(r.waterfall.lines[5].runningTotalMinor, 4500n);
});

test('same economics with acquiring charged separately gives same results', () => {
  const [included] = reconcile({ transactions: [sale({ fees: fees(1000, 250, 'included') })] });
  const [separate] = reconcile({ transactions: [sale({ fees: fees(750, 250) })] });
  assert.deepEqual(included, separate);
});

test('refund reduces revenue, returns cost and may credit commission and acquiring', () => {
  const [r] = reconcile({ transactions: [
    sale({ fees: fees(1000, 200, 'included') }),
    refund({ fees: fees(-200, -40, 'included') }),
  ] });
  assert.equal(r.netRevenueMinor, 8000n);
  assert.equal(r.commissionMinor, 640n);
  assert.equal(r.acquiringMinor, 160n);
  assert.equal(r.costOfGoodsMinor, 3200n);
  assert.equal(r.expectedSettlementMinor, 7200n);
  assert.equal(r.contributionMinor, 4000n);
});

test('refund credit sign is explicit; a damaged return may have zero recovered cost', () => {
  const [r] = reconcile({ transactions: [sale(), refund({
    grossMinor: 10000, costMinor: 0, fees: fees(0, 25),
  })] });
  assert.equal(r.netRevenueMinor, 0n);
  assert.equal(r.expectedSettlementMinor, -25n);
  assert.equal(r.contributionMinor, -4025n);
});

test('missing cost is unknown, not free; known partial cost is separate', () => {
  const [r] = reconcile({ transactions: [sale(), refund({ costMinor: null }),
    sale({ id: 's2', costMinor: 0 }), { id: 's3', currency: 'USD', type: 'sale', grossMinor: '50' }] });
  assert.deepEqual(r.unknownCostEventIds, ['r1', 's3']);
  assert.equal(r.knownCostOfGoodsMinor, 4000n);
  assert.equal(r.costOfGoodsMinor, null);
  assert.equal(r.contributionMinor, null);
  assert.equal(r.waterfall.lines[5].deltaMinor, null);
  assert.equal(r.waterfall.lines[5].runningTotalMinor, null);
  assert.equal(r.expectedSettlementMinor, 18050n);
});

test('zero cost is known and zero actual payout is distinct from missing', () => {
  const [r] = reconcile({ transactions: [sale({ grossMinor: 0, costMinor: 0 })], settlements: [payout(0)] });
  assert.equal(r.contributionMinor, 0n);
  assert.equal(r.settlementStatus, 'matched');
  const [s] = reconcile({ transactions: [sale({ grossMinor: 0, costMinor: 0 })] });
  assert.equal(s.actualSettlementMinor, null);
  assert.equal(s.discrepancyMinor, null);
  assert.equal(s.settlementStatus, 'notProvided');
});

test('settlement-only adjustment affects expected payout but not contribution', () => {
  const [r] = reconcile({ transactions: [
    sale(),
    { id: 'f1', currency: 'USD', type: 'fee', fees: fees(300, 0, 'none', 100) },
    { id: 'a1', currency: 'USD', type: 'adjustment', settlementAdjustmentMinor: -500 },
  ], settlements: [payout(7000), payout(2000, 'p2')] });
  assert.equal(r.expectedSettlementMinor, 9100n);
  assert.equal(r.actualSettlementMinor, 9000n);
  assert.equal(r.discrepancyMinor, -100n);
  assert.equal(r.settlementStatus, 'different');
  assert.equal(r.contributionMinor, 5600n);
});

test('actual > expected reports positive difference', () => {
  const [r] = reconcile({ transactions: [sale()], settlements: [payout(10500)] });
  assert.equal(r.discrepancyMinor, 500n);
});

test('currency summaries cannot silently cancel each other', () => {
  const r = reconcile({ transactions: [sale(), sale({ currency: 'EUR', grossMinor: '100' })],
    settlements: [payout(9900), payout(200, 'p1', 'EUR')] });
  assert.deepEqual(r.map(x => x.currency), ['EUR', 'USD']);
  assert.deepEqual(r.map(x => x.discrepancyMinor), [100n, -100n]);
});

test('settlement without expected transactions is reported not silently discarded', () => {
  const [r] = reconcile({ transactions: [], settlements: [payout(300)] });
  assert.equal(r.expectedSettlementMinor, 0n);
  assert.equal(r.discrepancyMinor, 300n);
  assert.equal(r.transactionCount, 0);
});

test('negative settlement / deduction is supported', () => {
  const [r] = reconcile({ transactions: [
    { type: 'fee', id: 'f1', currency: 'USD', fees: fees(10, 5) },
  ], settlements: [payout(-15)] });
  assert.equal(r.expectedSettlementMinor, -15n);
  assert.equal(r.settlementStatus, 'matched');
});

test('bigint and integer strings beyond Number.MAX_SAFE_INTEGER stay exact', () => {
  const [r] = reconcile({ transactions: [sale({
    grossMinor: '900719925474099300001', costMinor: 900719925474099300000n,
  })], settlements: [payout('900719925474099300001')] });
  assert.equal(r.contributionMinor, 1n);
  assert.equal(r.discrepancyMinor, 0n);
  assert.match(stringifyReport(r), /"grossRevenueMinor": "900719925474099300001"/);
});

test('unsafe numbers, decimal strings, scientific notation, null gross, and negative gross rejected', () => {
  for (const grossMinor of [1.01, 9007199254740992, '1.00', '1e3', null, undefined, -1, '-1', '+2', '02']) {
    assert.throws(() => reconcile({ transactions: [sale({ grossMinor })] }));
  }
});

test('invalid / impossible fee modes and amounts rejected', () => {
  for (const f of [
    fees(100, 200, 'included'),
    fees(-100, -200, 'included'),
    fees(100, -2, 'included'),
    fees(-100, 2, 'included'),
    fees(100, 1, 'none'),
    fees(100, 0, 'typo'),
    { commissionMinor: 10, acquiringTreatment: 'included' },
    { commissionMinor: 10, acquiringTreatment: 'separate' },
    { commissionMinor: 10 },
    { acquiringTreatment: 'none', commissionMinor: 0.1 },
  ]) assert.throws(() => reconcile({ transactions: [sale({ fees: f })] }));
});

test('unknown fields and invalid shape fail instead of losing data', () => {
  for (const row of [sale({ grsMinor: 40 }), sale({ currency: 'usd' }),
    sale({ id: '' }), sale({ id: 'trim ' }), sale({ costMinor: -1 }), null,
    { type: 'adjustment', id: 'a1', currency: 'USD' },
    { type: 'fee', id: 'f1', currency: 'USD' }]) {
    assert.throws(() => reconcile({ transactions: [row] }));
  }
  assert.throws(() => reconcile({ transactions: [], sttlements: [] }));
  assert.throws(() => reconcile({ transactions: null }));
  assert.throws(() => reconcile({ transactions: [], settlements: null }));
});

test('duplicate IDs within an event type and currency are rejected', () => {
  assert.throws(() => reconcile({ transactions: [sale(), sale()] }), /duplicate/);
  assert.throws(() => reconcile({ transactions: [sale(), refund({ id: 's1' })] }), /duplicate/);
  assert.throws(() => reconcile({ transactions: [], settlements: [payout(1), payout(2)] }), /duplicate/);
  assert.equal(reconcile({ transactions: [sale()], settlements: [payout(10000, 's1')] })[0].settlementStatus, 'matched');
});

test('formatting explicit scales is lossless', () => {
  assert.equal(formatMinor('123456789012345678901'), '1234567890123456789.01');
  assert.equal(formatMinor(-1n), '-0.01');
  assert.equal(formatMinor(12, 0), '12');
  assert.equal(formatMinor(7, 3), '0.007');
  assert.equal(formatMinor(0), '0.00');
  assert.throws(() => formatMinor(1, -1));
});

test('data is not mutated and repeated executions are deterministic', () => {
  const input = { transactions: [sale({ fees: fees(1000, 20, 'included') })] };
  Object.freeze(input.transactions[0].fees);
  Object.freeze(input.transactions[0]);
  Object.freeze(input.transactions);
  Object.freeze(input);
  assert.deepEqual(reconcile(input), reconcile(input));
});

test('empty arrays give empty summary', () => {
  assert.deepEqual(reconcile({ transactions: [] }), []);
});
