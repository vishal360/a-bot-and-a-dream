import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep, isAbsolute } from 'node:path';
import { Store } from './store';
import { Operations } from './operations';
import { ExecutionRisk } from './execution-risk';
import { Paper } from './paper';
import { LIGHTER_MAINNET } from './venue-identity';
import { assertSafePath } from './path-safety';
import { feeBpsToPpm } from './fee-rate';
import { applyPolicy, compareParity, parityDigest, PARITY_TRACE_SCHEMA, type AttemptFacts, type LifecycleEvent, type ParityReport, type ParityTrace, type ParityVenue, type PolicyDifference } from './paper-parity';
import { observedTraceFromPaperStore, parityOrderId, type PaperProvenance } from './paper-parity-paper';

/**
 * BTC perpetual (Lighter market 1) paper-versus-research parity fixture.
 *
 * Observed side: the REAL existing `Paper` engine (src/paper.ts, `Paper.order` -> `submit`) in
 * REST-depth mode, with an injected offline `request` that serves only the static fixture
 * venue below, on a fresh temporary SQLite file. The observed trace is then read back from the
 * persisted records by `observedTraceFromPaperStore`.
 * Expected side: independent declarative integer values (hand-derived; see docs/PAPER_PARITY.md).
 * Market metadata and depth are FIXTURE values in the repository's existing BTC test shape,
 * not captured venue data.
 */
export const BTC_PARITY_VENUE: ParityVenue = { venue: 'lighter', marketId: 1, symbol: 'BTC', sizeDecimals: 5, priceDecimals: 2, quoteDecimals: 6, fundingValueDecimals: 8 };
export const BTC_FIXTURE_MARKET = Object.freeze({
  symbol: 'BTC', status: 'active', market_type: 'perp', market_id: 1, supported_size_decimals: 5, supported_price_decimals: 2,
  min_base_amount: '0.00020', min_quote_amount: '10', min_initial_margin_fraction: 500, maintenance_margin_fraction: 300, closeout_margin_fraction: 200,
});
/** One static REST depth snapshot, served for every observation. Third levels sit outside the 50 bps IOC collar. */
export const BTC_FIXTURE_DEPTH = Object.freeze({
  asks: [{ price: '100000.00', remaining_base_amount: '0.03000' }, { price: '100005.55', remaining_base_amount: '0.04000' }, { price: '100600.00', remaining_base_amount: '1.00000' }],
  bids: [{ price: '99990.10', remaining_base_amount: '0.02500' }, { price: '99980.05', remaining_base_amount: '0.05000' }, { price: '99400.00', remaining_base_amount: '1.00000' }],
});
export const BTC_FIXTURE_FUNDING = Object.freeze({ value: '1.23456789', rate: '0.0012', direction: 'long' as const });
export const BTC_FIXTURE_SESSION = Object.freeze({ capital: 10000, feeBps: 2, latencyMs: 0, allocationPct: 100 });

type Step = { intentId: string; attempt: number; body: Record<string, unknown> };
/** Client intents in submission order. Retried intents get a new attempt (and order id). */
export const BTC_FIXTURE_PLAN: Step[] = [
  { intentId: 'open-long', attempt: 1, body: { side: 'buy', quantity: 0.05001, type: 'market', leverage: 5 } },
  { intentId: 'add-long-limit', attempt: 1, body: { side: 'buy', quantity: 0.02, type: 'limit', limitPrice: 99995, leverage: 5 } },
  { intentId: 'add-long', attempt: 1, body: { side: 'buy', quantity: 0.05, type: 'market', leverage: 5 } },
  { intentId: 'trim-long', attempt: 1, body: { side: 'sell', quantity: 0.000001, type: 'market' } },
  { intentId: 'trim-long', attempt: 2, body: { side: 'sell', quantity: 0.04001, type: 'market' } },
];

