import { test, expect, setSystemTime, afterEach } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ResearchTrials, TRIALS_APPLICATION_ID, TRIALS_DB_ENV, TRIALS_SCHEMA, TRIALS_SCHEMA_V2, engineIdentity, sha256Hex, trialsDdl, trialsLayoutDigest } from '../src/research-trials';
import { HOLDOUT_VENUE, parseUtcWindow, validateHoldoutProtocol, type HoldoutProtocol, type HoldoutProvenance } from '../src/research-holdouts';
import { StrategyRegistry, artifactHash } from '../src/strategies/registry';
import { builtinStrategies } from '../src/strategies/builtin';
import { validateParams } from '../src/strategies/types';
import { materialChecks } from '../scripts/research-holdouts';
import { hashAcceptanceSources } from '../scripts/lighter-acceptance-evidence';
import { BTC_HOURLY_BREAKOUT } from '../src/btc-hourly-breakout';
import { critiqueBtcPlan } from '../scripts/critique-btc-plan';

// Isolation: temporary registries only. Time is moved with setSystemTime so a registration can
// precede its window; it is always reset afterwards. No real data, prices or scoring.
afterEach(() => setSystemTime());
const root = resolve('.'), module = resolve('src/research-trials.ts');
const temp = () => mkdtempSync(join(tmpdir(), 'algory-holdouts-'));
const strategies = new StrategyRegistry(); for (const s of builtinStrategies) strategies.register(s);
const breakout = strategies.get('breakout-v1');
const engine = engineIdentity(root, ['src/backtest-replay.ts']);
const T0 = Date.parse('2026-06-01T00:00:00Z'), HOUR = 3600000;
const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');
const hex = (c: string) => c.repeat(64);
function protocol(overrides: Record<string, unknown> = {}): HoldoutProtocol {
  return {
    version: 'algory-holdout-protocol-v1', title: 'Fixture BTC breakout holdout', hypothesis: 'Fixture only: frozen breakout beats both benchmarks net of costs.',
    frozenAt: iso(T0), venue: { ...HOLDOUT_VENUE }, window: `${iso(T0 + HOUR)}/${iso(T0 + 3 * HOUR)}`, data: { minimumCoverageFraction: 0.9 },
    candidates: [{ strategyId: 'breakout-v1', params: validateParams(breakout, {}), artifactHash: artifactHash(breakout) }],
    config: { capital: 10000, notionalPerOrderUsd: 1000, leverage: 1 }, engine: { hash: engine.hash, entries: ['src/backtest-replay.ts'] },
    benchmarks: { flat: { kind: 'flat-cash' }, fundingInclusive: { kind: 'perp-hold-long', notionalUsd: 1000 } },
    costs: { feeTier: 'fixture-tier', makerFeeBps: 1, takerFeeBps: 3, executionDelayMs: 300, maxDepthLevels: 5, worstPriceBps: 10, fillModel: 'recorded-book-walk' },
    funding: { model: 'lighter-hourly-public-history', coverage: 'complete-window', onMissing: 'reject' },
    uncertainty: { method: 'stationary-block-bootstrap', alpha: 0.05, replications: 2000, meanBlockSeconds: 600, minimumTrades: 30 },
    rejection: { minimumExcessVsFlatUsd: 0, minimumExcessVsFundingBenchmarkUsd: 0, maximumDrawdownUsd: 500, onInsufficientData: 'reject', onIncompleteCoverage: 'reject', onEvaluationFailure: 'reject' },
    gates: { 'sustained-feed': { status: 'satisfied', evidence: [{ ref: 'acceptance:11111111-1111-1111-1111-111111111111', sha256: hex('a') }] },
      'funding-semantics': { status: 'satisfied', evidence: [{ ref: 'research/funding-semantics.json', sha256: hex('b') }] },
      'fee-tier': { status: 'satisfied', evidence: [{ ref: 'docs/LIGHTER.md', sha256: hex('c') }] },
      'evaluation-runner': { status: 'satisfied', evidence: [{ ref: 'src/backtest-replay.ts', sha256: hex('d') }] } },
    ...overrides,
  } as HoldoutProtocol;
}
const capture = (start: number, end: number, overrides: Record<string, unknown> = {}) => ({ captureId: crypto.randomUUID(), sha256: hex('e'), startedMs: start, endedMs: end, frames: 100,
  marketId: 1, symbol: 'BTC', source: HOLDOUT_VENUE.streamSource, ...overrides });
const provenance = (overrides: Partial<HoldoutProvenance> = {}): HoldoutProvenance => ({
  captures: [capture(T0 + HOUR, T0 + 2 * HOUR), capture(T0 + 2 * HOUR, T0 + 3 * HOUR)],
  funding: { sourceDigest: hex('f'), marketId: 1, symbol: 'BTC', from: (T0 + HOUR) / 1000, to: (T0 + 2 * HOUR) / 1000, rows: 2, observedAt: (T0 + 3 * HOUR) / 1000 }, ...overrides });
