import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { canonicalJson, compareParity } from '../src/paper-parity';
import { observedTraceFromPaperStore, parityOrderId, parseParityOrderId } from '../src/paper-parity-paper';
import { assertFixtureDbPath, BTC_PARITY_VENUE, researchExpectation, runBtcPaperParityFixture } from '../src/paper-parity-fixture';
import { main, EXIT } from '../scripts/paper-parity';

const SLOW = 60000;

async function runWithNetworkRefused() {
  const original = globalThis.fetch;
  let outbound = 0;
  const refuse = () => { outbound++; throw new Error('Unexpected network request from Paper fixture'); };
  const blocked = Object.assign(async () => refuse(), { preconnect: refuse });
  globalThis.fetch = blocked;
  try {
    const run = runBtcPaperParityFixture();
    expect(globalThis.fetch).toBe(blocked);
    const result = await run;
    expect(outbound).toBe(0);
    return result;
  } finally { globalThis.fetch = original; }
}

test('real Paper fixture is repeatable, offline, provenance-backed and explains persistent consumption', async () => {
  let tampered: { executions: string; liquidity: string; rejectStatus: string; rejectFirst: string | undefined } | null = null;
  const first = await runWithNetworkRefused();
  const second = await runBtcPaperParityFixture({
    inspect: store => {
      // Tamper only with the temporary fixture DB after the run's own read-back.
      const row = store.db.query("SELECT payload FROM paper_orders WHERE id='pp-open-long-1'").get() as { payload: string };
      const { executions: _legs, ...rest } = JSON.parse(row.payload);
      store.db.query("UPDATE paper_orders SET payload=? WHERE id='pp-open-long-1'").run(JSON.stringify(rest));
      const missingLegs = observedTraceFromPaperStore(store, { ...BTC_PARITY_VENUE }).trace;
      const reject = store.db.query("SELECT payload FROM paper_orders WHERE id='pp-trim-long-1'").get() as { payload: string };
      store.db.query("UPDATE paper_orders SET payload=? WHERE id='pp-open-long-1'").run(row.payload);
      store.db.query("UPDATE paper_orders SET payload=? WHERE id='pp-trim-long-1'").run(JSON.stringify({ ...JSON.parse(reject.payload), error: 'Some future Paper message' }));
      const unmapped = compareParity(researchExpectation(), observedTraceFromPaperStore(store, { ...BTC_PARITY_VENUE }).trace);
      const open = missingLegs.attempts.find(a => a.intentId === 'open-long')!;
      tampered = { executions: JSON.stringify(open.executions), liquidity: JSON.stringify(missingLegs.integrity!.find(c => c.check === 'liquidity-ledger')),
        rejectStatus: unmapped.status, rejectFirst: unmapped.divergences.find(d => d.resolution === 'unknown')?.fact };
    },
  });
  for (const run of [first, second]) {
    expect(run.report.status).toBe('explained-divergence'); expect(run.report.parityPass).toBe(false);
    expect(run.report.release).toMatchObject({ eligible: false, acceptancePass: false });
    expect(run.report.policies).toEqual([expect.objectContaining({ id: 'add-long-persistent-consumed-liquidity', status: 'verified' })]);
    expect(run.report.firstDivergence).toMatchObject({ classification: 'outcome/explained:add-long-persistent-consumed-liquidity', key: 'add-long#1', expected: 'filled', observed: 'partial' });
    expect(run.report.counts).toMatchObject({ unexplained: 0, unknown: 0, explained: 11 });
    expect(run.run.submissions.map(s => `${s.clientOrderId}:${s.status}`)).toEqual(['pp-open-long-1:filled', 'pp-add-long-limit-1:canceled', 'pp-add-long-1:partial-canceled', 'pp-trim-long-1:rejected', 'pp-trim-long-2:filled']);
    expect(run.run.duplicateRetry).toEqual({ clientOrderId: 'pp-trim-long-2', status: 'filled', newAuditRows: 0 });
    expect(run.run.offline).toMatchObject({ transport: 'injected-static-fixture', networkUsed: false });
    expect(new Set(run.run.offline.requestsServed)).toEqual(new Set(['/api/v1/orderBookDetails', '/api/v1/orderBookOrders', '/api/v1/fundings']));
    expect(run.run.fixtureDb).toEqual({ freshChecked: true, removed: true });
    expect(run.observed.integrity!.every(c => c.ok)).toBe(true);
    // Persisted record provenance for every attempt, fill, lifecycle event and funding row.
    expect(run.provenance.orders.map(o => [o.intentId, o.attempt, o.fill !== null])).toEqual([['open-long', 1, true], ['add-long-limit', 1, false], ['add-long', 1, true], ['trim-long', 1, false], ['trim-long', 2, true]]);
    for (const o of run.provenance.orders) { expect(o.payloadSha256).toMatch(/^[a-f0-9]{64}$/); if (o.fill) expect(o.fill.payloadSha256).toMatch(/^[a-f0-9]{64}$/); }
    const ids = run.provenance.lifecycleAudit.map(a => a.auditId);
    expect(ids).toEqual([...ids].sort((a, b) => a - b)); expect(ids).toHaveLength(18);
    expect(run.provenance.funding).toEqual([expect.objectContaining({ table: 'paper_funding', ordinal: 1, eventSha256: expect.stringMatching(/^[a-f0-9]{64}$/) })]);
    expect(run.provenance.liquidity.map(l => `${l.key}=${l.consumed}`)).toEqual(['1:buy:100000=3000000', '1:buy:100005.55=4000000', '1:sell:99980.05=1501000', '1:sell:99990.1=2500000']);
  }
  // Sanitized traces and reports are byte-identical across independent fixture databases.
  expect(second.observedDigest).toBe(first.observedDigest);
  expect(canonicalJson(second.report)).toBe(canonicalJson(first.report));
  expect(canonicalJson(second.observed)).toBe(canonicalJson(first.observed));
  // Removing recorded legs yields explicit unknowns plus a failed integrity check, never inferred legs.
  expect(tampered).not.toBeNull();
  expect(JSON.parse(tampered!.executions)).toEqual({ unknown: 'order record has no execution legs' });
  expect(JSON.parse(tampered!.liquidity)).toMatchObject({ ok: false, detail: expect.stringContaining('cannot verify') });
  // An unmapped reject message stays unknown and the comparison is inconclusive.
  expect(tampered!.rejectStatus).toBe('inconclusive'); expect(tampered!.rejectFirst).toBe('rejectCategory');
}, SLOW);

