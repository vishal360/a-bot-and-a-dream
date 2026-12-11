/** Replay exact modeled IOC settlements before any paired BTC statistics are admitted. */
import { floorDiv } from './paper-ledger';
import { btcMarkedValueMicros } from './btc-valuation';
import type { BtcBootstrapPlan } from './btc-statistics-input';

const DAY = 86_400_000, HOUR = 3_600_000, HOLD = 1_800_000, NS = 1_000_000n;
const FULL_SIZE = 1500n;
const MAX = BigInt(Number.MAX_SAFE_INTEGER);
const AUTHORITY = { researchOnly: true, admission: false, ordersAuthorized: false } as const;

type Mark = { timeMs: number; publicationNs: string; receiptNs: string; bidPriceAtoms: string };
type Funding = { timeMs: number; lowMicrosPerBtc: string; highMicrosPerBtc: string };
type Fill = { receiptNs: string; filledAtoms: string; quoteMicros: string; feeMicros: string };
type Leg = { state: 'unavailable' } | { state: 'observed-no-fill' } | { state: 'fill'; fill: Fill };
export type EconomicCycle = { entryDecisionMs: number; exitDecisionMs: number; holdingPathProven: boolean; entry: Leg; exit: Leg | null };
export type BookIocEconomicsInput = {
  fromMs: number; toMs: number; initialCapitalMicros: number; candidate: EconomicCycle[]; control: EconomicCycle[];
  settlementBounds: Funding[]; marks: Mark[]; fundingScenario: 'low' | 'high'; bootstrap: BtcBootstrapPlan;
};

