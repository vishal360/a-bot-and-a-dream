import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { researcherStub } from '../research/workbench/src/agents';
import { buildHypothesis } from '../research/workbench/src/hypothesis';
import { canonicalHash, sha256 } from '../research/workbench/src/ids';
import { designStrategyPreview } from '../research/workbench/src/strategy-designer';
import { initWorkspace, Workspace } from '../research/workbench/src/workspace';
import { portfolioExecutionPreview } from '../scripts/workbench-portfolio-preview';

const temp = () => mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-advisory-'));
const clean = (dir: string) => rmSync(dir, { recursive: true, force: true });
const runId = '11111111-1111-4111-8111-111111111111';
const t0 = '2026-01-03T10:00:00.000Z', t1 = '2026-01-03T10:00:01.000Z', t2 = '2026-01-03T10:00:02.000Z';
const caps = { maximumCalls: 0, maximumInputTokens: 0, maximumOutputTokens: 0, maximumCostMicros: '0' };
const authority = { previewOnly: true, backtestAuthorized: false, riskChangesAuthorized: false, ordersAuthorized: false,
  paperAuthorized: false, releaseAuthorized: false };

test('Designer CLI reads one pinned proposal, produces a cited rule, and does not admit a trial', () => {
  const base = temp(), dir = join(base, 'workspace');
  try {
    initWorkspace(dir);
    const ws = Workspace.open(dir);
    const input = buildHypothesis({ name: 'synthetic-reversion-demo', seed: 7 });
    const inputSha256 = canonicalHash(input), body = researcherStub(input, inputSha256);
    const run = ws.ensureRun({ runId, name: 'case', trialId: crypto.randomUUID(), inputSha256, input });
    const artifact = ws.publish(runId, 'research-proposal', body);
    ws.close();
    // SQLite may materialize empty WAL/SHM sidecars even for Workspace.open({ readonly: true }).
    const snapshot = () => readdirSync(dir).filter(name => !/-(shm|wal)$/.test(name)).map(name => [name, sha256(readFileSync(join(dir, name)))]);
    const before = snapshot();
    const args = ['research/workbench/src/cli.ts', 'design-strategy', '--lab-dir', dir, '--run', run.name, '--as-of', artifact.publishedAt,
      '--expect', 'research-proposal=' + artifact.sha256];
    const cli = Bun.spawnSync([process.execPath, ...args]);
    expect(cli.exitCode).toBe(0);
    const { packet, response, responseSha256 } = JSON.parse(cli.stdout.toString());
    expect(packet).toMatchObject({ costCap: caps, authority, synthetic: true });
    expect(response).toMatchObject({ packetSha256: canonicalHash(packet), status: 'proposed', authority,
      proposal: { signal: { lookback: { value: 12 }, threshold: { value: 100 }, aboveThreshold: { value: -1 } } } });
    expect(packet.citations.every((f: any) => f.observedAt === artifact.publishedAt && f.evidenceId.includes(artifact.sha256))).toBe(true);
    expect(responseSha256).toBe(canonicalHash(response));
    expect(Bun.spawnSync([process.execPath, ...args, '--expect-response', responseSha256]).exitCode).toBe(0);
    expect(Bun.spawnSync([process.execPath, ...args, '--expect-response', 'd'.repeat(64)]).exitCode).not.toBe(0);
    expect(snapshot()).toEqual(before);
    for (const wal of readdirSync(dir).filter(name => name.endsWith('-wal'))) expect(readFileSync(join(dir, wal)).length).toBe(0);
    const scope = { runId, expected: [{ kind: artifact.kind, sha256: artifact.sha256 }], asOf: artifact.publishedAt };
    const source = { artifact: (_id: string, kind: string) => {
      expect(kind).toBe('research-proposal');
      return artifact;
    } };
    expect(() => designStrategyPreview(source, { ...scope, expected: [...scope.expected, { kind: 'backtest-result', sha256: artifact.sha256 }] }, run)).toThrow('one pinned');
    expect(() => designStrategyPreview(source, scope, { ...run, inputSha256: 'a'.repeat(64) })).toThrow('hypothesis');
    for (const [observed, reason] of [[null, 'missing'], [{ ...artifact, publishedAt: '2100-01-01T00:00:00.000Z' }, 'after-as-of'],
      [{ ...artifact, sha256: 'f'.repeat(64) }, 'digest-mismatch']] as const) {
      const blocked = designStrategyPreview({ artifact: () => observed }, scope, run);
      expect(blocked.packet.citations).toEqual([]);
      expect(blocked.response.proposal).toBeNull();
      expect(blocked.response.missing).toContainEqual({ field: 'proposal.strategyId', reason });
    }
  } finally { clean(base); }
});

