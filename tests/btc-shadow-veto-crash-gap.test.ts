import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readShadowModelCosts } from '../scripts/btc-shadow-model-costs';
import { replayBtcShadowVetoConsumptionFixture as replay, type FixturePin } from '../src/btc-shadow-veto-consumption-fixture';
import { canonicalBytes, sha256Hex } from '../src/paper-release-manifest';

function refused(run: () => unknown, reason: RegExp) {
  try { run(); } catch (error) {
    const message = (error as Error).message;
    expect(message).toMatch(reason);
    return message;
  }
  throw new Error('Unexpectedly accepted decision evidence');
}

function restart(root: string, mode: 'interrupted' | 'completed') {
  const dir = join(root, mode);
  const child = spawnSync(process.execPath, [join(import.meta.dir, 'fixtures/btc-shadow-veto-crash-worker.ts'), dir, mode],
    { encoding: 'utf8', timeout: 10000 });
  if (child.error) throw child.error;
  expect(child.stderr.trim()).toBe('');
  const lines = child.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  const [ready, publication] = lines;
  expect(ready.stage).toBe('usage-committed-before-decision-write');
  if (mode === 'interrupted') {
    expect(child.signal === 'SIGKILL' || (process.platform === 'win32' && child.status !== null && child.status !== 0)).toBe(true);
    expect(lines).toHaveLength(1);
  } else {
    expect(child.status).toBe(0);
    expect(lines).toHaveLength(2);
  }

  const readPin = (name: string, sha256: string): FixturePin => ({ bytes: readFileSync(join(dir, name)), sha256 });
  const evidence = { pair: readPin('pair.json', ready.pairSha256), transport: readPin('transport.json', ready.transportSha256),
    response: readPin('response.bin', ready.responseSha256) };
  for (const pin of Object.values(evidence)) expect(sha256Hex(pin.bytes)).toBe(pin.sha256);
  const path = join(dir, 'usage.sqlite');
  const snapshot = sha256Hex(readFileSync(path));
  const cost = () => readShadowModelCosts(path, snapshot, 'shadow-crash-fixture', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:01.000Z');
  const usageReceipt = cost();
  expect(usageReceipt.attempts).toHaveLength(1);
  expect(usageReceipt).toMatchObject({ costMicros: '7', unpriced: 0, billedCostVerified: false,
    attempts: [{ id: ready.reservationId, outcome: 'response', estimatedMicros: 7 }] });
  const base = { ready, termination: { code: child.status, signal: child.signal }, usageReceipt };
  const file = lstatSync(join(dir, 'decision.json'), { throwIfNoEntry: false });
  if (mode === 'interrupted') {
    expect(file).toBeUndefined();
    const decisionRefusal = refused(() => replay(evidence, null), /No persisted fixture decision/);
    const bytes = canonicalBytes(usageReceipt);
    const chargeAsDecisionRefusal = refused(() => replay(evidence, { bytes, sha256: sha256Hex(bytes) }), /decision identity mismatch/);
    expect(cost()).toEqual(usageReceipt); // Recovery did not re-dispatch or drop the charged attempt.
    return { ...base, decisionSha256: null, consumption: 'unknown', decisionRefusal, chargeAsDecisionRefusal };
  }
  expect(file?.isFile()).toBe(true);
  const recorded = readPin('decision.json', publication.decisionSha256);
  expect(replay(evidence, recorded)).toMatchObject({ reservationId: ready.reservationId, effectiveAction: 'block',
    consumedResponseSha256: ready.responseSha256, modelRecordedAt: '2026-01-01T00:00:00.999Z' });
  return { ...base, decisionSha256: recorded.sha256, consumption: 'verified-block' };
}

test('process death after priced usage preserves the charge but cannot establish response consumption', () => {
  const output = process.env.ALGORY_SHADOW_CRASH_GAP_DIR;
  const root = output ? resolve(output) : mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-shadow-crash-'));
  if (output) mkdirSync(root); // Exclusive: never modify evidence from a previous run.
  try {
    const interrupted = restart(root, 'interrupted'), completed = restart(root, 'completed');
    expect(interrupted.ready.pairSha256).toBe(completed.ready.pairSha256);
    expect(interrupted.ready.responseSha256).toBe(completed.ready.responseSha256);
    expect(interrupted.ready.reservationId).not.toBe(completed.ready.reservationId);
    if (output) writeFileSync(join(root, 'evidence.json'), JSON.stringify({
      schema: 'btc-shadow-veto-crash-gap-v1', fixtureOnly: true, interrupted, completed,
    }, null, 2) + '\n', { flag: 'wx' });
  } finally { if (!output) rmSync(root, { recursive: true, force: true }); }
}, 30000);
