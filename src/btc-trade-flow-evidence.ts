import { resolve } from 'node:path';
import { readPinnedBtcDatasetRecord } from './btc-dataset-catalog';
import { fundingPayment } from './paper-ledger';

export const BTC_TRADE_FLOW_ANCHORS = {
  audit: { path: 'btc-trade-flow-full-denominator-20261206/admission-with-partials.json', sha256: '0f7e3ad7d2ef5d4b337a482425d21353d81adfeef768e672dccbf8aac1fd4070' },
  funding: { path: 'btc-trade-flow-full-denominator-20261206/funding-witness.json', sha256: '11c5c51fc19b030e0238c424e6934d79a430429c3098ebfb6c80c3f468423634' },
};

const DAY = 86_400_000, STEP = 300_000, HOLD = 1_800_000, DELAY = 700, DEADLINE = 2_500;
const NS_PER_MS = 1_000_000n, HOUR_NS = 3_600_000_000_000n;
const MAX_ATOMS = 1500;
export const TRADE_FLOW_PATH_STATUS = [
  'complete', 'partial-closed', 'partial-cycle', 'entry-unverified', 'entry-no-fill', 'entry-below-model-minimum',
  'exit-unverified', 'exit-below-model-minimum', 'exit-outside-archive', 'holding-root-broken',
] as const;
export const TRADE_FLOW_BLOCKERS = [
  'insufficient-contiguous-development-days', 'insufficient-cycle-ceiling', 'unresolved-causal-intents',
  'account-settlement-unverified', 'representative-history-unverified',
] as const;
const chronological = ['filter-rejected', 'occupied-at-cutoff', 'unresolved-earlier-intent', 'trade-input-unknown'] as const;
const dispositions = ['kept', 'removed', 'trade-input-missing'] as const;

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid BTC trade-flow evidence');
}
function record(value: unknown) {
  check(value && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}
function list(value: unknown, limit: number) {
  check(Array.isArray(value) && value.length <= limit);
  return value as unknown[];
}
function integer(value: unknown, limit = Number.MAX_SAFE_INTEGER) {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= limit);
  return value;
}
function member<T extends string>(value: unknown, allowed: readonly T[]): T {
  const item = allowed.find(option => option === value);
  check(item !== undefined);
  return item;
}
function modeledAtoms(value: unknown) {
  if (value === null) return null;
  const leg = record(value);
  if (leg.status === 'no-depth') return 0;
  if (leg.status === 'no-rooted-quote' || leg.status === 'below-model-minimum') return null;
  check((leg.status === 'filled' || leg.status === 'partial') && typeof leg.filledAtoms === 'string' && /^[1-9]\d{0,3}$/.test(leg.filledAtoms));
  return integer(Number(leg.filledAtoms), MAX_ATOMS);
}
function receipt(value: unknown, cutoffMs: number) {
  const text = record(value).receiptNs;
  check(typeof text === 'string' && /^[1-9]\d{0,19}$/.test(text));
  const ns = BigInt(text), offset = ns - BigInt(cutoffMs) * NS_PER_MS;
  check(offset >= BigInt(DELAY) * NS_PER_MS && offset < BigInt(DEADLINE) * NS_PER_MS && ns % HOUR_NS !== 0n);
  return ns;
}