function withLedger(fn: (file: string, pin: string) => void, overrides: { fillTime?: string; position?: number; bookTime?: string; actor?: string; version?: number; side?: 'sell' | 'buy' } = {}) {
  const dir = temp(), file = join(dir, 'paper.sqlite'), db = new Database(file);
  const fillTime = overrides.fillTime ?? t1, side = overrides.side ?? 'buy';
  try {
    db.exec(`CREATE TABLE decision_history(id INTEGER PRIMARY KEY,time TEXT,bot_id TEXT,strategy_id TEXT,symbol TEXT,decision TEXT,side TEXT,quantity REAL,price REAL,order_id TEXT,inputs TEXT);
      CREATE TABLE fills(account TEXT,id TEXT,time TEXT,payload TEXT,PRIMARY KEY(account,id));`);
    const decision = db.query('INSERT INTO decision_history VALUES (?,?,?,?,?,?,?,?,?,?,?)');
    decision.run(1, t0, 'fleet-case', 'fixture', 'BTC', 'submit', side, .01, 50000, runId,
      JSON.stringify({ evidenceVersion: 1, stage: 'paper-submission', bestBid: 50000, bestAsk: 50000, bookReceivedAt: overrides.bookTime ?? t0 }));
    decision.run(2, t2, 'fleet-case', 'fixture', 'BTC', 'hold', null, null, null, null,
      JSON.stringify({ evidenceVersion: 1, stage: 'strategy-proposal', positionQuantity: overrides.position ?? (side === 'sell' ? -.01 : .01), secret: 'private sentinel' }));
    db.query('INSERT INTO fills VALUES (?,?,?,?)').run('paper-mainnet', runId, fillTime, JSON.stringify({
      id: runId, time: fillTime, account: 'paper-mainnet', botId: overrides.actor ?? 'fleet-case', symbol: 'BTC-USD', multiplier: 1, source: 'paper', side,
      quantity: .01, settlement: { version: overrides.version ?? 2, effect: 'open', quantityAtoms: '1000000', feeMicros: '2500', quoteMicros: '501000000' } }));
    db.exec('ALTER TABLE decision_history ADD COLUMN strategy_hash TEXT');
    db.query('UPDATE decision_history SET strategy_hash=?').run('a'.repeat(64));
    db.close();
    fn(file, sha256(readFileSync(file)));
  } finally { db.close(); clean(dir); }
}

test('Adviser CLI links signed Paper inventory, observed touch and prior settlement without writes', () => {
  for (const side of ['buy', 'sell'] as const) withLedger((file, pin) => {
    const cli = Bun.spawnSync([process.execPath, 'scripts/workbench-portfolio-preview.ts', file, pin, '2', '1', t2]);
    expect(cli.exitCode).toBe(0);
    const result = JSON.parse(cli.stdout.toString());
    expect(result.packet).toMatchObject({ snapshotSha256: pin, costCap: caps, authority });
    expect(result.response).toMatchObject({ status: 'preview', packetSha256: canonicalHash(result.packet), authority });
    expect(result.responseSha256).toBe(canonicalHash(result.response));
    const { facts } = result.packet;
    expect(facts.find((f: any) => f.field === 'ledgerPositionAtoms').value).toBe(side === 'buy' ? '1000000' : '-1000000');
    expect(facts.find((f: any) => f.field === 'feeMicros')).toMatchObject({ value: '2500', observedAt: t1 });
    expect(result.response.execution.adverseSlippageBps).toBeCloseTo(side === 'buy' ? 20 : -20, 7);
    for (const id of [...result.response.execution.citations, ...result.response.recommendation.citations]) {
      expect(facts.some((f: any) => f.evidenceId === id && f.observedAt <= t2)).toBe(true);
    }
    expect(cli.stdout.toString()).not.toContain('private sentinel');
    expect(Bun.spawnSync([process.execPath, 'scripts/workbench-portfolio-preview.ts', file, pin, '2', '1', t2, 'b'.repeat(64)]).exitCode).toBe(2);
    expect(sha256(readFileSync(file))).toBe(pin);
    expect(readdirSync(join(file, '..'))).toEqual(['paper.sqlite']);
    expect(() => portfolioExecutionPreview(file, 'f'.repeat(64), 2, 1, t2)).toThrow('pin');
    const future = portfolioExecutionPreview(file, pin, 2, 1, t1);
    expect(future.packet.facts).toEqual([]);
    expect(future.response.recommendation).toBeNull();
  }, { side });
});

