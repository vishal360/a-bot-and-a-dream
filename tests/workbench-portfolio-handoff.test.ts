import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { canonicalHash, sha256 } from '../research/workbench/src/ids';
import { portfolioExecutionPreview } from '../scripts/workbench-portfolio-preview';

import { ResearchTrials } from '../src/research-trials';
import { publishWorkbenchBtcDevelopment } from '../src/workbench-btc-evidence';
import { recordBtcDevelopmentReview } from '../src/workbench-btc-review';
import { seedWorkbenchBtcEvidence } from './fixtures/workbench-btc-evidence';

const strategy = 'a'.repeat(64);
const submission = '2026-01-01T00:00:00.000Z', fill = '2026-01-01T00:00:01.000Z', cutoff = '2026-01-01T00:00:02.000Z';
const order = '11111111-1111-4111-8111-111111111111';

async function withSnapshot(check: (dir: string, file: string) => void | Promise<void>) {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'portfolio-handoff-'));
  const file = join(dir, 'fixture.sqlite');
  try {
    const db = new Database(file);
    try {
      db.exec(`CREATE TABLE decision_history(id INTEGER PRIMARY KEY, time TEXT, bot_id TEXT, strategy_id TEXT, strategy_hash TEXT,
        symbol TEXT, decision TEXT, side TEXT, quantity REAL, price REAL, order_id TEXT, inputs TEXT);
        CREATE TABLE fills(account TEXT,id TEXT,time TEXT,payload TEXT);`);
      const add = db.query("INSERT INTO decision_history VALUES (?,?,'fleet-case','fixture',?,'BTC',?,?,?,?,?,?)");
      add.run(1, submission, strategy, 'submit', 'buy', .01, 50000, order,
        JSON.stringify({ evidenceVersion: 1, stage: 'paper-submission', bestAsk: 50000, bookReceivedAt: submission }));
      add.run(2, cutoff, strategy, 'hold', null, null, null, null,
        JSON.stringify({ evidenceVersion: 1, stage: 'strategy-proposal', positionQuantity: .01 }));
      db.query("INSERT INTO fills VALUES ('paper-mainnet',?,?,?)").run(order, fill, JSON.stringify({
        time: fill, id: order, account: 'paper-mainnet', botId: 'fleet-case', symbol: 'BTC-USD', side: 'buy',
        multiplier: 1, quantity: .01, source: 'paper',
        settlement: { version: 2, effect: 'open', quantityAtoms: '1000000', quoteMicros: '501000000', feeMicros: '2500' },
      }));
    } finally { db.close(); }
    await check(dir, file);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function inputs(file: string, asOf = cutoff) {
  const snapshotSha = sha256(readFileSync(file));
  const preview = portfolioExecutionPreview(file, snapshotSha, 2, 1, asOf);
  return [file, snapshotSha, '2', '1', asOf, strategy, preview.responseSha256];
}
function cli(...args: string[]) {
  return Bun.spawnSync([process.execPath, 'scripts/workbench-portfolio-handoff.ts', ...args]);
}
function success(...args: string[]) {
  const result = cli(...args);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return JSON.parse(result.stdout.toString());
}

test('pin, immutable save and exact offline reconstruction from a version-matched snapshot', () => withSnapshot((dir, file) => {
  const args = inputs(file), output = join(dir, 'note.json');
  const { record, handoffSha256 } = success('pin', ...args);
  expect(readdirSync(dir)).toEqual(['fixture.sqlite']);
  expect(record).toMatchObject({ schema: 'algory-portfolio-adviser-handoff-v1', strategySha256: strategy,
    packet: { snapshotSha256: args[1], costCap: { maximumCalls: 0 } },
    response: { packetSha256: canonicalHash(record.packet), authority: { ordersAuthorized: false, paperAuthorized: false } },
    responseSha256: args[6] });
  expect(record.response.recommendation.citations).toContain('fleet-decision:1:strategyHash');
  const persistence = [...args, output, handoffSha256];
  expect(cli('replay', ...persistence).exitCode).toBe(2);
  expect(success('save', ...persistence).status).toBe('saved');
  const bytes = readFileSync(output), before = statSync(output, { bigint: true });
  expect(sha256(bytes)).toBe(handoffSha256);
  expect(JSON.parse(bytes.toString())).toEqual(record);
  expect(success('save', ...persistence).status).toBe('already-saved');
  expect(success('replay', ...persistence)).toEqual({ status: 'replayed', handoffSha256, record });
  expect(statSync(output, { bigint: true }).mtimeNs).toBe(before.mtimeNs);
  expect(sha256(readFileSync(file))).toBe(args[1]);
  writeFileSync(output, Buffer.from(bytes.toString().replace(strategy, 'b'.repeat(64))));
  const altered = readFileSync(output);
  for (const action of ['save', 'replay']) expect(cli(action, ...persistence).exitCode).toBe(2);
  expect(readFileSync(output)).toEqual(altered);
  expect(readdirSync(dir).sort()).toEqual(['fixture.sqlite', 'note.json']);
}));

test('refuses changed pins, mismatched strategy versions and blocked previews before publishing', () => withSnapshot((dir, file) => {
  const args = inputs(file), output = join(dir, 'note.json');
  const { handoffSha256 } = success('pin', ...args);
  const persistence = [...args, output, handoffSha256];
  for (const [index, message] of [[1, 'Snapshot'], [5, 'strategy'], [6, 'response digest'], [8, 'handoff']] as const) {
    const changed = [...persistence];
    changed[index] = 'b'.repeat(64);
    const result = cli('save', ...changed);
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain(message);
  }
  const blocked = cli('save', ...inputs(file, submission), output, handoffSha256);
  expect(blocked.exitCode).toBe(2);
  expect(blocked.stderr.toString()).toContain('blocked');
  const db = new Database(file);
  try { db.query('UPDATE decision_history SET strategy_hash=? WHERE id=1').run('b'.repeat(64)); }
  finally { db.close(); }
  persistence[1] = sha256(readFileSync(file));
  const different = cli('save', ...persistence);
  expect(different.exitCode).toBe(2);
  expect(different.stderr.toString()).toContain('strategy');
  expect(readdirSync(dir)).toEqual(['fixture.sqlite']);
}));

test('Adviser CLI requires one causal submission and settlement per attributed order', () => withSnapshot((dir, file) => {
  const output = join(dir, 'note.json');
  const db = new Database(file);
  try {
    const add = db.query(`INSERT INTO decision_history(id,time,bot_id,strategy_id,strategy_hash,symbol,decision,order_id)
      VALUES (?,?,'fleet-case','fixture',?,'BTC',?,?)`);
    // A normal linked outcome and a later submission are outside the set of causal submission claims.
    add.run(3, fill, strategy, 'fill', order);
    add.run(4, '2026-01-01T00:00:03.000Z', 'b'.repeat(64), 'submit', order);
  } finally { db.close(); }
  const args = inputs(file);
  const { handoffSha256 } = success('pin', ...args);
  expect(success('save', ...args, output, handoffSha256).status).toBe('saved');
  const bytes = readFileSync(output);
  function refuse(sql: string, message: string) {
    const snapshot = new Database(file);
    try { snapshot.exec(sql); } finally { snapshot.close(); }
    const result = cli('save', file, sha256(readFileSync(file)), ...args.slice(2), output, handoffSha256);
    expect(result.exitCode).toBe(2);
    expect(result.stdout.toString()).toBe('');
    expect(result.stderr.toString()).toContain(message);
    expect(readFileSync(output)).toEqual(bytes);
  }
  refuse(`UPDATE decision_history SET time='${submission}' WHERE id=4`, 'Ambiguous Paper submission');
  // Even matching total account exposure cannot pick one of two purported fills.
  refuse(`DELETE FROM decision_history WHERE id=4;
    INSERT INTO fills SELECT * FROM fills;
    UPDATE decision_history SET inputs=json_set(inputs,'$.positionQuantity',0.02) WHERE id=2`, 'Ambiguous Paper settlement');
}));

test('concurrent saves publish one complete record at the chosen destination', () => withSnapshot(async (dir, file) => {
  const args = inputs(file), output = join(dir, 'note.json');
  const { handoffSha256 } = success('pin', ...args);
  const command = [process.execPath, 'scripts/workbench-portfolio-handoff.ts', 'save', ...args, output, handoffSha256];
  const statuses = await Promise.all(Array.from({ length: 4 }, async () => {
    const child = Bun.spawn(command, { stdout: 'pipe', stderr: 'pipe' });
    if (await child.exited !== 0) throw new Error(await new Response(child.stderr).text());
    return (await new Response(child.stdout).json()).status;
  }));
  expect(statuses.sort()).toEqual(['already-saved', 'already-saved', 'already-saved', 'saved']);
  expect(sha256(readFileSync(output))).toBe(handoffSha256);
  expect(readdirSync(dir).sort()).toEqual(['fixture.sqlite', 'note.json']);
}));

test('reviewed development handoff checks both recorded strategy identities and reconstructs pinned review decisions', () => withSnapshot((dir, file) => {
  const f = seedWorkbenchBtcEvidence(dir);
  publishWorkbenchBtcDevelopment(f.registryPath, f.catalog, f.directory, f.trialId);
  const registry = new ResearchTrials(f.registryPath, { readonly: true });
  const candidateId = 'btc-hourly-trend-breadth-v1', asOf = registry.get(f.trialId).terminal!.recordedAt;
  let receipt: string;
  try {
    receipt = recordBtcDevelopmentReview(f.catalog, registry, { trialId: f.trialId, reportSha256: f.reportSha256, asOf }).receiptSha256;
  } finally { registry.close(); }
  const paper = new Database(file);
  try { paper.query('UPDATE decision_history SET strategy_id=?').run(candidateId); }
  finally { paper.close(); }
  const scope = ['--development-review', f.trialId, f.reportSha256, 'deterministic', receipt, candidateId];
  const run = (...args: string[]) => Bun.spawnSync([process.execPath, resolve('scripts/workbench-portfolio-handoff.ts'), ...args],
    { cwd: dir, env: { ...process.env, ALGORY_RESEARCH_TRIALS_DB: f.registryPath } });
  const args = inputs(file, asOf), target = join(dir, 'reviewed.json');
  const pin = run('pin', ...args, ...scope);
  expect(pin.exitCode, pin.stderr.toString()).toBe(0);
  const { record, handoffSha256 } = JSON.parse(pin.stdout.toString());
  expect(record.schema).toBe('algory-portfolio-adviser-handoff-v2');
  expect(record.retrospectiveDevelopment.packet).toMatchObject({ receiptSha256: receipt, strategySha256: strategy, candidateId,
    decisions: [5, 10].map(costBps => ({ costBps, candidate: candidateId, reason: 'cash-floor' })) });
  expect(record.retrospectiveDevelopment.response).toMatchObject({ disposition: 'parked', authority: { paperAuthorized: false, ordersAuthorized: false } });
  expect(run('save', ...args, target, handoffSha256, ...scope).exitCode).toBe(0);
  const bytes = readFileSync(target);
  expect(sha256(bytes)).toBe(handoffSha256);
  expect(run('replay', ...args, target, handoffSha256, ...scope).exitCode).toBe(0);
  function refuses(args: string[], message: string) {
    const result = run(...args);
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain(message);
    expect(result.stdout.toString()).toBe('');
  }
  refuses(['pin', ...inputs(file), ...scope], 'later than the handoff cutoff');
  refuses(['pin', ...args, ...scope.slice(0, -1), 'btc-hourly-failed-auction-v1'], 'Fleet strategy');
  refuses(['replay', ...args, target, handoffSha256, ...scope.slice(0, -2), 'd'.repeat(64), candidateId], 'receipt');
  const changed = new Database(file);
  try { changed.query('UPDATE decision_history SET strategy_hash=?').run('c'.repeat(64)); }
  finally { changed.close(); }
  const mismatched = inputs(file, asOf);
  mismatched[5] = 'c'.repeat(64);
  refuses(['save', ...mismatched, target, handoffSha256, ...scope], 'Reviewed candidate strategy hash');
  expect(readFileSync(target)).toEqual(bytes);
}));