function pathsForDay(value: unknown, date: string) {
  const day = record(value), start = Date.parse(date + 'T00:00:00Z');
  check(/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(start) && new Date(start).toISOString().slice(0, 10) === date);
  const count = record(day.decisionCounts);
  check(Object.keys(count).every(key => [...dispositions, 'price-input-missing', 'price-signal-absent'].some(status => status === key)));
  check(Object.values(count).reduce<number>((sum, n) => sum + integer(n, 287), 0) === 287);
  const candidate = list(record(day.candidate).decisions, 287).map(record);
  const control = list(record(day.priceControl).decisions, 287).map(record);
  const statuses = [...TRADE_FLOW_PATH_STATUS, ...chronological];
  let previous = start;
  const paths = list(day.paths, 287).map((raw, index) => {
    const path = record(raw), decisionUs = integer(path.decisionUs), timeMs = decisionUs / 1000;
    check(timeMs > previous && timeMs < start + DAY && timeMs % STEP === 0 && path.exitUs === decisionUs + HOLD * 1000);
    previous = timeMs;
    check(candidate[index]?.decisionUs === decisionUs && control[index]?.decisionUs === decisionUs);
    const disposition = member(path.filterDisposition, dispositions);
    const status = member(path.status, TRADE_FLOW_PATH_STATUS);
    const candidateStatus = member(candidate[index].status, statuses), controlStatus = member(control[index].status, statuses);
    check((candidateStatus === 'filter-rejected') === (disposition === 'removed') &&
      (candidateStatus === status || chronological.some(reason => reason === candidateStatus)) &&
      (controlStatus === status || controlStatus === 'occupied-at-cutoff' || controlStatus === 'unresolved-earlier-intent'));
    const entryAtoms = modeledAtoms(path.buy), exitAtoms = modeledAtoms(path.sell);
    check((exitAtoms === null || (entryAtoms !== null && exitAtoms <= entryAtoms)) &&
      typeof path.bothWithinBaseCost === 'boolean' && (!path.bothWithinBaseCost || status === 'complete') &&
      (status !== 'complete' || (entryAtoms === MAX_ATOMS && exitAtoms === MAX_ATOMS)) &&
      (status !== 'partial-closed' || (entryAtoms !== null && entryAtoms > 0 && entryAtoms < MAX_ATOMS && exitAtoms === entryAtoms)));
    const exitMs = timeMs + HOLD, resolved = status === 'complete' || status === 'partial-closed';
    const fundingHour = resolved ? Number(receipt(path.sell, exitMs) / HOUR_NS) : null;
    const crossesFunding = resolved && Number(receipt(path.buy, timeMs) / HOUR_NS) !== fundingHour;
    return { timeMs, exitMs, disposition, status, entryAtoms, exitAtoms, candidateStatus, controlStatus,
      withinCap: path.bothWithinBaseCost, expectedBoundaryS: crossesFunding && fundingHour !== null ? fundingHour * 3600 : null };
  });
  check(paths.length === candidate.length && paths.length === control.length &&
    dispositions.every(status => (count[status] ?? 0) === paths.filter(path => path.disposition === status).length));
  return { date, paths };
}

