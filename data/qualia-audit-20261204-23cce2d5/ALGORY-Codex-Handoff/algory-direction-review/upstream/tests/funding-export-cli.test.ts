import { test, expect } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { replayFundingDigest, validateFundingHistory } from '../src/replay-funding';
const script = resolve('scripts/fetch-replay-funding.ts');
test('public funding exporter help and invalid arguments are offline and bounded', () => {
  const run = (args: string[]) => Bun.spawnSync([process.execPath, script, ...args], { stdout: 'pipe', stderr: 'pipe' });
  const help = run(['--help']);
  expect(help.exitCode).toBe(0);
  expect(help.stdout.toString()).toContain('Public mainnet funding history only');
  expect(help.stdout.toString()).toContain('--market-id 1 --symbol BTC');
  expect(run(['--auth', 'secret']).exitCode).not.toBe(0);
  expect(run(['--market-id', '-1', '--symbol', 'BTC', '--from', '0', '--to', '1', '--out', 'unused.json']).exitCode).not.toBe(0);
  expect(run(['--market-id', '0', '--symbol', 'BTC', '--from', '0', '--to', '999999999', '--out', 'unused.json']).exitCode).not.toBe(0);
});

// Offline: a test-only preload replaces fetch in the child with a fake public endpoint whose
// start_timestamp/end_timestamp are EXCLUSIVE, as observed on mainnet. No network is used.
const HOUR = 3600, T0 = Date.parse('2026-01-01T00:00:00Z') / 1000;
function exporter(args: { from: number; to: number; hours: number[]; omit?: number[]; oversize?: boolean; bundle?: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), 'funding-export-')), log = join(dir, 'fetch.jsonl'), out = join(dir, 'btc.json'), stub = join(dir, 'stub.ts');
  writeFileSync(stub, `import { appendFileSync } from 'node:fs';
    const fixture = ${JSON.stringify({ hours: args.hours, omit: args.omit ?? [], oversize: args.oversize === true })};
    globalThis.fetch = (async (input: any, init: any) => {
      const url = new URL(String(input));
      appendFileSync(${JSON.stringify(log)}, JSON.stringify({ url: url.toString(), method: init?.method ?? null, redirect: init?.redirect ?? null }) + '\\n');
      const start = Number(url.searchParams.get('start_timestamp')), end = Number(url.searchParams.get('end_timestamp'));
      const fundings = fixture.hours.filter(t => t > start && t < end && !fixture.omit.includes(t)).map(t => ({ timestamp: t, value: '0.5', rate: '0.0001', direction: 'long' }));
      const body = JSON.stringify({ code: 200, resolution: '1h', fundings }) + (fixture.oversize ? ' '.repeat(2 * 1024 * 1024) : '');
      return new Response(body, { status: 200 });
    }) as typeof fetch;`);
  const launch = (argv: string[]) => Bun.spawnSync([process.execPath, '--preload', stub, script, ...argv], { stdout: 'pipe', stderr: 'pipe' });
  try {
    const run = launch(['--market-id', '1', '--symbol', 'BTC', '--from', String(args.from), '--to', String(args.to), args.bundle ? '--bundle' : '--out', out]);
    const historyPath = args.bundle ? join(out, 'history.json') : out;
    const history = existsSync(historyPath) ? JSON.parse(readFileSync(historyPath, 'utf8')) : null;
    let bundleCheck;
    if (run.success && args.bundle) {
      const { manifestSha256 } = JSON.parse(run.stdout.toString());
      const verify = (sha256 = manifestSha256) => launch(['--verify-bundle', out, '--expect-manifest-sha256', sha256]);
      const good = verify();
      const wrongManifest = verify('0'.repeat(64));
      const responsePath = join(out, 'response.json'), response = readFileSync(responsePath);
      writeFileSync(responsePath, Buffer.concat([response, Buffer.from('\n')]));
      const changedResponse = verify();
      writeFileSync(responsePath, response);
      writeFileSync(historyPath, `${JSON.stringify(history)}\n`);
      const changedHistory = verify();
      bundleCheck = { good: good.success ? JSON.parse(good.stdout.toString()) : good.stderr.toString(),
        wrongManifest: wrongManifest.stderr.toString(), changedResponse: changedResponse.stderr.toString(), changedHistory: changedHistory.stderr.toString() };
    }
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    return { exitCode: run.exitCode, stderr: run.stderr.toString(), calls, history, bundleCheck };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const hours = (first: number, last: number) => Array.from({ length: (last - first) / HOUR + 1 }, (_, i) => first + i * HOUR);
const venue = hours(T0 - 6 * HOUR, T0 + 12 * HOUR); // the fake venue's full history

test('sealed public funding bundle verifies offline and refuses changes to its independent anchor or either file', () => {
  const result = exporter({ from: T0, to: T0 + 5 * HOUR, hours: venue, bundle: true });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.calls).toHaveLength(1);
  expect(result.bundleCheck?.good).toMatchObject({ status: 'verified-public-funding-bundle', rows: 6, settlementVerified: false });
  expect(result.bundleCheck?.wrongManifest).toContain('pinned digest');
  expect(result.bundleCheck?.changedResponse).toContain('response differs');
  expect(result.bundleCheck?.changedHistory).toContain('do not reproduce');
});