test('Adviser abstains on ambiguous time, legacy fills and future quotes; refuses contradictory joins', () => {
  for (const opts of [{ fillTime: t2 }, { version: 1 }, { fillTime: '2026-01-03T10:00:03.000Z', position: 0 }]) withLedger((file, pin) => {
    const { response } = portfolioExecutionPreview(file, pin, 2, 1, t2);
    expect(response.status).toBe('blocked-evidence');
    expect(response.recommendation).toBeNull();
    expect(response.missing.some(row => row.field === 'priorSettlement')).toBe(true);
  }, opts);
  withLedger((file, pin) => {
    const { response } = portfolioExecutionPreview(file, pin, 2, 1, t2);
    expect(response.execution).toBeNull();
    expect(response.missing.some(row => row.field === 'slippageBps')).toBe(true);
  }, { bookTime: t1 });
  for (const opts of [{ actor: 'fleet-elsewhere' }, { position: 0 }]) withLedger((file, pin) => {
    expect(() => portfolioExecutionPreview(file, pin, 2, 1, t2)).toThrow();
  }, opts);
});

test('Adviser binds the prior fill to the recorded strategy artifact and abstains without version evidence', () => {
  withLedger(file => {
    const preview = () => portfolioExecutionPreview(file, sha256(readFileSync(file)), 2, 1, t2);
    const change = (sql: string, ...params: (string | null)[]) => {
      const db = new Database(file);
      try { db.query(sql).run(...params); } finally { db.close(); }
    };
    const pinned = preview();
    expect(pinned.packet.facts.filter(f => f.unit === 'sha256').map(f => f.evidenceId)).toEqual([
      'fleet-decision:2:strategyHash', 'fleet-decision:1:strategyHash']);
    change('UPDATE decision_history SET strategy_hash=? WHERE id=1', 'b'.repeat(64));
    expect(() => preview()).toThrow('strategy artifact');
    change('UPDATE decision_history SET strategy_hash=? WHERE id=1', null);
    for (const legacySchema of [false, true]) {
      if (legacySchema) change('ALTER TABLE decision_history DROP COLUMN strategy_hash');
      const { response } = preview();
      expect(response.recommendation).toBeNull();
      expect(response.execution).toBeNull();
      expect(response.missing).toContainEqual({ field: 'strategyArtifact', reason: 'missing-recorded-strategy-hash' });
    }
  });
});

test('Adviser withholds recommendations beyond the bounded exposure history', () => {
  withLedger((file) => {
    const db = new Database(file);
    try {
      const add = db.query('INSERT INTO fills VALUES (?,?,?,?)');
      const time = '2026-01-02T10:00:00.000Z';
      db.transaction(() => {
        for (let i = 0; i < 256; i++) {
          const id = 'prior-' + i;
          const side = i % 2 ? 'sell' : 'buy';
          add.run('paper-mainnet', id, time, JSON.stringify({ id, time, account: 'paper-mainnet', symbol: 'BTC-USD',
            source: 'paper', quantity: .01, side, settlement: { version: 2, quantityAtoms: '1000000', effect: side === 'buy' ? 'open' : 'reduce' } }));
        }
      })();
    } finally { db.close(); }
    const { response } = portfolioExecutionPreview(file, sha256(readFileSync(file)), 2, 1, t2);
    expect(response.recommendation).toBeNull();
    expect(response.missing).toContainEqual({ field: 'ledgerPositionAtoms', reason: 'ledger-window-exceeds-256-fills' });
  });
});