test('real Paper retains exact persistent-liquidity parity through open-position and funding restarts', async () => {
  const run = await runBtcPaperParityFixture({ profile: 'persistent-liquidity', restart: true });
  expect(run.report.status).toBe('exact-match'); expect(run.report.parityPass).toBe(true);
  expect(run.report.release).toMatchObject({ eligible: false, acceptancePass: false });
  expect(run.report.divergences).toEqual([]);
  expect(run.observed.totals).toEqual({ feeMicros: '2200137', fundingMicros: '-37025', positionSizeAtoms: '2999' });
  expect(run.run.restartChecks).toEqual({ restarts: [
    { after: 'open-position', generationChanged: true, sessionPaused: true, tracePreserved: true },
    { after: 'funding', generationChanged: true, sessionPaused: true, tracePreserved: true },
  ], fundingRetryAddedRows: 0, fundingRetryAddedAuditRows: 0 });
}, SLOW);

test('a deliberate real engine change (3 bps Paper fee) is an unexplained failure at the first fill', async () => {
  const run = await runBtcPaperParityFixture({ profile: 'persistent-liquidity', paperFeeBps: 3 });
  expect(run.report.status).toBe('fail');
  // ceil(50011110555 * 3 / 100000) = 1500334 micros: hand-derived, not read back from Paper.
  expect(run.report.firstDivergence).toMatchObject({ classification: 'execution/unexplained', key: 'open-long#1', fact: 'feeMicros', expected: '1000223', observed: '1500334' });
  expect(run.report.divergences.filter(d => d.resolution === 'unexplained').map(d => `${d.key}:${d.fact}`)).toEqual(['open-long#1:feeMicros', 'add-long#1:feeMicros', 'trim-long#2:feeMicros', 'totals:feeMicros']);
}, SLOW);

