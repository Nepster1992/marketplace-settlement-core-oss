/**
 * Marketplace finance reconciliation without implicit currency conversion,
 * floating-point money, or provider-specific assumptions.
 */
const own = (obj, key) => Object.hasOwn(obj, key);

function object(value, label) {
  if (value === null || typeof value !== 'object' ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new TypeError(`${label}: expected a plain object`);
  }
  return value;
}

function fields(value, allowed, label) {
  object(value, label);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || !allowed.includes(key)) {
      throw new TypeError(`${label}: unsupported field ${String(key)}`);
    }
  }
}

function required(obj, key, label) {
  if (!own(obj, key)) throw new TypeError(`${label}.${key}: required`);
  return obj[key];
}

function integer(value, label) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?(?:0|[1-9]\d*)$/.test(value)) return BigInt(value);
  throw new TypeError(`${label}: expected bigint, decimal integer string, or safe integer number`);
}

function nonnegative(value, label) {
  const amount = integer(value, label);
  if (amount < 0n) throw new RangeError(`${label}: expected a nonnegative amount`);
  return amount;
}

function optionalInteger(obj, key, label) {
  return own(obj, key) ? integer(obj[key], `${label}.${key}`) : 0n;
}

function currency(value, label) {
  if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value)) {
    throw new TypeError(`${label}: expected a three-letter uppercase currency code`);
  }
  return value;
}

function eventId(value, label) {
  if (typeof value !== 'string' || !value || value.trim() !== value) {
    throw new TypeError(`${label}: expected a nonempty string without surrounding whitespace`);
  }
  return value;
}

function parseFees(value, label) {
  fields(value, ['commissionMinor', 'acquiringMinor', 'acquiringTreatment', 'otherMinor'], label);
  const reportedCommission = optionalInteger(value, 'commissionMinor', label);
  const other = optionalInteger(value, 'otherMinor', label);
  const mode = required(value, 'acquiringTreatment', label);
  if (!['included', 'separate', 'none'].includes(mode)) {
    throw new TypeError(`${label}.acquiringTreatment: use included, separate, or none`);
  }
  const acquiring = mode === 'none'
    ? optionalInteger(value, 'acquiringMinor', label)
    : integer(required(value, 'acquiringMinor', label), `${label}.acquiringMinor`);
  if (mode === 'none' && acquiring !== 0n) {
    throw new RangeError(`${label}: nonzero acquiring conflicts with none`);
  }
  // With included acquiring, the stated commission is a total charge (or
  // credit), of which acquiring is one part with the same direction.
  if (mode === 'included' &&
      ((acquiring > 0n && (reportedCommission < acquiring)) ||
       (acquiring < 0n && (reportedCommission > acquiring)))) {
    throw new RangeError(`${label}: included acquiring must be a same-sign component of commissionMinor`);
  }
  return {
    commission: mode === 'included' ? reportedCommission - acquiring : reportedCommission,
    acquiring,
    other,
  };
}

function emptyTotals(code) {
  return {
    currency: code,
    grossRevenueMinor: 0n,
    refundsMinor: 0n,
    commissionMinor: 0n,
    acquiringMinor: 0n,
    otherFeesMinor: 0n,
    knownCostOfGoodsMinor: 0n,
    unknownCostEventIds: [],
    settlementAdjustmentsMinor: 0n,
    actualSettlementMinor: null,
    transactionCount: 0,
    settlementCount: 0,
    transactionIds: new Set(),
    settlementIds: new Set(),
  };
}

function claimId(set, id, label) {
  if (set.has(id)) throw new RangeError(`${label}: duplicate event id ${JSON.stringify(id)} in this currency`);
  set.add(id);
}

function waterfall(totals, costOfGoods, netRevenue, contribution) {
  let total = 0n;
  const lines = [
    ['sales', totals.grossRevenueMinor],
    ['refunds', -totals.refundsMinor],
    ['commission', -totals.commissionMinor],
    ['acquiring', -totals.acquiringMinor],
    ['otherFees', -totals.otherFeesMinor],
    ['costOfGoods', costOfGoods === null ? null : -costOfGoods],
  ].map(([kind, deltaMinor]) => {
    total = deltaMinor === null || total === null ? null : total + deltaMinor;
    return { kind, deltaMinor, runningTotalMinor: total };
  });
  return { netRevenueMinor: netRevenue, contributionMinor: contribution, lines };
}

