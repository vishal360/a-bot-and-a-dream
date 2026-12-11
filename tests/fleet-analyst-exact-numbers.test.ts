import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { dispatchFleetAnalyst, fleetAnalystFixture, verifyFleetAnalystDispatch } from '../scripts/fleet-analyst-benchmark';
import { fleetAnalystBaseline } from '../src/fleet-analyst-benchmark';
import { DecisionJournal } from '../src/journal';
import { sha256Hex, strictJsonParse } from '../src/paper-release-manifest';
import { Store } from '../src/store';

const fixture = fleetAnalystFixture(), baseline = fleetAnalystBaseline(fixture);
const packet = JSON.stringify(fixture), answers = JSON.stringify(baseline);
const temp = () => mkdtempSync(join(realpathSync.native(tmpdir()), 'fleet-exact-'));
const pin = (text: string) => {
  const bytes = Buffer.from(text);
  return { bytes, sha256: sha256Hex(bytes) };
};
const cli = (...args: string[]) => Bun.spawnSync([process.execPath, resolve('scripts/fleet-analyst-benchmark.ts'), ...args],
  { stdout: 'pipe', stderr: 'pipe' });
const lossyMark = (text: string) => text.replace('"value":90000.8,', '"value":90000.800000000001,');

test('exact decimals are opt-in and compare decimal values rather than token spellings', () => {
  const parse = (text: string) => strictJsonParse(Buffer.from(text), undefined, { exactNumbers: true });
  expect(strictJsonParse(Buffer.from('1e-400'))).toBe(0);
  for (const token of ['1e-400', '-1e-9999', '1e309', '9007199254740993', '90000.800000000001']) {
    expect(() => parse(token)).toThrow('round-trip exactly');
  }
  expect(parse('[0e400,1.2300E+02,-0.000012700,5e-324,"1e-400"]')).toEqual([0, 123, -0.0000127, 5e-324, '1e-400']);
});

test('grade checks both independently pinned files before their decimal tokens are rounded', () => {
  const root = temp();
  try {
    const grade = (packetText: string, answerText: string) => {
      const files = [packetText, answerText].flatMap((text, i) => {
        const path = join(root, i + '.json');
        writeFileSync(path, text);
        return [path, pin(text).sha256];
      });
      return cli('grade', ...files);
    };
    for (const [p, a] of [[lossyMark(packet), answers], [packet, lossyMark(answers)],
      [packet, answers.replace('"value":0,', '"value":1e-400,')]]) {
      const result = grade(p, a);
      expect(result.stderr.toString()).toContain('round-trip exactly');
      expect(result.exitCode).toBe(2);
    }
    const good = grade(packet.replace('90000.8', '900008e-1'), answers.replace('90000.8', '90000.8000'));
    expect(good.exitCode, good.stderr.toString()).toBe(0);
    expect(JSON.parse(good.stdout.toString()).qualityPass).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('prepare-snapshot rejects rounded journal inputs before publishing evidence', () => {
  const root = temp(), snapshot = join(root, 'frozen.sqlite'), out = join(root, 'packet');
  try {
    const store = new Store(join(root, 'source.sqlite'));
    try {
      new DecisionJournal(store, 100, null).record({ botId: 'btc', strategyId: 'test', decision: 'hold', symbol: 'BTC',
        time: '2026-12-05T08:00:00.000Z' });
      store.db.run('UPDATE decision_history SET inputs = ? WHERE id = 1', ['{"evidenceVersion":1,"samples":1e-400}']);
      store.db.run('VACUUM INTO ?', [snapshot]);
    } finally { store.db.close(); }
    const result = cli('prepare-snapshot', snapshot, sha256Hex(readFileSync(snapshot)), out, '1');
    expect(result.stderr.toString()).toContain('round-trip exactly');
    expect(result.exitCode).toBe(2);
    expect(existsSync(out)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('dispatch and verification check packet and provider answer decimals while preserving known model cost', async () => {
  const root = temp(), model = 'gemini-fixture-v1', now = '2026-12-05T08:00:00.000Z';
  try {
    const costPlan = pin(JSON.stringify({ schema: 'algory-fleet-analyst-cost-plan-v1', packetSha256: baseline.packetSha256,
      model, from: now, to: '2026-12-05T09:00:00.000Z', maximumCostMicros: '200' }));
    const rateCard = pin(JSON.stringify({ schema: 'algory-fleet-analyst-gemini-rate-v1', costPlanSha256: costPlan.sha256,
      model, responseModelVersion: model, inputMicrosPerMillion: 1000000, cachedMicrosPerMillion: 500000, outputMicrosPerMillion: 2000000 }));
    const input = { root, packet: pin(packet), costPlan, rateCard, apiKey: 'private-fixture-key' };
    const badPacket = { ...input, packet: pin(lossyMark(packet)) };
    const body = (text: string) => ({ modelVersion: model, responseId: 'mock-response', candidates: [{ finishReason: 'STOP',
      content: { role: 'model', parts: [{ text }] } }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, totalTokenCount: 110 } });
    let calls = 0;
    const badTransport = async () => { calls++; return Response.json(body(lossyMark(answers))); };
    await expect(dispatchFleetAnalyst(badPacket, badTransport, () => now)).rejects.toThrow('round-trip exactly');
    expect(calls).toBe(0);
    const bad = await dispatchFleetAnalyst(input, badTransport, () => now);
    expect(calls).toBe(1);
    expect(bad).toMatchObject({ state: 'unverified-response', predictionsFileSha256: null, costMicros: '120' });
    expect(existsSync(join(bad.directory, 'predictions.json'))).toBe(false);

    const replay = { ...input, root: join(root, 'replay') };
    const good = await dispatchFleetAnalyst(replay, async () => Response.json(body(answers)), () => now);
    expect(good.state).toBe('captured');
    expect(() => verifyFleetAnalystDispatch({ ...replay, packet: badPacket.packet, receiptSha256: good.receiptFileSha256 })).toThrow('round-trip exactly');
    // Re-pin an otherwise consistent capture. Its normalized predictions would be identical after a lossy parse.
    const badBytes = pin(JSON.stringify(body(lossyMark(answers))));
    writeFileSync(join(good.directory, 'response.json'), badBytes.bytes);
    const receiptPath = join(good.directory, 'receipt.json');
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
    receipt.rawResponseSha256 = badBytes.sha256;
    const updated = pin(JSON.stringify(receipt));
    writeFileSync(receiptPath, updated.bytes);
    expect(() => verifyFleetAnalystDispatch({ ...replay, receiptSha256: updated.sha256 })).toThrow('round-trip exactly');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