test('exporter pads exclusive upstream bounds one hour each side and keeps only the requested inclusive window', () => {
  const r = exporter({ from: T0, to: T0 + 5 * HOUR, hours: venue });
  expect(r.exitCode, r.stderr).toBe(0);
  expect(r.calls).toHaveLength(1); // single GET, no retries
  expect(r.calls[0]).toMatchObject({ method: 'GET', redirect: 'error' });
  const url = new URL(r.calls[0].url);
  expect(url.origin + url.pathname).toBe('https://mainnet.zklighter.elliot.ai/api/v1/fundings');
  expect(Object.fromEntries(url.searchParams)).toEqual({ market_id: '1', resolution: '1h', start_timestamp: String(T0 - HOUR), end_timestamp: String(T0 + 6 * HOUR), count_back: '0' });
  expect(r.history.source).toBe(r.calls[0].url); // the actual padded URL, not the requested window
  expect(r.history.rows.map((row: any) => row.timestamp)).toEqual(hours(T0, T0 + 5 * HOUR)); // padding rows 23:00/06:00 never returned; nothing outside from..to kept
  expect(r.history.from).toBe(T0); expect(r.history.to).toBe(T0 + 5 * HOUR);
  const { sourceDigest, ...payload } = r.history;
  expect(replayFundingDigest(payload)).toBe(sourceDigest);
  expect(() => validateFundingHistory(r.history, { market_id: 1, symbol: 'BTC' }, T0, T0 + 5 * HOUR)).not.toThrow();
  // Unaligned inclusive bounds: required hours 01..04, query 00:00 -> 05:00 exclusive.
  const u = exporter({ from: T0 + 1800, to: T0 + 4 * HOUR + 1800, hours: venue });
  expect(u.exitCode, u.stderr).toBe(0);
  expect(new URL(u.calls[0].url).searchParams.get('start_timestamp')).toBe(String(T0));
  expect(new URL(u.calls[0].url).searchParams.get('end_timestamp')).toBe(String(T0 + 5 * HOUR));
  expect(u.history.rows.map((row: any) => row.timestamp)).toEqual(hours(T0 + HOUR, T0 + 4 * HOUR));
});

test('a genuinely missing hour, an epoch-clamped boundary or an oversize body is still refused with no output', () => {
  const missing = exporter({ from: T0, to: T0 + 5 * HOUR, hours: venue, omit: [T0 + 2 * HOUR] });
  expect(missing.exitCode).not.toBe(0); expect(missing.stderr).toContain('Missing funding hours'); expect(missing.history).toBeNull();
  expect(missing.calls).toHaveLength(1);
  const boundary = exporter({ from: T0, to: T0 + 5 * HOUR, hours: venue, omit: [T0 + 5 * HOUR] });
  expect(boundary.exitCode).not.toBe(0); expect(boundary.stderr).toContain('Missing funding hours'); expect(boundary.history).toBeNull();
  // Near the epoch the padded start clamps to 0; an exclusive endpoint cannot return hour 0, so it fails closed.
  const epoch = exporter({ from: 0, to: 2 * HOUR, hours: [0, HOUR, 2 * HOUR, 3 * HOUR] });
  expect(new URL(epoch.calls[0].url).searchParams.get('start_timestamp')).toBe('0');
  expect(new URL(epoch.calls[0].url).searchParams.get('end_timestamp')).toBe(String(3 * HOUR));
  expect(epoch.exitCode).not.toBe(0); expect(epoch.stderr).toContain('Missing funding hours'); expect(epoch.history).toBeNull();
  const big = exporter({ from: T0, to: T0 + 5 * HOUR, hours: venue, oversize: true });
  expect(big.exitCode).not.toBe(0); expect(big.stderr).toContain('exceeds 2MiB'); expect(big.history).toBeNull();
});