function summarize(t) {
  const netRevenue = t.grossRevenueMinor - t.refundsMinor;
  const fees = t.commissionMinor + t.acquiringMinor + t.otherFeesMinor;
  const netAfterFees = netRevenue - fees;
  const expectedSettlement = netAfterFees + t.settlementAdjustmentsMinor;
  const costOfGoods = t.unknownCostEventIds.length ? null : t.knownCostOfGoodsMinor;
  const contribution = costOfGoods === null ? null : netAfterFees - costOfGoods;
  const discrepancy = t.actualSettlementMinor === null
    ? null : t.actualSettlementMinor - expectedSettlement;
  return {
    currency: t.currency,
    transactionCount: t.transactionCount,
    settlementCount: t.settlementCount,
    grossRevenueMinor: t.grossRevenueMinor,
    refundsMinor: t.refundsMinor,
    netRevenueMinor: netRevenue,
    commissionMinor: t.commissionMinor,
    acquiringMinor: t.acquiringMinor,
    otherFeesMinor: t.otherFeesMinor,
    totalFeesMinor: fees,
    netAfterFeesMinor: netAfterFees,
    knownCostOfGoodsMinor: t.knownCostOfGoodsMinor,
    unknownCostEventIds: [...t.unknownCostEventIds],
    costOfGoodsMinor: costOfGoods,
    contributionMinor: contribution,
    settlementAdjustmentsMinor: t.settlementAdjustmentsMinor,
    expectedSettlementMinor: expectedSettlement,
    actualSettlementMinor: t.actualSettlementMinor,
    discrepancyMinor: discrepancy,
    settlementStatus: discrepancy === null ? 'notProvided' : discrepancy === 0n ? 'matched' : 'different',
    waterfall: waterfall(t, costOfGoods, netRevenue, contribution),
  };
}

/**
 * Reconcile normalized event rows and actual settlement rows over the same
 * reporting scope. Returns one independent summary per currency, sorted by
 * currency code. Money in output is bigint, except missing amounts are null.
 */
export function reconcile(input) {
  fields(input, ['transactions', 'settlements'], 'input');
  const transactions = required(input, 'transactions', 'input');
  const settlements = own(input, 'settlements') ? input.settlements : [];
  if (!Array.isArray(transactions)) throw new TypeError('input.transactions: expected array');
  if (!Array.isArray(settlements)) throw new TypeError('input.settlements: expected array');

  const currencies = new Map();
  function totalsFor(code) {
    if (!currencies.has(code)) currencies.set(code, emptyTotals(code));
    return currencies.get(code);
  }

  for (const [index, row] of transactions.entries()) {
    const label = `transactions[${index}]`;
    object(row, label);
    const type = required(row, 'type', label);
    const base = ['id', 'currency', 'type'];
    if (type === 'sale' || type === 'refund') {
      fields(row, [...base, 'grossMinor', 'costMinor', 'fees'], label);
    } else if (type === 'fee') {
      fields(row, [...base, 'fees'], label);
    } else if (type === 'adjustment') {
      fields(row, [...base, 'settlementAdjustmentMinor'], label);
    } else {
      throw new TypeError(`${label}.type: use sale, refund, fee, or adjustment`);
    }
    const code = currency(required(row, 'currency', label), `${label}.currency`);
    const id = eventId(required(row, 'id', label), `${label}.id`);
    const t = totalsFor(code);
    claimId(t.transactionIds, id, label);
    t.transactionCount += 1;

    if (type === 'sale' || type === 'refund') {
      const gross = nonnegative(required(row, 'grossMinor', label), `${label}.grossMinor`);
      if (type === 'sale') t.grossRevenueMinor += gross;
      else t.refundsMinor += gross;
      if (!own(row, 'costMinor') || row.costMinor === null) {
        t.unknownCostEventIds.push(id);
      } else {
        const cost = nonnegative(row.costMinor, `${label}.costMinor`);
        t.knownCostOfGoodsMinor += type === 'sale' ? cost : -cost;
      }
    }

    if (type === 'fee' || own(row, 'fees')) {
      const f = parseFees(required(row, 'fees', label), `${label}.fees`);
      t.commissionMinor += f.commission;
      t.acquiringMinor += f.acquiring;
      t.otherFeesMinor += f.other;
    }

    if (type === 'adjustment') {
      t.settlementAdjustmentsMinor += integer(
        required(row, 'settlementAdjustmentMinor', label), `${label}.settlementAdjustmentMinor`,
      );
    }
  }

  for (const [index, row] of settlements.entries()) {
    const label = `settlements[${index}]`;
    fields(row, ['id', 'currency', 'amountMinor'], label);
    const code = currency(required(row, 'currency', label), `${label}.currency`);
    const id = eventId(required(row, 'id', label), `${label}.id`);
    const t = totalsFor(code);
    claimId(t.settlementIds, id, label);
    t.actualSettlementMinor = (t.actualSettlementMinor ?? 0n) +
      integer(required(row, 'amountMinor', label), `${label}.amountMinor`);
    t.settlementCount += 1;
  }

  return [...currencies.values()].sort((a, b) => a.currency < b.currency ? -1 : 1).map(summarize);
}

/** Losslessly render minor units, with an explicit scale (e.g. 2 for cents). */
export function formatMinor(value, fractionDigits = 2) {
  const amount = integer(value, 'value');
  if (!Number.isInteger(fractionDigits) || fractionDigits < 0 || fractionDigits > 9) {
    throw new RangeError('fractionDigits: expected integer from 0 to 9');
  }
  const sign = amount < 0n ? '-' : '';
  const digits = (amount < 0n ? -amount : amount).toString().padStart(fractionDigits + 1, '0');
  if (fractionDigits === 0) return sign + digits;
  return sign + digits.slice(0, -fractionDigits) + '.' + digits.slice(-fractionDigits);
}

/** JSON encodes bigint as strings without losing money precision. */
export function stringifyReport(report, space = 2) {
  return JSON.stringify(report, (_key, value) => typeof value === 'bigint' ? value.toString() : value, space);
}