test('fixture database guard never adopts an operator or pre-existing database', () => {
  const operatorBefore = existsSync(resolve('data/terminal.sqlite'));
  const root = realpathSync(tmpdir()), dir = mkdtempSync(join(root, 'algory-paper-parity-')), other = mkdtempSync(join(root, 'not-parity-'));
  try {
    expect(assertFixtureDbPath(join(dir, 'fixture.sqlite'), dir)).toBe(join(dir, 'fixture.sqlite'));
    expect(() => assertFixtureDbPath(resolve('data/terminal.sqlite'), dir)).toThrow();
    expect(() => assertFixtureDbPath(join(dir, 'terminal.sqlite'), dir)).toThrow('fixture.sqlite');
    expect(() => assertFixtureDbPath(join(other, 'fixture.sqlite'), other)).toThrow('fresh mkdtemp');
    mkdirSync(join(dir, 'nested-algory-paper-parity-x'));
    expect(() => assertFixtureDbPath(join(dir, 'nested-algory-paper-parity-x', 'fixture.sqlite'), join(dir, 'nested-algory-paper-parity-x'))).toThrow('fresh mkdtemp');
    writeFileSync(join(dir, 'fixture.sqlite-wal'), '');
    expect(() => assertFixtureDbPath(join(dir, 'fixture.sqlite'), dir)).toThrow('already exists');
    rmSync(join(dir, 'fixture.sqlite-wal'));
    symlinkSync(other, join(dir, 'fixture.sqlite'), process.platform === 'win32' ? 'junction' : 'dir');
    expect(() => assertFixtureDbPath(join(dir, 'fixture.sqlite'), dir)).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); rmSync(other, { recursive: true, force: true }); }
  expect(existsSync(resolve('data/terminal.sqlite'))).toBe(operatorBefore); // the guard never creates or touches it
});

test('stable client intent plus attempt identity round-trips through Paper order ids', () => {
  for (const [intent, attempt] of [['open-long', 1], ['trim-long', 2], ['x-3', 1], ['a', 999]] as const) expect(parseParityOrderId(parityOrderId(intent, attempt))).toEqual({ intentId: intent, attempt });
  expect(parseParityOrderId('3f2b1c9e-uuid-like-id')).toBeNull();
  expect(() => parityOrderId('Bad_Intent', 1)).toThrow(); expect(() => parityOrderId('ok', 0)).toThrow();
});

test('CLI compares sanitized trace files offline and maps statuses to exit codes', async () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'algory-parity-cli-'));
  try {
    expect((await main(['--help'])).code).toBe(0);
    const expected = await main(['expected', '--profile', 'persistent-liquidity']);
    expect(expected.code).toBe(0);
    const trace = JSON.parse(expected.stdout);
    const observed = { ...trace, role: 'observed', source: { kind: 'paper', description: 'cli test observation' } };
    writeFileSync(join(dir, 'e.json'), expected.stdout); writeFileSync(join(dir, 'o.json'), JSON.stringify(observed));
    const exact = await main(['compare', join(dir, 'e.json'), join(dir, 'o.json')]);
    expect(exact.code).toBe(EXIT['exact-match']); expect(JSON.parse(exact.stdout).status).toBe('exact-match');
    observed.totals = { ...observed.totals, feeMicros: '1' }; writeFileSync(join(dir, 'o.json'), JSON.stringify(observed));
    const failed = await main(['compare', join(dir, 'e.json'), join(dir, 'o.json'), '--format', 'text']);
    expect(failed.code).toBe(1); expect(failed.stdout).toContain('status: fail'); expect(failed.stdout).toContain('release eligible=false');
    writeFileSync(join(dir, 'bad.json'), '{"schema":');
    expect((await main(['compare', join(dir, 'e.json'), join(dir, 'bad.json')])).code).toBe(64);
    writeFileSync(join(dir, 'x.json'), JSON.stringify({ ...observed, secret: 'x' }));
    const unsafe = await main(['compare', join(dir, 'e.json'), join(dir, 'x.json')]);
    expect(unsafe.code).toBe(64); expect(unsafe.stderr).toContain('unknown field "secret"');
    for (const argv of [['compare', join(dir, 'e.json')], ['--profile', 'mainnet'], ['expected', '--profile', 'constructor'],
      ['--db', 'data/terminal.sqlite'], ['fixture', '--paper-fee-bps', '1.501'], ['expected', '--restart'], ['fixture', '--restart', '--restart'], ['deploy']])
      expect((await main(argv)).code).toBe(64);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
