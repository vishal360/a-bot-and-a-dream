import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describePublicFundingBundle } from '../src/lighter-funding-bundle';
import { verifyLighterBtcFundingContinuity } from '../src/lighter-funding-continuity';

const hour = 3600, from = 1796374800;
const request = { from, to: from + 2 * hour, asOf: from + 5 * hour };
const bundle = (start: number, values: string[], observedAt: number, direction = 'long', marketId = 1) => {
  const response = Buffer.from(JSON.stringify({ code: 200, resolution: '1h', fundings: values.map((value, index) => (
    { timestamp: start + index * hour, value, rate: '0.0001', direction })) }));
  const source = describePublicFundingBundle({ marketId, symbol: 'BTC', from: start, to: start + (values.length - 1) * hour }, observedAt, response);
  return { ...source, response };
};
const first = bundle(from, ['0', '0.10'], from + 2 * hour);
const second = bundle(from + hour, ['0.10000000', '1.01'], from + 4 * hour);

test('BTC funding continuity is deterministic, exact and records every overlapping observation', () => {
  const result = verifyLighterBtcFundingContinuity([second, first], request);
  expect(result).toEqual(verifyLighterBtcFundingContinuity([first, second], request));
  expect(result).toMatchObject({ marketId: 1, totalHours: 3, repeatedlyObservedHours: 1,
    authority: { authenticatedSettlement: false, finalityVerified: false, ordersAuthorized: false } });
  expect(result.rows.map(row => row.valueE8)).toEqual(['0', '10000000', '101000000']);
  expect(result.rows[1].observations).toEqual([
    { observedAt: first.manifest.observedAt, manifestSha256: first.manifestSha256 },
    { observedAt: second.manifest.observedAt, manifestSha256: second.manifestSha256 },
  ]);
});

test('missing, contradictory, duplicate, post-cutoff and wrong-market records fail closed', () => {
  const check = (sources: Parameters<typeof verifyLighterBtcFundingContinuity>[0], scope = request) =>
    verifyLighterBtcFundingContinuity(sources, scope);
  expect(() => check([first])).toThrow(`Missing public funding boundary ${request.to}`);
  expect(() => check([first, bundle(from + hour, ['0.10000001', '1.01'], from + 4 * hour)])).toThrow('Conflicting public funding');
  expect(() => check([first, bundle(from + hour, ['0.10', '1.01'], from + 4 * hour, 'short')])).toThrow('Conflicting public funding');
  expect(() => check([first, bundle(from + hour, ['0.10', '1.01'], from + 4 * hour, 'long', 2)])).toThrow('market 1');
  expect(() => check([first, second, first])).toThrow('Duplicate funding bundle');
  expect(() => check([first, second], { ...request, asOf: from + 3 * hour })).toThrow('after the cutoff');
  expect(() => check([first, second], { ...request, from: from + 1 })).toThrow('aligned inclusive BTC hours');
  expect(() => check([first, second], { ...request, asOf: request.to + hour - 1 })).toThrow('one hour after');
});

test('continuity CLI rebuilds pinned sources, publishes exclusively and withholds output for changed bytes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'btc-funding-continuity-'));
  try {
    const paths = [first, second].flatMap((source, index) => {
      const folder = join(dir, `source-${index}`);
      mkdirSync(folder);
      writeFileSync(join(folder, 'manifest.json'), source.manifestBytes);
      writeFileSync(join(folder, 'response.json'), source.response);
      writeFileSync(join(folder, 'history.json'), source.historyBytes);
      return [folder, source.manifestSha256];
    });
    const run = (output: string, inputs = paths) => Bun.spawnSync([process.execPath,
      resolve('scripts/verify-lighter-funding-continuity.ts'), String(request.from), String(request.to), String(request.asOf),
      output, ...inputs], { stdout: 'pipe', stderr: 'pipe' });
    const report = join(dir, 'report.json'), missing = join(dir, 'missing.json');
    const good = run(report);
    expect(good.exitCode, good.stderr.toString()).toBe(0);
    const bytes = readFileSync(report);
    expect(JSON.parse(good.stdout.toString())).toMatchObject({ reportSha256: createHash('sha256').update(bytes).digest('hex'), totalHours: 3 });
    expect(run(report).exitCode).toBe(2);
    expect(readFileSync(report)).toEqual(bytes);
    expect(run(missing, [paths[0], '0'.repeat(64), ...paths.slice(2)]).stderr.toString()).toContain('pinned digest');
    appendFileSync(join(paths[0], 'response.json'), '\n');
    expect(run(missing).stderr.toString()).toContain('response differs');
    expect(existsSync(missing)).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