const leg = (priceAtoms: string, sizeAtoms: string) => ({ priceAtoms, sizeAtoms });
const attempt = (intentId: string, n: number, facts: AttemptFacts) => ({ intentId, attempt: n, clientOrderId: parityOrderId(intentId, n), ...facts });
const LIFECYCLE: LifecycleEvent[] = [
  ...(['claim', 'reserve', 'fill', 'terminal'] as const).map(kind => ({ kind, intentId: 'open-long', attempt: 1 })),
  ...(['claim', 'reserve', 'terminal'] as const).map(kind => ({ kind, intentId: 'add-long-limit', attempt: 1 })),
  ...(['claim', 'reserve', 'fill', 'terminal'] as const).map(kind => ({ kind, intentId: 'add-long', attempt: 1 })),
  ...(['claim', 'terminal'] as const).map(kind => ({ kind, intentId: 'trim-long', attempt: 1 })),
  ...(['claim', 'reserve', 'fill', 'terminal'] as const).map(kind => ({ kind, intentId: 'trim-long', attempt: 2 })),
  { kind: 'funding', ordinal: 1 },
];

/**
 * Research expectation: every new REST depth snapshot restores displayed liquidity (the
 * research replay engine clears counterfactual consumption on a fresh snapshot). Integer
 * arithmetic is in docs/PAPER_PARITY.md.
 */
export function researchExpectation(): ParityTrace {
  return {
    schema: PARITY_TRACE_SCHEMA, role: 'expected',
    source: { kind: 'declarative', description: 'Research expectation: snapshot-replenished depth, 2 bps taker fee, buy quote rounds up, sell quote and funding credits round down' },
    venue: { ...BTC_PARITY_VENUE }, openingPositionSizeAtoms: '0',
    attempts: [
      attempt('open-long', 1, { side: 'buy', orderType: 'market', requestedQuantity: '0.05001', limitPriceAtoms: null, outcome: 'filled', rejectCategory: null, effect: 'open', leverage: 5,
        filledSizeAtoms: '5001', canceledSizeAtoms: '0', quoteMicros: '5001111056', feeMicros: '1000223', executions: [leg('10000000', '3000'), leg('10000555', '2001')] }),
      attempt('add-long-limit', 1, { side: 'buy', orderType: 'limit', requestedQuantity: '0.02', limitPriceAtoms: '9999500', outcome: 'no-fill', rejectCategory: null, effect: 'open', leverage: 5,
        filledSizeAtoms: '0', canceledSizeAtoms: '2000', quoteMicros: '0', feeMicros: '0', executions: [] }),
      attempt('add-long', 1, { side: 'buy', orderType: 'market', requestedQuantity: '0.05', limitPriceAtoms: null, outcome: 'filled', rejectCategory: null, effect: 'open', leverage: 5,
        filledSizeAtoms: '5000', canceledSizeAtoms: '0', quoteMicros: '5000111000', feeMicros: '1000023', executions: [leg('10000000', '3000'), leg('10000555', '2000')] }),
      attempt('trim-long', 1, { side: 'sell', orderType: 'market', requestedQuantity: '0.000001', limitPriceAtoms: null, outcome: 'rejected', rejectCategory: 'venue-precision', effect: null, leverage: null,
        filledSizeAtoms: '0', canceledSizeAtoms: null, quoteMicros: '0', feeMicros: '0', executions: [] }),
      attempt('trim-long', 2, { side: 'sell', orderType: 'market', requestedQuantity: '0.04001', limitPriceAtoms: null, outcome: 'filled', rejectCategory: null, effect: 'reduce', leverage: 5,
        filledSizeAtoms: '4001', canceledSizeAtoms: '0', quoteMicros: '4000453050', feeMicros: '800091', executions: [leg('9999010', '2500'), leg('9998005', '1501')] }),
    ],
    lifecycle: LIFECYCLE.map(e => ({ ...e })),
    funding: [{ ordinal: 1, positionSizeAtoms: '6000', valuePerUnitAtoms: '123456789', direction: 'long', paymentMicros: '-74075' }],
    totals: { feeMicros: '2800337', fundingMicros: '-74075', positionSizeAtoms: '6000' },
    policyDifferences: [PERSISTENT_LIQUIDITY_POLICY()],
  };
}
/** Paper keeps simulated consumption fenced by market/side/price across snapshots and restarts. */
export const PERSISTENT_LIQUIDITY_POLICY = (): PolicyDifference => ({
  id: 'add-long-persistent-consumed-liquidity', policy: 'persistent-consumed-liquidity',
  rationale: 'Paper does not treat a new public depth snapshot as proof that its own simulated fill was replenished (paper_liquidity); research replenishes on snapshot.',
  evidence: { intentId: 'add-long', attempt: 1, consumedLiquidityBefore: [leg('10000000', '3000'), leg('10000555', '2001')] },
  overrides: {
    attempts: [{ intentId: 'add-long', attempt: 1, facts: { outcome: 'partial', filledSizeAtoms: '1999', canceledSizeAtoms: '3001', quoteMicros: '1999110945', feeMicros: '399823', executions: [leg('10000555', '1999')] } }],
    funding: [{ ordinal: 1, facts: { positionSizeAtoms: '2999', paymentMicros: '-37025' } }],
    totals: { feeMicros: '2200137', fundingMicros: '-37025', positionSizeAtoms: '2999' },
  },
});
/** Same declarative values with the persistent-consumption policy adopted as the expectation. */
export function persistentLiquidityExpectation(): ParityTrace {
  const { policyDifferences: _none, ...adopted } = applyPolicy(researchExpectation(), PERSISTENT_LIQUIDITY_POLICY());
  return { ...adopted, source: { kind: 'declarative', description: 'Research expectation adopting persistent consumed liquidity; otherwise identical values' } };
}
export const BTC_EXPECTATIONS = { research: researchExpectation, 'persistent-liquidity': persistentLiquidityExpectation } as const;
export type BtcProfile = keyof typeof BTC_EXPECTATIONS;