const admission = (p = protocol(), overrides: Record<string, unknown> = {}) => ({ entry: 'tests/fixture-runner', candidates: p.candidates, config: p.config, engine, provenance: provenance(), ...overrides });
/** Register `p` at a time inside its pre-window, then return to real time (window long over). */
function register(trials: ResearchTrials, p = protocol()) {
  setSystemTime(new Date(T0 + 30 * 60000));
  try { return trials.registerHoldout(p); } finally { setSystemTime(); }
}
const count = (t: ResearchTrials, table: string) => (t.db.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const v1Registry = (path: string) => { const db = new Database(path, { create: true }); db.exec(trialsDdl('v1')); db.query('INSERT INTO trials_meta VALUES (?,?)').run('schema', TRIALS_SCHEMA); db.close(); return path; };
const trialAdmission = () => ({ lane: 'history-walkforward' as const, entry: 'fixture', membership: { mode: 'enumerated' as const }, config: {}, inputDigest: hex('d'),
  candidates: [{ strategyId: 'breakout-v1', params: {}, artifactHash: hex('a') }], inputs: [], engine: { version: 't', runtime: 'b', platform: 'p', arch: 'a', sources: [] } });

test('plan-only critic bounds trade capacity without treating warmup, the closing boundary or pending gates as evidence', () => {
  const bytes = (p: unknown) => Buffer.from(JSON.stringify(p));
  const plan = (hours: number, minimumTrades = 1) => protocol({
    window: `${iso(T0 + HOUR)}/${iso(T0 + (hours + 1) * HOUR)}`,
    btcEvaluatorPlanSha256: hex('e'),
    candidates: [{ strategyId: BTC_HOURLY_BREAKOUT.id, params: {}, artifactHash: hex('a') }],
    uncertainty: { ...protocol().uncertainty, meanBlockSeconds: 3600, minimumTrades },
  });
  const check = (hours: number, minimumTrades?: number) => critiqueBtcPlan(bytes(plan(hours, minimumTrades)));
  expect(check(25)).toMatchObject({ status: 'changes-required', capacity: { warmupHours: 24, executableDecisionHours: 0, theoreticalMaximumClosedRoundTrips: 0 } });
  expect(check(25).findings.map(f => f.code)).toEqual(['no-executable-decision', 'trade-floor-unreachable']);
  expect(check(26)).toMatchObject({ capacity: { executableDecisionHours: 1, theoreticalMaximumClosedRoundTrips: 0 } });
  expect(check(27)).toMatchObject({ status: 'screened', capacity: { executableDecisionHours: 2, theoreticalMaximumClosedRoundTrips: 1 },
    scope: { marketDataRead: false, resultsRead: false, scoring: false, holdoutAdmission: false } });
  expect(check(84, 30)).toMatchObject({ status: 'changes-required', capacity: { theoreticalMaximumClosedRoundTrips: 29,
    theoreticalMinimumWindowHoursForRequestedFloor: 85 } });
  expect(check(85, 30)).toMatchObject({ status: 'screened', capacity: { theoreticalMaximumClosedRoundTrips: 30 } });
  const open = plan(85);
  open.gates['funding-semantics'] = { status: 'open', reason: 'Account settlement is still missing.' };
  expect(critiqueBtcPlan(bytes(open)).findings.map(f => f.code)).toContain('open-funding-semantics');
  expect(critiqueBtcPlan(bytes({ ...open, returns: [] })).status).toBe('invalid-protocol');
  expect(() => critiqueBtcPlan(Buffer.from('{"x":1,"x":2}'))).toThrow();
});

test('one-use registry retains more than 1000 physical roll references', () => {
  const dir = temp(), trials = new ResearchTrials(join(dir, 'trials.sqlite'));
  try {
    const reg = register(trials), rootCapture = crypto.randomUUID(), step = 6000;
    const captures = Array.from({ length: 1200 }, (_, i) => {
      const start = T0 + HOUR + i * step;
      return capture(start, start + step, { captureId: i ? `${rootCapture}-r${i}` : rootCapture });
    });
    const facts = { captures };
    expect(() => trials.admitHoldoutTrial(reg.id, admission(protocol(), { provenance: provenance({
      captures: [{ ...captures[0], captureId: `${rootCapture}-r01` }, ...captures.slice(1)],
    }) }))).toThrow('malformed');
    expect(trials.holdout(reg.id).use).toBeNull();
    const result = trials.admitHoldoutTrial(reg.id, admission(protocol(), { provenance: provenance(facts) }));
    expect(result.use.provenance).toMatchObject({ captures: 1200, coverageFraction: 1 });
    expect(trials.get(result.trial.id).inputs).toContainEqual(expect.objectContaining({ role: 'capture', ref: `capture:${rootCapture}-r1199` }));
    expect(trials.verify(result.trial.id)).toBe(true);
  } finally { trials.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('plan-only CLI reads the supplied JSON without creating state or accepting extra evidence inputs', () => {
  const dir = temp(), file = join(dir, 'plan.json');
  try {
    const p = Buffer.from(JSON.stringify(protocol()));
    writeFileSync(file, p);
    const run = (...args: string[]) => Bun.spawnSync([process.execPath, resolve('scripts/critique-btc-plan.ts'), file, ...args], {
      cwd: dir, stdout: 'pipe', stderr: 'pipe', timeout: 10_000,
    });
    const report = run();
    expect(report.exitCode).toBe(1);
    expect(JSON.parse(report.stdout.toString())).toMatchObject({ inputSha256: sha256Hex(p), status: 'changes-required' });
    expect(run('--results', 'example.json').exitCode).toBe(2);
    expect(readdirSync(dir)).toEqual(['plan.json']);
    expect(readFileSync(file)).toEqual(p);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('protocol validation requires every field, BTC market 1, a closed later UTC window, positive size and both benchmarks', () => {
  const ok = validateHoldoutProtocol(protocol());
  expect(ok).toMatchObject({ errors: [], draft: false });
  expect(ok.protocolSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(validateHoldoutProtocol(JSON.parse(JSON.stringify(protocol()))).protocolSha256).toBe(ok.protocolSha256);
  expect(parseUtcWindow('2027-01-04T00:00:00Z/2027-01-11T00:00:00Z')).toEqual({ startMs: Date.parse('2027-01-04T00:00:00Z'), endMs: Date.parse('2027-01-11T00:00:00Z') });
  const p = protocol();
  for (const key of Object.keys(p)) { const copy: any = protocol(); delete copy[key]; expect({ key, errors: validateHoldoutProtocol(copy).errors.length > 0 }).toEqual({ key, errors: true }); }
  const cases: [string, Record<string, unknown>][] = [
    ['null field', { title: null }], ['unknown field', { extra: 1 }], ['wrong version', { version: 'v0' }],
    ['ETH', { venue: { ...HOLDOUT_VENUE, symbol: 'ETH' } }], ['market 0', { venue: { ...HOLDOUT_VENUE, marketId: 0 } }], ['other stream', { venue: { ...HOLDOUT_VENUE, streamSource: 'wss://example.invalid' } }],
    ['open-ended window', { window: `${iso(T0 + HOUR)}/` }], ['no range', { window: iso(T0 + HOUR) }], ['offset time', { window: '2026-06-01T01:00:00+00:00/2026-06-01T03:00:00Z' }],
    ['millis', { window: '2026-06-01T01:00:00.000Z/2026-06-01T03:00:00Z' }], ['reversed', { window: `${iso(T0 + 3 * HOUR)}/${iso(T0 + HOUR)}` }],
    ['not whole hours', { window: `${iso(T0 + HOUR + 60000)}/${iso(T0 + 3 * HOUR)}` }], ['too long', { window: `${iso(T0 + HOUR)}/${iso(T0 + 33 * 24 * HOUR)}` }],
    ['window not after freeze', { frozenAt: iso(T0 + HOUR) }], ['frozenAt millis', { frozenAt: '2026-06-01T00:00:00.000Z' }],
    ['zero notional', { config: { capital: 10000, notionalPerOrderUsd: 0, leverage: 1 } }], ['negative capital', { config: { capital: -1, notionalPerOrderUsd: 10, leverage: 1 } }],
    ['fractional leverage', { config: { capital: 10000, notionalPerOrderUsd: 1000, leverage: 1.5 } }],
    ['no funding benchmark', { benchmarks: { flat: { kind: 'flat-cash' } } }], ['zero benchmark size', { benchmarks: { flat: { kind: 'flat-cash' }, fundingInclusive: { kind: 'perp-hold-long', notionalUsd: 0 } } }],
    ['missing fee', { costs: { ...protocol().costs, takerFeeBps: undefined } }], ['soft rejection', { rejection: { ...protocol().rejection, onInsufficientData: 'warn' } }],
    ['incomplete funding allowed', { funding: { ...protocol().funding, onMissing: 'interpolate' } }], ['alpha 1', { uncertainty: { ...protocol().uncertainty, alpha: 1 } }],
    ['no candidates', { candidates: [] }], ['bad artifact', { candidates: [{ ...protocol().candidates[0], artifactHash: 'x' }] }],
    ['engine traversal', { engine: { hash: engine.hash, entries: ['src/../package.json'] } }], ['missing gate', { gates: { ...protocol().gates, 'fee-tier': undefined } }],
    ['evidence without hash', { gates: { ...protocol().gates, 'fee-tier': { status: 'satisfied', evidence: [{ ref: 'docs/LIGHTER.md' }] } } }],
    ['gate claimed approved', { gates: { ...protocol().gates, 'fee-tier': { status: 'approved', evidence: [] } } }],
  ];
  for (const [name, change] of cases) expect({ name, invalid: validateHoldoutProtocol({ ...protocol(), ...change }).errors.length > 0 }).toEqual({ name, invalid: true });
});

test('a protocol with any open gate is a draft that reports remaining gate work and can never be registered', () => {
  const draft = protocol({ gates: { ...protocol().gates, 'sustained-feed': { status: 'open', reason: 'No verified 24-hour observation yet' },
    'evaluation-runner': { status: 'open', reason: 'Runner not written' } } });
  const v = validateHoldoutProtocol(draft);
  expect(v).toMatchObject({ errors: [], draft: true });
  expect(v.openGates.map(g => g.gate)).toEqual(['sustained-feed', 'evaluation-runner']);
  expect(v.openGates[0].work).toContain('acceptance:<run-uuid>');
  const dir = temp(), trials = new ResearchTrials(join(dir, 'trials.sqlite'));
  try {
    setSystemTime(new Date(T0 + 60000));
    expect(() => trials.registerHoldout(draft)).toThrow('Draft holdout protocol refused; open gates: sustained-feed, evaluation-runner');
    expect(count(trials, 'holdout_registrations')).toBe(0);
  } finally { setSystemTime(); trials.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('registration is immutable, unique, bound to its freeze time and refused once the window is not strictly later', () => {
  const dir = temp(), trials = new ResearchTrials(join(dir, 'trials.sqlite'));
  try {
    expect(trials.schema).toBe('v2');
    const reg = register(trials);
    expect(reg).toMatchObject({ window: protocol().window, engineSha256: engine.hash, protocolSha256: validateHoldoutProtocol(protocol()).protocolSha256 });
    expect(reg.registeredAt).toBe(new Date(T0 + 30 * 60000).toISOString());
    expect(() => register(trials)).toThrow('already registered');
    for (const at of [T0 + HOUR, T0 + 2 * HOUR]) { setSystemTime(new Date(at)); expect(() => trials.registerHoldout(protocol({ title: `late ${at}` }))).toThrow('strictly after registration'); }
    setSystemTime(new Date(T0 - 60000)); expect(() => trials.registerHoldout(protocol({ title: 'future freeze' }))).toThrow('frozenAt is in the future');
    setSystemTime(new Date(T0 + 30 * 60000));
    expect(() => trials.registerHoldout(protocol({ title: 'stale', frozenAt: iso(T0 - 8 * 24 * HOUR) }))).toThrow('more than 7 days');
    setSystemTime();
    expect(count(trials, 'holdout_registrations')).toBe(1);
    expect(() => trials.db.query("UPDATE holdout_registrations SET window_end='2099-01-01T00:00:00.000Z'").run()).toThrow('immutable');
    expect(() => trials.db.query('DELETE FROM holdout_registrations').run()).toThrow('immutable');
    expect(trials.holdout(reg.id)).toMatchObject({ state: 'available-once', use: null, trial: null });
  } finally { setSystemTime(); trials.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('admission consumes the holdout and admits exactly its trial together; early, mismatched or ill-fitting provenance writes nothing', () => {
  const dir = temp(), trials = new ResearchTrials(join(dir, 'trials.sqlite'));
  try {
    const reg = register(trials);
    const nothing = () => { expect(count(trials, 'trial_groups')).toBe(0); expect(count(trials, 'holdout_uses')).toBe(0); };
    setSystemTime(new Date(T0 + 2 * HOUR)); expect(() => trials.admitHoldoutTrial(reg.id, admission())).toThrow('window has not ended'); setSystemTime(); nothing();
    const refused: [string, Record<string, unknown>, string][] = [
      ['other params', { candidates: [{ ...protocol().candidates[0], params: { ...protocol().candidates[0].params, stopPct: 0.02 } }] }, 'candidate digest'],
      ['extra candidate', { candidates: [...protocol().candidates, { strategyId: 'mean-reversion-v1', params: {}, artifactHash: hex('9') }] }, 'candidate digest'],
      ['other config', { config: { ...protocol().config, leverage: 2 } }, 'config digest'],
      ['other engine', { engine: engineIdentity(root, ['src/backtest-klines.ts']) }, 'engine digest'],
      ['capture before window', { provenance: provenance({ captures: [capture(T0 + HOUR - 1000, T0 + 3 * HOUR)] }) }, 'outside the frozen window'],
      ['capture after window', { provenance: provenance({ captures: [capture(T0 + HOUR, T0 + 3 * HOUR + 1)] }) }, 'outside the frozen window'],
      ['ETH capture', { provenance: provenance({ captures: [capture(T0 + HOUR, T0 + 3 * HOUR, { symbol: 'ETH', marketId: 0 })] }) }, 'not Lighter mainnet BTC market 1'],
      ['open-ended capture', { provenance: provenance({ captures: [capture(T0 + HOUR, null as any)] }) }, 'open-ended capture'],
      ['overlap', { provenance: provenance({ captures: [capture(T0 + HOUR, T0 + 2.5 * HOUR), capture(T0 + 2 * HOUR, T0 + 3 * HOUR)] }) }, 'overlap'],
      ['thin coverage', { provenance: provenance({ captures: [capture(T0 + HOUR, T0 + 2 * HOUR)] }) }, 'coverage'],
      ['funding short', { provenance: provenance({ funding: { ...provenance().funding, to: (T0 + 2 * HOUR) / 1000 - 1 } }) }, 'funding history'],
      ['funding wrong row count', { provenance: provenance({ funding: { ...provenance().funding, rows: 3 } }) }, 'row count'],
      ['funding other market', { provenance: provenance({ funding: { ...provenance().funding, marketId: 0 } }) }, 'funding history'],
      ['funding not final', { provenance: provenance({ funding: { ...provenance().funding, observedAt: (T0 + 3 * HOUR) / 1000 - 1 } }) }, 'not final'],
      ['funding future observation', { provenance: provenance({ funding: { ...provenance().funding, observedAt: Math.floor(Date.now() / 1000) + 3600 } }) }, 'in the future'],
      ['funding finality missing', { provenance: provenance({ funding: { ...provenance().funding, observedAt: undefined as any } }) }, 'not final'],
    ];
    for (const [name, change, message] of refused) {
      let error = '';
      try { trials.admitHoldoutTrial(reg.id, admission(protocol(), change)); } catch (e) { error = (e as Error).message; }
      expect({ name, refused: error.includes(message) }).toEqual({ name, refused: true });
    }
    nothing();
    expect(() => trials.admit({ ...trialAdmission(), lane: 'prospective-holdout' })).toThrow('only by admitHoldoutTrial');
    setSystemTime(new Date(T0 + 3 * HOUR));
    const { trial, use } = trials.admitHoldoutTrial(reg.id, admission());
    setSystemTime();
    expect(trial).toMatchObject({ lane: 'prospective-holdout', kind: 'execution', status: 'started', identity: { refs: { holdoutRegistration: reg.id } } });
    expect(trials.get(trial.id).inputs.map(i => i.role)).toEqual(['capture', 'capture', 'funding-history']);
    expect(use).toMatchObject({ registrationId: reg.id, trialGroupId: trial.id, provenance: { coverageFraction: 1, captures: 2, fundingSourceDigest: hex('f') } });
    expect(count(trials, 'trial_groups')).toBe(1); expect(count(trials, 'holdout_uses')).toBe(1);
    expect(() => trials.admitHoldoutTrial(reg.id, admission())).toThrow(`already used by trial ${trial.id}`);
    expect(count(trials, 'trial_groups')).toBe(1);
    // The use references the trial; its terminal lives only on the trial row.
    expect(Object.keys(JSON.parse((trials.db.query('SELECT provenance FROM holdout_uses').get() as any).provenance))).not.toContain('status');
    trials.finish(trial.id, { status: 'failed', error: 'fixture evaluation failure', errorKind: 'fixture' });
    expect(trials.holdout(reg.id)).toMatchObject({ state: 'consumed', trial: { id: trial.id, status: 'failed' } });
    expect(() => trials.admitHoldoutTrial(reg.id, admission())).toThrow('already used');
    expect(() => trials.db.query('DELETE FROM holdout_uses').run()).toThrow('immutable');
    expect(() => trials.db.query("UPDATE holdout_uses SET trial_group_id='x'").run()).toThrow('immutable');
    expect(trials.summary().holdouts).toEqual({ schema: 'v2', registrations: 1, consumed: 1, unconsumed: 0 });
  } finally { setSystemTime(); trials.close(); rmSync(dir, { recursive: true, force: true }); }
});

/** Open, use and always close a registry handle (Windows cannot delete files with open handles). */
function withTrials<T>(path: string, options: { readonly?: boolean }, fn: (t: ResearchTrials) => T): T {
  const t = new ResearchTrials(path, options);
  try { return fn(t); } finally { t.close(); }
}
const provenanceFor = (startMs: number, endMs: number): HoldoutProvenance => ({
  captures: [capture(startMs, (startMs + endMs) / 2), capture((startMs + endMs) / 2, endMs)],
  funding: { sourceDigest: hex('f'), marketId: 1, symbol: 'BTC', from: startMs / 1000, to: (endMs - HOUR) / 1000, rows: (endMs - startMs) / HOUR, observedAt: endMs / 1000 } });
const childAdmit = (dir: string, name: string, registrationId: string, provenanceValue: HoldoutProvenance = provenance(), tail = '') => {
  const file = join(dir, name);
  writeFileSync(file, `import { ResearchTrials } from ${JSON.stringify(module)};
    const t = new ResearchTrials(process.env.ALGORY_RESEARCH_TRIALS_DB!);
    try { const r = t.admitHoldoutTrial(${JSON.stringify(registrationId)}, ${JSON.stringify({ ...admission(), provenance: provenanceValue })}); console.log('ADMITTED ' + r.trial.id); ${tail} }
    catch (e) { console.log('REFUSED ' + (e as Error).message); }`);
  return Bun.spawn([process.execPath, file], { env: { ...process.env, [TRIALS_DB_ENV]: join(dir, 'trials.sqlite') }, stdout: 'pipe', stderr: 'pipe' });
};
const lines = async (procs: ReturnType<typeof Bun.spawn>[]) => Promise.all(procs.map(async p => { await p.exited; return (await new Response(p.stdout as ReadableStream).text()).trim(); }));

test('concurrent admissions of one holdout: exactly one consumes it; a crashed admitted trial stays consumed and reconciles to interrupted', async () => {
  const dir = temp(), path = join(dir, 'trials.sqlite');
  const trials = new ResearchTrials(path);
  try {
    // The second holdout's window is adjacent ([03:00, 05:00) after [01:00, 03:00)), which is allowed.
    const reg = register(trials), other = register(trials, protocol({ title: 'second fixture holdout', window: `${iso(T0 + 3 * HOUR)}/${iso(T0 + 5 * HOUR)}` }));
    const outputs = await lines(Array.from({ length: 6 }, (_, i) => childAdmit(dir, `race-${i}.ts`, reg.id)));
    expect(outputs.filter(o => o.startsWith('ADMITTED'))).toHaveLength(1);
    expect(outputs.filter(o => o.startsWith('REFUSED') && o.includes('already used'))).toHaveLength(5);
    expect(count(trials, 'holdout_uses')).toBe(1); expect(count(trials, 'trial_groups')).toBe(1);
    await childAdmit(dir, 'crash.ts', other.id, provenanceFor(T0 + 3 * HOUR, T0 + 5 * HOUR), "process.kill(process.pid, 'SIGKILL');").exited;
    const h = trials.holdout(other.id);
    expect(h).toMatchObject({ state: 'consumed', trial: { status: 'started' } });
    // Both admitted children exited without a terminal (the race winner too): both become interrupted, both stay consumed.
    const winner = trials.holdout(reg.id).trial!.id;
    expect(trials.reconcileDeadOwners().interrupted.sort()).toEqual([h.trial!.id, winner].sort());
    expect(trials.holdout(reg.id)).toMatchObject({ state: 'consumed', trial: { status: 'interrupted' } });
    expect(trials.holdout(other.id)).toMatchObject({ state: 'consumed', trial: { status: 'interrupted' } });
    expect(() => trials.admitHoldoutTrial(other.id, { ...admission(), provenance: provenanceFor(T0 + 3 * HOUR, T0 + 5 * HOUR) })).toThrow('already used');
  } finally { trials.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('overlapping BTC holdout windows are refused under the write lock, including consumed ones; adjacent windows are allowed', async () => {
  const dir = temp(), path = join(dir, 'trials.sqlite');
  const trials = new ResearchTrials(path);
  try {
    const first = register(trials); // [01:00, 03:00)
    trials.admitHoldoutTrial(first.id, admission()); // consumed: its data is spent, not free again
    setSystemTime(new Date(T0 + 20 * 60000));
    for (const [name, window] of [['same window', `${iso(T0 + HOUR)}/${iso(T0 + 3 * HOUR)}`], ['inside', `${iso(T0 + 2 * HOUR)}/${iso(T0 + 3 * HOUR)}`],
      ['straddles start', `${iso(T0 + 2 * HOUR)}/${iso(T0 + 4 * HOUR)}`], ['contains', `${iso(T0 + HOUR)}/${iso(T0 + 6 * HOUR)}`]] as const)
      expect({ name, error: (() => { try { trials.registerHoldout(protocol({ title: name, window })); return ''; } catch (e) { return (e as Error).message; } })() })
        .toEqual({ name, error: expect.stringContaining(`overlaps registration ${first.id}`) });
    expect(trials.registerHoldout(protocol({ title: 'adjacent after', window: `${iso(T0 + 3 * HOUR)}/${iso(T0 + 4 * HOUR)}` })).window).toBe(`${iso(T0 + 3 * HOUR)}/${iso(T0 + 4 * HOUR)}`);
    setSystemTime();
    expect(count(trials, 'holdout_registrations')).toBe(2);
    // Race: 5 processes register DIFFERENT protocols for overlapping future windows; exactly one wins.
    const hourMs = Date.now() - (Date.now() % HOUR), frozenAt = iso(Date.now() - (Date.now() % 1000));
    const racers = Array.from({ length: 5 }, (_, i) => {
      const file = join(dir, `register-${i}.ts`), start = hourMs + (48 + i) * HOUR;
      writeFileSync(file, `import { ResearchTrials } from ${JSON.stringify(module)};
        const t = new ResearchTrials(process.env.ALGORY_RESEARCH_TRIALS_DB!);
        try { t.registerHoldout(${JSON.stringify(protocol({ title: `racer ${i}`, frozenAt, window: `${iso(start)}/${iso(start + 6 * HOUR)}` }))}); console.log('REGISTERED'); }
        catch (e) { console.log('REFUSED ' + (e as Error).message); } finally { t.close(); }`);
      return Bun.spawn([process.execPath, file], { env: { ...process.env, [TRIALS_DB_ENV]: path }, stdout: 'pipe', stderr: 'pipe' });
    });
    const outputs = await lines(racers);
    expect(outputs.filter(o => o === 'REGISTERED')).toHaveLength(1);
    expect(outputs.filter(o => o.startsWith('REFUSED') && o.includes('overlaps registration'))).toHaveLength(4);
    expect(count(trials, 'holdout_registrations')).toBe(3);
  } finally { setSystemTime(); trials.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('v1 registries keep working for trials, have no holdout book, and migrate only explicitly to the exact v2 layout with a verified backup', () => {
  const dir = temp(), path = v1Registry(join(dir, 'v1.sqlite'));
  const leftovers = () => readdirSync(dir).filter(f => f.endsWith('.tmp') || f.includes('.tmp-'));
  try {
    expect(trialsLayoutDigest('v1')).toBe('a9834ffd8b07d1a6d8e564870c30aed068b64606ec016872bad18c2b484eba54');
    const legacy = new ResearchTrials(path);
    let kept: ReturnType<ResearchTrials['admit']>;
    const backup = join(dir, 'v1-backup.sqlite');
    try {
      expect(legacy.schema).toBe('v1');
      kept = legacy.admit(trialAdmission()); legacy.finish(kept.id, { status: 'completed', resultSha256: hex('1') });
      expect(() => legacy.registerHoldout(protocol())).toThrow('no prospective holdout book');
      expect(() => legacy.holdouts()).toThrow('no prospective holdout book');
      expect(legacy.summary().holdouts).toMatchObject({ schema: 'v1' });
      expect(() => ResearchTrials.migrateToV2(path, path)).toThrow('Backup path must be a new file');
      writeFileSync(join(dir, 'taken.sqlite'), 'operator file');
      expect(() => ResearchTrials.migrateToV2(path, join(dir, 'taken.sqlite'))).toThrow('Backup path must be a new file');
      expect(readFileSync(join(dir, 'taken.sqlite'), 'utf8')).toBe('operator file');
      expect(ResearchTrials.migrateToV2(path, backup)).toMatchObject({ schema: 'v2', groups: 1 });
      expect(leftovers()).toEqual([]);
      // The open v1 handle must not keep writing after the file became v2.
      expect(() => legacy.admit(trialAdmission())).toThrow('schema changed from v1 to v2 under this handle');
    } finally { legacy.close(); }
    withTrials(backup, { readonly: true }, copy => { expect(copy.schema).toBe('v1'); expect(copy.get(kept!.id).status).toBe('completed'); });
    const layout = (t: ResearchTrials) => JSON.stringify(t.db.query('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name').all());
    const freshLayout = withTrials(join(dir, 'fresh.sqlite'), {}, layout);
    expect(sha256Hex(freshLayout)).toBe(trialsLayoutDigest('v2'));
    withTrials(path, {}, migrated => {
      expect(migrated.schema).toBe('v2');
      expect(migrated.db.query('SELECT value FROM trials_meta').get()).toEqual({ value: TRIALS_SCHEMA_V2 });
      expect(migrated.db.query('PRAGMA application_id').get()).toEqual({ application_id: TRIALS_APPLICATION_ID });
      expect(layout(migrated)).toBe(freshLayout);
      expect(migrated.get(kept!.id).status).toBe('completed');
      expect(register(migrated).id).toMatch(/^[a-f0-9-]{36}$/);
    });
    expect(() => ResearchTrials.migrateToV2(path, join(dir, 'again.sqlite'))).toThrow('already v2');
  } finally { setSystemTime(); rmSync(dir, { recursive: true, force: true }); }
});

test('migration publishes its backup by exclusive hard link: an existing or racing empty sentinel is never replaced and only the temporary is removed', () => {
  const dir = temp();
  const leftovers = () => readdirSync(dir).filter(f => f.endsWith('.tmp') || f.endsWith('.tmp-journal'));
  try {
    const upfront = v1Registry(join(dir, 'upfront.sqlite')), sentinel = join(dir, 'upfront-backup.sqlite');
    writeFileSync(sentinel, '');
    expect(() => ResearchTrials.migrateToV2(upfront, sentinel)).toThrow('Backup path must be a new file');
    expect(readFileSync(sentinel).byteLength).toBe(0);
    const racing = v1Registry(join(dir, 'racing.sqlite')), raced = join(dir, 'racing-backup.sqlite');
    let sawTemporary = false;
    expect(() => ResearchTrials.migrateToV2(racing, raced, { beforePublish: () => { sawTemporary = leftovers().length === 1; writeFileSync(raced, ''); } }))
      .toThrow('Backup path must be a new file');
    expect(sawTemporary).toBe(true);
    expect(readFileSync(raced).byteLength).toBe(0); // the racer's empty file was not overwritten
    expect(leftovers()).toEqual([]);
    for (const file of [upfront, racing]) withTrials(file, { readonly: true }, t => expect(t.schema).toBe('v1'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('migration refuses tampered v1 byte-identically and refuses when another writer commits after the backup', () => {
  const dir = temp();
  try {
    const tampered = v1Registry(join(dir, 'tampered.sqlite'));
    const raw = new Database(tampered); try { raw.exec('DROP TRIGGER trial_groups_append_only'); } finally { raw.close(); }
    const bytes = readFileSync(tampered);
    expect(() => ResearchTrials.migrateToV2(tampered, join(dir, 'tampered-backup.sqlite'))).toThrow('missing trigger:trial_groups_append_only');
    expect(readFileSync(tampered).equals(bytes)).toBe(true); expect(existsSync(join(dir, 'tampered-backup.sqlite'))).toBe(false);
    const busy = v1Registry(join(dir, 'busy.sqlite')), backup = join(dir, 'busy-backup.sqlite');
    expect(() => ResearchTrials.migrateToV2(busy, backup, { onBackupWritten: () => withTrials(busy, {}, writer => writer.admit(trialAdmission())) }))
      .toThrow('another writer is active');
    withTrials(busy, { readonly: true }, still => { expect(still.schema).toBe('v1'); expect(still.list()).toHaveLength(1); });
    withTrials(backup, { readonly: true }, copy => expect(copy.list()).toHaveLength(0));
    // A v2 file with a removed holdout trigger is refused like any altered layout.
    const v2 = join(dir, 'v2.sqlite'); withTrials(v2, {}, () => {});
    const t = new Database(v2); try { t.exec('DROP TRIGGER holdout_uses_no_delete'); } finally { t.close(); }
    expect(() => new ResearchTrials(v2)).toThrow('missing trigger:holdout_uses_no_delete');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('concurrent migrations of one v1 file: exactly one succeeds and the result is exact v2', async () => {
  const dir = temp(), path = v1Registry(join(dir, 'race.sqlite'));
  try {
    const outputs = await lines(Array.from({ length: 4 }, (_, i) => {
      const file = join(dir, `migrate-${i}.ts`);
      writeFileSync(file, `import { ResearchTrials } from ${JSON.stringify(module)};
        try { ResearchTrials.migrateToV2(${JSON.stringify(path)}, ${JSON.stringify(join(dir, `backup-${i}.sqlite`))}); console.log('MIGRATED'); }
        catch (e) { console.log('REFUSED ' + (e as Error).message); }`);
      return Bun.spawn([process.execPath, file], { stdout: 'pipe', stderr: 'pipe' });
    }));
    expect(outputs.filter(o => o === 'MIGRATED')).toHaveLength(1);
    expect(outputs.every(o => o === 'MIGRATED' || o.startsWith('REFUSED'))).toBe(true);
    withTrials(path, { readonly: true }, t => expect(t.schema).toBe('v2'));
    expect(readdirSync(dir).filter(f => f.endsWith('.tmp'))).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('freeze material checks bind candidates, engine closure, BTC-only current-source acceptance report bytes and evidence bytes', async () => {
  const dir = temp(), runId = '11111111-1111-1111-1111-111111111111', runDir = join(dir, runId);
  try {
    mkdirSync(runDir);
    const fileHash = (ref: string) => sha256Hex(readFileSync(resolve(root, ref)));
    // Report fields the freeze check reads; full report inspection is the (injected) inspector's job.
    const writeReport = async (change: (r: any) => void = () => {}) => {
      const report: any = { symbols: ['BTC'], metadata: [{ symbol: 'BTC', market_id: 1, supported_price_decimals: 1, supported_size_decimals: 5 }],
        markets: [{ marketId: 1, tradesObserved: true }], sources: await hashAcceptanceSources(root), sustainedFeedAccepted: true };
      change(report);
      writeFileSync(join(runDir, 'report.json'), JSON.stringify(report));
      return sha256Hex(readFileSync(join(runDir, 'report.json')));
    };
    const reportSha = await writeReport();
    const feeRef = 'research/lighter-btc-standard-fee.json';
    const good = protocol({ costs: { ...protocol().costs, feeTier: 'standard', makerFeeBps: 0, takerFeeBps: 0 }, gates: {
      'sustained-feed': { status: 'satisfied', evidence: [{ ref: `acceptance:${runId}`, sha256: reportSha }] },
      'funding-semantics': { status: 'satisfied', evidence: [{ ref: 'research/funding-semantics.json', sha256: fileHash('research/funding-semantics.json') }] },
      'fee-tier': { status: 'satisfied', evidence: [{ ref: feeRef, sha256: fileHash(feeRef) }] },
      'evaluation-runner': { status: 'satisfied', evidence: [{ ref: 'src/backtest-replay.ts', sha256: fileHash('src/backtest-replay.ts') }] } } });
    const inspected = (sha: string) => async () => ({ status: 'verified-completed', sustainedFeedAccepted: true, reportSha256: sha });
    const options = (inspect: any = inspected(reportSha)) => ({ inspect, acceptanceDirectory: () => runDir });
    expect(await materialChecks(root, good, options())).toEqual([]);
    const failed = async (p: HoldoutProtocol, o: any) => (await materialChecks(root, p, o)).length > 0;
    const cases: [string, HoldoutProtocol, any][] = [
      ['real inspector: no such acceptance run', good, {}],
      ['short run only', good, options(async () => ({ status: 'verified-completed', sustainedFeedAccepted: false, reportSha256: reportSha }))],
      ['inspected different bytes', good, options(inspected(hex('a')))],
      ['gate digest differs', { ...good, gates: { ...good.gates, 'sustained-feed': { status: 'satisfied', evidence: [{ ref: `acceptance:${runId}`, sha256: hex('a') }] } } }, options()],
      ['changed artifact', { ...good, candidates: [{ ...good.candidates[0], artifactHash: hex('0') }] }, options()],
      ['unresolved params', { ...good, candidates: [{ ...good.candidates[0], params: {} }] }, options()],
      ['engine hash', { ...good, engine: { ...good.engine, hash: hex('0') } }, options()],
      ['evidence bytes', { ...good, gates: { ...good.gates, 'fee-tier': { status: 'satisfied', evidence: [{ ref: 'docs/LIGHTER.md', sha256: hex('0') }] } } }, options()],
      ['untyped fee evidence with correct hash', { ...good, gates: { ...good.gates, 'fee-tier': { status: 'satisfied', evidence: [{ ref: 'docs/LIGHTER.md', sha256: fileHash('docs/LIGHTER.md') }] } } }, options()],
      ['changed fee rate despite verified artifact', { ...good, costs: { ...good.costs, takerFeeBps: 0.5 } }, options()],
      ['evidence outside allowed paths', { ...good, gates: { ...good.gates, 'fee-tier': { status: 'satisfied', evidence: [{ ref: 'package.json', sha256: fileHash('package.json') }] } } }, options()],
      ['runner not in engine', { ...good, gates: { ...good.gates, 'evaluation-runner': { status: 'satisfied', evidence: [{ ref: 'src/domain.ts', sha256: fileHash('src/domain.ts') }] } } }, options()],
    ];
    for (const [name, p, o] of cases) expect({ name, failed: await failed(p, o) }).toEqual({ name, failed: true });
    // Report content: BTC-only, market 1, current observer sources. Each variant is re-hashed and
    // consistently "inspected", so only the content rule can refuse it.
    for (const [name, change] of [
      ['BTC and ETH', (r: any) => { r.symbols = ['BTC', 'ETH']; r.metadata.push({ symbol: 'ETH', market_id: 0 }); r.markets.push({ marketId: 0, tradesObserved: true }); }],
      ['ETH only', (r: any) => { r.symbols = ['ETH']; r.metadata = [{ symbol: 'ETH', market_id: 0 }]; r.markets = [{ marketId: 0, tradesObserved: true }]; }],
      ['BTC on another market id', (r: any) => { r.metadata[0].market_id = 2; r.markets[0].marketId = 2; }],
      ['no BTC trades', (r: any) => { r.markets[0].tradesObserved = false; }],
      ['older observer sources', (r: any) => { r.sources[0] = { ...r.sources[0], sha256: hex('0') }; }],
      ['missing source entry', (r: any) => { r.sources.pop(); }],
    ] as const) {
      const sha = await writeReport(change);
      const p = { ...good, gates: { ...good.gates, 'sustained-feed': { status: 'satisfied' as const, evidence: [{ ref: `acceptance:${runId}`, sha256: sha }] } } };
      expect({ name, failed: await failed(p, options(inspected(sha))) }).toEqual({ name, failed: true });
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('holdout CLI: drafts report remaining gate work, freeze never registers drafts or unverifiable evidence, and there is no scoring command', async () => {
  const dir = temp(), registry = join(dir, 'trials.sqlite');
  const cli = (args: string[]) => Bun.spawnSync([process.execPath, resolve('scripts/research-holdouts.ts'), ...args], { env: { ...process.env, [TRIALS_DB_ENV]: registry }, stdout: 'pipe', stderr: 'pipe' });
  try {
    const later = Date.now() + 2 * 24 * HOUR - (Date.now() % HOUR);
    const window = { frozenAt: new Date(Date.now() - (Date.now() % 1000)).toISOString().replace('.000Z', 'Z'), window: `${iso(later)}/${iso(later + 24 * HOUR)}` };
    const draftFile = join(dir, 'draft.json');
    writeFileSync(draftFile, JSON.stringify(protocol({ ...window, gates: Object.fromEntries(Object.keys(protocol().gates).map(g => [g, { status: 'open', reason: 'not done' }])) })));
    for (const command of ['validate', 'freeze']) {
      const out = cli([command, '--protocol', draftFile, '--confirm', 'FREEZE']);
      expect(out.exitCode).toBe(1);
      const body = JSON.parse(out.stdout.toString());
      expect(body).toMatchObject({ valid: false, draft: true, registered: false });
      expect(body.remainingGateWork.map((g: any) => g.gate)).toEqual(['sustained-feed', 'funding-semantics', 'fee-tier', 'evaluation-runner']);
    }
    const claimedFile = join(dir, 'claimed.json');
    writeFileSync(claimedFile, JSON.stringify(protocol(window)));
    const claimed = cli(['freeze', '--protocol', claimedFile, '--confirm', 'FREEZE']);
    expect(claimed.exitCode).toBe(1);
    const body = JSON.parse(claimed.stdout.toString());
    expect(body).toMatchObject({ valid: true, registered: false, refused: 'Protocol failed validation or material checks' });
    expect(body.materialFailures.some((f: string) => f.includes('acceptance run is not a verified sustained observation'))).toBe(true);
    const planFile = join(dir, 'planned.json');
    const bindingFile = join(dir, 'binding.json');
    writeFileSync(planFile, JSON.stringify(protocol({ ...window, btcEvaluatorPlanSha256: hex('e') })));
    writeFileSync(bindingFile, '{}');
    const missingBinding = cli(['freeze', '--protocol', planFile, '--confirm', 'FREEZE']);
    expect(missingBinding.exitCode).toBe(1);
    expect(JSON.parse(missingBinding.stdout.toString()).materialFailures).toContain('BTC evaluator plan is pinned; supply --binding <file>');
    const unpinned = cli(['freeze', '--protocol', claimedFile, '--binding', bindingFile, '--confirm', 'FREEZE']);
    expect(unpinned.exitCode).toBe(1);
    expect(JSON.parse(unpinned.stdout.toString()).materialFailures).toContain('--binding requires btcEvaluatorPlanSha256 in the protocol');
    expect(existsSync(registry)).toBe(false);
    expect(JSON.parse(cli(['list']).stdout.toString())).toEqual({ registry: 'absent', holdouts: [] });
    const reg = withTrials(registry, {}, t => register(t));
    const listed = JSON.parse(cli(['list', '--limit', '5']).stdout.toString());
    expect(listed).toMatchObject({ schema: 'v2', holdouts: [{ id: reg.id, state: 'available-once', trial: null }] });
    expect(JSON.parse(cli(['show', reg.id]).stdout.toString())).toMatchObject({ registration: { id: reg.id }, state: 'available-once' });
    const help = cli(['--help']).stdout.toString();
    expect(help).toContain('No admit, consume, score or override command exists');
    for (const command of ['admit', 'consume', 'score', 'run']) expect(cli([command]).exitCode).not.toBe(0);
    const migrate = Bun.spawnSync([process.execPath, resolve('scripts/research-trials.ts'), 'migrate', '--backup', join(dir, 'b.sqlite')], { env: { ...process.env, [TRIALS_DB_ENV]: registry }, stdout: 'pipe', stderr: 'pipe' });
    expect(migrate.exitCode).not.toBe(0); expect(migrate.stderr.toString()).toContain('--confirm MIGRATE-V2');
  } finally { setSystemTime(); rmSync(dir, { recursive: true, force: true }); }
});