function project(audit: Record<string, unknown>, funding: Record<string, unknown>, auditPin: string) {
  const gate = record(audit.decision), authority = record(audit.authority), fundingAuthority = record(funding.authority);
  check(audit.schema === 'algory-lighter-trade-flow-admission-audit-v1' && audit.marketId === 1 &&
    authority.developmentOnly === true && authority.admissionAuthorized === false && authority.strategyScored === false &&
    authority.ordersAuthorized === false && gate.disposition === 'park-before-scoring');
  check(funding.schema === 'algory-lighter-btc-modeled-holding-funding-v1' && funding.marketId === 1 &&
    funding.rawIocSha256 === auditPin && funding.maximumPositionBtc === '0.015' && fundingAuthority.developmentOnly === true &&
    fundingAuthority.strategyScored === false && fundingAuthority.ordersAuthorized === false && fundingAuthority.accountSettlementVerified === false);
  const buckets = Object.entries(record(audit.days)).sort(([a], [b]) => a.localeCompare(b));
  check(buckets.length > 0 && buckets.length <= 10 && gate.scheduledDates === buckets.length);
  const payments = list(funding.paths, 2870).map(record);
  let nextPayment = 0, contiguous = 0, longest = 0, previousDay = -DAY;
  const days = buckets.map(([date, value]) => {
    const { paths } = pathsForDay(value, date);
    const start = Date.parse(date + 'T00:00:00Z');
    contiguous = start === previousDay + DAY ? contiguous + 1 : 1;
    longest = Math.max(longest, contiguous);
    previousDay = start;
    return { date, paths: paths.map(({ expectedBoundaryS, ...path }) => {
      const row = payments[nextPayment++];
      check(row?.decisionUs === path.timeMs * 1000 && row.exitUs === path.exitMs * 1000 &&
        row.filterDisposition === path.disposition && row.rawStatus === path.status);
      const resolved = path.status === 'complete' || path.status === 'partial-closed';
      if (!resolved) {
        check(row.cashFlows === null);
        return { ...path, fundingMicros: null };
      }
      check(path.entryAtoms && row.heldAtoms === String(path.entryAtoms));
      const heldAtoms = path.entryAtoms;
      const cashFlows = list(row.cashFlows, 1).map(record);
      check(cashFlows.length === (expectedBoundaryS === null ? 0 : 1));
      const fundingMicros = cashFlows.reduce((total, flow) => {
        check(flow.boundaryS === expectedBoundaryS && typeof flow.valuePerBtc === 'string' && /^\d{1,7}\.\d{8}$/.test(flow.valuePerBtc));
        const payer = member(flow.payer, ['long', 'short'] as const);
        const amount = fundingPayment(BigInt(heldAtoms) * 1000n, flow.valuePerBtc, payer);
        check(flow.modeledPaymentMicros === amount.toString());
        return total + Number(amount);
      }, 0);
      return { ...path, fundingMicros };
    }) };
  });
  check(gate.priceSignals === nextPayment && payments.length === nextPayment && gate.largestContiguousDateBlock === longest);
  const all = days.flatMap(day => day.paths);
  const counts = record(gate.resultCounts);
  check(Object.keys(counts).every(status => TRADE_FLOW_PATH_STATUS.some(known => known === status)) &&
    TRADE_FLOW_PATH_STATUS.every(status => (counts[status] ?? 0) === all.filter(path => path.status === status).length));
  const lane = (candidate: boolean) => {
    const eligible = all.filter(path => path.withinCap && (!candidate || path.disposition === 'kept'));
    let ceiling = 0, next = 0;
    for (const path of eligible) {
      if (path.timeMs < next) continue;
      ceiling++;
      next = path.exitMs + DEADLINE;
    }
    const raw = record(record(gate.lanes)[candidate ? 'candidate' : 'priceControl']);
    check(raw.isolatedCostBoundedPairs === eligible.length && raw.nonoverlapUpperBound === ceiling);
    return { ceiling, closed: eligible.filter(path => (candidate ? path.candidateStatus : path.controlStatus) === 'complete').length };
  };
  const floors = record(gate.planningFloors);
  const blockers = list(gate.blockers, TRADE_FLOW_BLOCKERS.length).map(value => member(value, TRADE_FLOW_BLOCKERS));
  check(new Set(blockers).size === blockers.length && blockers.includes('account-settlement-unverified') && blockers.includes('representative-history-unverified'));
  const minimum = { days: integer(floors.minimumCompleteDailyBlocks, 366), cycles: integer(floors.minimumClosedCyclesPerLane, 1000) };
  const candidate = lane(true), control = lane(false);
  check(minimum.days > 0 && minimum.cycles > 0 &&
    blockers.includes('insufficient-contiguous-development-days') === (longest < minimum.days) &&
    blockers.includes('insufficient-cycle-ceiling') === (Math.min(candidate.ceiling, control.ceiling) < minimum.cycles));
  return { minimum, blockers, days, longest, candidate, control, priceSignals: all.length, scheduledDecisions: days.length * 287,
    fullPaths: all.filter(path => path.status === 'complete').length, partialClosed: all.filter(path => path.status === 'partial-closed').length,
    residualExits: all.filter(path => path.status === 'partial-cycle' && path.exitAtoms !== null).length };
}

export function readBtcTradeFlowEvidence(directory: string, anchors = BTC_TRADE_FLOW_ANCHORS) {
  const root = resolve(directory);
  const scope = { marketId: 1, developmentOnly: true, strategyScored: false, ordersAuthorized: false } as const;
  try {
    const audit = record(readPinnedBtcDatasetRecord(root, anchors.audit)), funding = record(readPinnedBtcDatasetRecord(root, anchors.funding));
    return { status: 'verified-record' as const, ...scope, ...project(audit, funding, anchors.audit.sha256),
      evidence: { audit: anchors.audit.sha256, funding: anchors.funding.sha256 } };
  } catch (error) {
    return { status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' as const : 'invalid' as const, ...scope };
  }
}
export type BtcTradeFlowEvidence = ReturnType<typeof readBtcTradeFlowEvidence>;