/** Refuse anything except a brand-new file inside a directory this process just created under the OS temp root. */
export function assertFixtureDbPath(path: string, createdDir: string) {
  const root = realpathSync(tmpdir()), dir = realpathSync(createdDir), full = resolve(path);
  const rel = relative(root, dir);
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.includes(sep) || !basename(dir).startsWith('algory-paper-parity-')) throw new Error('Fixture directory must be a fresh mkdtemp child of the OS temp root');
  if (dirname(full) !== dir || basename(full) !== 'fixture.sqlite') throw new Error('Fixture database must be fixture.sqlite inside the fresh temp directory');
  if (full === resolve('data/terminal.sqlite') || full.startsWith(resolve('data') + sep)) throw new Error('Operator database paths are never adopted');
  for (const suffix of ['', '-wal', '-shm', '-journal']) if (existsSync(full + suffix)) throw new Error('Fixture database already exists; refusing to adopt an existing database');
  assertSafePath(full, dir);
  return full;
}
function assertFreshStore(store: Store) {
  const tables = (store.db.query("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[]).map(r => r.name).filter(n => n !== 'sqlite_sequence');
  const audit = (store.db.query('SELECT COUNT(*) AS n FROM audit').get() as { n: number }).n;
  if (tables.join(',') !== 'audit,runs,state,strategies' || audit !== 0) throw new Error(`Fixture database is not fresh (${tables.join(',')}; ${audit} audit rows)`);
}

export type FixtureRun = {
  schema: 'algory.paper-parity.fixture-run.v1'; profile: BtcProfile;
  engine: { observed: string; expected: string };
  report: ParityReport; observed: ParityTrace; expectedDigest: string; observedDigest: string; provenance: PaperProvenance;
  run: { submissions: { intentId: string; attempt: number; clientOrderId: string; status: string; error: string | null }[];
    duplicateRetry: { clientOrderId: string; status: string; newAuditRows: number };
    offline: { requestsServed: string[]; transport: 'injected-static-fixture'; networkUsed: false };
    fixtureDb: { freshChecked: true; removed: boolean }; hourGuardWaitMs: number; paperFeeBps: number;
    restartChecks?: { restarts: { after: 'open-position' | 'funding'; generationChanged: boolean; sessionPaused: boolean; tracePreserved: boolean }[];
      fundingRetryAddedRows: number; fundingRetryAddedAuditRows: number } };
};

/** Runs the real Paper engine fully offline on a temporary SQLite file, then compares. */
export async function runBtcPaperParityFixture(options: { profile?: BtcProfile; paperFeeBps?: number; expected?: ParityTrace;
  restart?: boolean; inspect?: (store: Store) => void | Promise<void> } = {}): Promise<FixtureRun> {
  const profile = options.profile ?? 'research', feeBps = options.paperFeeBps ?? BTC_FIXTURE_SESSION.feeBps;
  if (!Object.hasOwn(BTC_EXPECTATIONS, profile)) throw new Error(`Unknown profile ${profile}`);
  feeBpsToPpm(feeBps);
  const expected = options.expected ?? BTC_EXPECTATIONS[profile]();
  const served: string[] = [];
  const request = Object.assign(async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    if (!url.startsWith(LIGHTER_MAINNET.restBase + '/')) throw new Error('Offline fixture: unexpected host');
    const path = url.slice(LIGHTER_MAINNET.restBase.length), parsed = new URL(url);
    served.push(parsed.pathname);
    if (path === '/api/v1/orderBookDetails') return Response.json({ code: 200, order_book_details: [{ ...BTC_FIXTURE_MARKET }] });
    if (path === `/api/v1/orderBookOrders?market_id=${BTC_FIXTURE_MARKET.market_id}&limit=100`) return Response.json({ code: 200, asks: BTC_FIXTURE_DEPTH.asks.map(l => ({ ...l })), bids: BTC_FIXTURE_DEPTH.bids.map(l => ({ ...l })) });
    if (parsed.pathname === '/api/v1/fundings' && parsed.searchParams.get('market_id') === String(BTC_FIXTURE_MARKET.market_id) && parsed.searchParams.get('resolution') === '1h') {
      const start = Number(parsed.searchParams.get('start_timestamp')), end = Number(parsed.searchParams.get('end_timestamp'));
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start || end - start > 750 * 3600) throw new Error('Offline fixture: invalid funding window');
      const fundings = [];
      for (let t = Math.ceil(start / 3600) * 3600; t <= end; t += 3600) fundings.push({ timestamp: t, ...BTC_FIXTURE_FUNDING });
      return Response.json({ code: 200, resolution: '1h', fundings });
    }
    throw new Error(`Offline fixture: unserved path ${parsed.pathname}`);
  }, { preconnect: () => { throw new Error('Offline fixture: preconnect is unavailable'); } });

  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'algory-paper-parity-'));
  let store: Store | null = null, removed = false, result: FixtureRun;
  try {
    const path = assertFixtureDbPath(join(dir, 'fixture.sqlite'), dir);
    writeFileSync(path, '', { flag: 'wx' });
    store = new Store(path);
    assertFreshStore(store);
    // Keep the whole run inside one UTC hour so the single funding boundary is deterministic.
    const HOUR = 3600000, toHour = HOUR - (Date.now() % HOUR), hourGuardWaitMs = toHour < 45000 ? toHour + 1000 : 0;
    if (hourGuardWaitMs) await Bun.sleep(hourGuardWaitMs);
    new Operations(store, {} as any); new ExecutionRisk(store);
    let paper = new Paper(store, request);
    store.set('allocationPct', BTC_FIXTURE_SESSION.allocationPct);
    store.set('paperSession', { ...store.get('paperSession'), capital: BTC_FIXTURE_SESSION.capital, feeBps, latencyMs: BTC_FIXTURE_SESSION.latencyMs });
    paper.configure({ enabled: true });
    const restartChecks: NonNullable<FixtureRun['run']['restartChecks']> = { restarts: [], fundingRetryAddedRows: 0, fundingRetryAddedAuditRows: 0 };
    const reopen = (before: Store, after: 'open-position' | 'funding') => {
      const generation = before.get('paperOrderGeneration');
      const trace = parityDigest(observedTraceFromPaperStore(before, BTC_PARITY_VENUE).trace);
      before.db.close();
      store = null;
      const reopened = new Store(path);
      store = reopened;
      paper = new Paper(reopened, request);
      const check = { after, generationChanged: !!generation && reopened.get('paperOrderGeneration') !== generation,
        sessionPaused: reopened.get('paperSession')?.enabled === false,
        tracePreserved: trace === parityDigest(observedTraceFromPaperStore(reopened, BTC_PARITY_VENUE).trace) };
      if (!check.generationChanged || !check.sessionPaused || !check.tracePreserved || reopened.get('paperOrderRecovery')?.status !== 'reconciled') {
        throw new Error(`Paper recovery did not preserve the fixture after ${after}`);
      }
      restartChecks.restarts.push(check);
      return reopened;
    };
    const submissions: FixtureRun['run']['submissions'] = [];
    for (const [i, step] of BTC_FIXTURE_PLAN.entries()) {
      if (i) await Bun.sleep(1050); // Paper's single-flight matcher enforces >= 1s between orders.
      if (options.restart && step.intentId === 'add-long') {
        store = reopen(store, 'open-position');
        paper.configure({ enabled: true });
      }
      const id = parityOrderId(step.intentId, step.attempt), result = await paper.order({ id, ...step.body });
      submissions.push({ intentId: step.intentId, attempt: step.attempt, clientOrderId: id, status: result.status, error: result.error ?? null });
    }
    // Idempotent duplicate of the last attempt: must read back, never re-execute.
    const last = BTC_FIXTURE_PLAN.at(-1)!, lastId = parityOrderId(last.intentId, last.attempt);
    const auditBefore = (store.db.query('SELECT COUNT(*) AS n FROM audit').get() as { n: number }).n;
    const duplicate = await paper.order({ id: lastId, ...last.body });
    const newAuditRows = (store.db.query('SELECT COUNT(*) AS n FROM audit').get() as { n: number }).n - auditBefore;
    const fillTimes = (store.db.query("SELECT time FROM fills WHERE account='paper-mainnet'").all() as { time: string }[]).map(r => Date.parse(r.time));
    if (!fillTimes.length) throw new Error('Fixture produced no fills');
    if (new Set(fillTimes.map(t => Math.floor(t / HOUR))).size !== 1) throw new Error('Fixture run straddled an hour boundary; rerun');
    // Real PaperFunding.refresh via the public settleFunding(now) parameter: settle the first
    // final hour after the fills. The system clock is not modified.
    const settlementNow = Math.floor(fillTimes[0] / HOUR) * HOUR + 2 * HOUR + 1000;
    await paper.settleFunding(settlementNow);
    if (options.restart) {
      store = reopen(store, 'funding');
      const countFunding = () => (store!.db.query('SELECT COUNT(*) AS n FROM paper_funding').get() as { n: number }).n;
      const countAudit = () => (store!.db.query("SELECT COUNT(*) AS n FROM audit WHERE action='PAPER_FUNDING_SETTLED'").get() as { n: number }).n;
      const fundingRows = countFunding(), fundingAuditRows = countAudit();
      await paper.settleFunding(settlementNow);
      restartChecks.fundingRetryAddedRows = countFunding() - fundingRows;
      restartChecks.fundingRetryAddedAuditRows = countAudit() - fundingAuditRows;
      if (restartChecks.fundingRetryAddedRows || restartChecks.fundingRetryAddedAuditRows) throw new Error('Funding retry repeated a settled event');
    }
    const { trace: observed, provenance } = observedTraceFromPaperStore(store, { ...BTC_PARITY_VENUE });
    await options.inspect?.(store);
    const report = compareParity(expected, observed);
    result = {
      schema: 'algory.paper-parity.fixture-run.v1', profile,
      engine: { observed: 'Real Paper engine: src/paper.ts Paper.order -> submit (REST depth mode, injected offline request, temporary SQLite), read back by src/paper-parity-paper.ts', expected: `Declarative ${profile} expectation in src/paper-parity-fixture.ts` },
      report, observed, expectedDigest: parityDigest(expected), observedDigest: parityDigest(observed), provenance,
      run: { submissions, duplicateRetry: { clientOrderId: lastId, status: duplicate.status, newAuditRows },
        offline: { requestsServed: served, transport: 'injected-static-fixture', networkUsed: false },
        fixtureDb: { freshChecked: true, removed: false }, hourGuardWaitMs, paperFeeBps: feeBps, ...(options.restart ? { restartChecks } : {}) },
    };
  } finally {
    try { store?.db.close(); } finally { rmSync(dir, { recursive: true, force: true }); removed = !existsSync(dir); }
    if (!removed) throw new Error('Temporary fixture database could not be removed');
  }
  result.run.fixtureDb.removed = removed;
  return result;
}