function require(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function exact(value: string, label: string, nonnegative = true) {
  require(typeof value === 'string' && /^(?:0|-?[1-9][0-9]{0,21})$/.test(value), `Invalid ${label}`);
  const result = BigInt(value);
  require(!nonnegative || result >= 0n, `Negative ${label}`);
  return result;
}

function onClock(decision: number, fill: Fill) {
  const time = exact(fill.receiptNs, 'IOC receipt');
  const at = BigInt(decision) * NS;
  require(at < time && time < at + 2500n * NS, 'IOC settlement is outside the frozen receipt window');
  const atoms = exact(fill.filledAtoms, 'fill quantity'), quote = exact(fill.quoteMicros, 'settled quote'), fee = exact(fill.feeMicros, 'settled fee');
  require(atoms > 0n && atoms <= FULL_SIZE && quote > 0n && fee <= quote, 'Invalid modeled settlement sizes');
  return { time, atoms, quote, fee };
}

type LaneEvent =
  | { kind: 'buy' | 'sell'; time: bigint; atoms: bigint; quote: bigint; fee: bigint }
  | { kind: 'funding'; time: bigint; perBtc: bigint }
  | { kind: 'mark'; time: bigint; timeMs: number };

function settlementEvents(cycles: EconomicCycle[], fromMs: number, toMs: number) {
  const events: LaneEvent[] = [];
  const blockers: { timeMs: number; reason: string }[] = [];
  let previousExit = fromMs - 1, closed = 0, fullSizeClosed = 0;
  for (const cycle of cycles) {
    const { entryDecisionMs: at, exitDecisionMs: exitAt, entry, exit } = cycle;
    require(Number.isSafeInteger(at) && at >= fromMs && at < toMs && at % 300_000 === 0 &&
      exitAt === at + HOLD && at > previousExit, 'Modeled IOC cycles overlap or change the frozen schedule');
    previousExit = exitAt;
    if (entry.state === 'unavailable') {
      require(exit === null, 'Unavailable entry cannot have a modeled exit');
      blockers.push({ timeMs: at, reason: 'unresolved-entry' });
      continue;
    }
    if (entry.state === 'observed-no-fill') {
      require(exit === null, 'An observed no-fill cannot have a modeled exit');
      continue;
    }
    const bought = onClock(at, entry.fill);
    if (exit?.state !== 'fill') {
      blockers.push({ timeMs: exitAt, reason: 'unresolved-exit' });
      continue;
    }
    const sold = onClock(exitAt, exit.fill);
    require(sold.atoms <= bought.atoms, 'Modeled exit sells more than the entry filled');
    if (sold.atoms !== bought.atoms) blockers.push({ timeMs: exitAt, reason: 'residual-inventory' });
    else if (!cycle.holdingPathProven) blockers.push({ timeMs: at, reason: 'unproven-holding-path' });
    else if (sold.time >= BigInt(toMs) * NS) blockers.push({ timeMs: exitAt, reason: 'exit-outside-scoring-window' });
    else {
      events.push({ kind: 'buy', ...bought }, { kind: 'sell', ...sold });
      closed++;
      if (bought.atoms === FULL_SIZE) fullSizeClosed++;
    }
  }
  return { events, blockers, closed, fullSizeClosed };
}

function runLane(events: LaneEvent[], marks: Map<number, Mark>, capital: bigint) {
  events.sort((a, b) => a.time < b.time ? -1 : a.time > b.time ? 1 : Number(a.kind === 'mark') - Number(b.kind === 'mark'));
  const points: number[] = [];
  let cash = capital, held = 0n, fees = 0n, funding = 0n;
  const blocked = (event: LaneEvent, reason: string) => ({ status: 'blocked' as const, timeMs: Number(event.time / NS), reason });
  for (const [i, event] of events.entries()) {
    const next = events[i + 1];
    if (next?.time === event.time && next.kind !== 'mark' &&
      ((event.kind === 'buy' || event.kind === 'sell') || (next.kind === 'buy' || next.kind === 'sell'))) {
      return blocked(event, 'ambiguous-settlement-order');
    }
    if (event.kind === 'buy' || event.kind === 'sell') {
      held += event.kind === 'buy' ? event.atoms : -event.atoms;
      cash += (event.kind === 'buy' ? -event.quote : event.quote) - event.fee;
      fees += event.fee;
      if (held < 0n || cash < 0n) return blocked(event, 'insufficient-capital-or-inventory');
    } else if (event.kind === 'funding') {
      const amount = floorDiv(held * event.perBtc, 100_000n);
      funding += amount;
      cash += amount;
      if (cash < 0n) return blocked(event, 'funding-exhausts-cash');
    } else if (event.kind === 'mark') {
      let value = 0n;
      if (held > 0n) {
        const mark = marks.get(event.timeMs);
        if (!mark) return blocked(event, 'missing-causal-daily-mark');
        value = btcMarkedValueMicros(held, 5, exact(mark.bidPriceAtoms, 'mark price'), 1);
      }
      const equity = cash + value;
      if (equity <= 0n || equity > MAX) return blocked(event, 'equity-outside-exact-statistics-range');
      points.push(Number(equity));
    }
  }
  require(held === 0n, 'Economic trace ended with unaccounted inventory');
  return { status: 'ready' as const, points, feesMicros: fees.toString(), fundingMicros: funding.toString() };
}

export function prepareBookIocEconomics(input: BookIocEconomicsInput) {
  const { fromMs, toMs, initialCapitalMicros, settlementBounds, bootstrap } = input;
  require(Number.isSafeInteger(fromMs) && Number.isSafeInteger(toMs) && fromMs >= 0 && fromMs % DAY === 0 && toMs % DAY === 0 &&
    toMs > fromMs && (toMs - fromMs) / DAY <= 1827 && Number.isSafeInteger(initialCapitalMicros) && initialCapitalMicros > 0 &&
    ['low', 'high'].includes(input.fundingScenario), 'Invalid IOC economics window or initial capital');
  const funding: LaneEvent[] = [];
  require(settlementBounds.length === (toMs - fromMs) / HOUR - 1, 'Funding must cover every interior hour of the economics window');
  for (const [i, f] of settlementBounds.entries()) {
    require(f.timeMs === fromMs + (i + 1) * HOUR, 'Missing, duplicate or reordered funding boundary');
    const low = exact(f.lowMicrosPerBtc, 'lower funding bound', false), high = exact(f.highMicrosPerBtc, 'upper funding bound', false);
    require(low <= high, 'Inverted funding bounds');
    funding.push({ kind: 'funding', time: BigInt(f.timeMs) * NS, perBtc: input.fundingScenario === 'low' ? low : high });
  }
  const markMap = new Map<number, Mark>();
  for (const mark of input.marks) {
    require(Number.isSafeInteger(mark.timeMs) && mark.timeMs >= fromMs && mark.timeMs <= toMs && mark.timeMs % DAY === 0 &&
      !markMap.has(mark.timeMs), 'Invalid or duplicate daily mark');
    const receipt = exact(mark.receiptNs, 'mark receipt'), published = exact(mark.publicationNs, 'mark publication');
    const at = BigInt(mark.timeMs) * NS;
    require(published <= receipt && receipt < at && at - published <= 1500n * NS &&
      exact(mark.bidPriceAtoms, 'mark price') > 0n, 'Daily mark is noncausal, stale or empty');
    markMap.set(mark.timeMs, mark);
  }
  const marks: LaneEvent[] = Array.from({ length: (toMs - fromMs) / DAY + 1 }, (_, i) => {
    const timeMs = fromMs + i * DAY;
    return { kind: 'mark', time: BigInt(timeMs) * NS, timeMs };
  });
  const candidate = settlementEvents(input.candidate, fromMs, toMs), control = settlementEvents(input.control, fromMs, toMs);
  const blockers = [
    ...candidate.blockers.map(row => ({ lane: 'candidate' as const, ...row })),
    ...control.blockers.map(row => ({ lane: 'lagged-price-control' as const, ...row })),
  ];
  if (blockers.length) return { status: 'unscorable' as const, blockers, authority: AUTHORITY };
  const a = runLane([...funding, ...candidate.events, ...marks], markMap, BigInt(initialCapitalMicros));
  const b = runLane([...funding, ...control.events, ...marks], markMap, BigInt(initialCapitalMicros));
  if (a.status !== 'ready' || b.status !== 'ready') return { status: 'unscorable' as const, blockers: [
    ...(a.status === 'blocked' ? [{ lane: 'candidate' as const, timeMs: a.timeMs, reason: a.reason }] : []),
    ...(b.status === 'blocked' ? [{ lane: 'lagged-price-control' as const, timeMs: b.timeMs, reason: b.reason }] : []),
  ], authority: AUTHORITY };
  return { status: 'ready' as const, authority: AUTHORITY, benchmarks: { flat: 'cash', fundedHold: 'lagged-price-control' } as const,
    candidate: { closed: candidate.closed, fullSizeClosed: candidate.fullSizeClosed, feesMicros: a.feesMicros, fundingMicros: a.fundingMicros },
    control: { closed: control.closed, fullSizeClosed: control.fullSizeClosed, feesMicros: b.feesMicros, fundingMicros: b.fundingMicros },
    payload: { schema: 'algory-btc-trial-statistics-v1' as const, capitalMicros: initialCapitalMicros, periodMs: DAY,
      closedRoundTrips: candidate.fullSizeClosed, bootstrap, points: a.points.map((candidateMicros, i) => ({
        timeMs: fromMs + i * DAY, candidateMicros, flatMicros: initialCapitalMicros, fundedHoldMicros: b.points[i],
      })) } };
}
