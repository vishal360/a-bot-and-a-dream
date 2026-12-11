/** Read-only BTC public feed diagnostic (docs/LIGHTER_FEED_DIAGNOSTIC.md).
 *
 *  Usage:
 *    bun run scripts/diagnose-lighter-feed.ts [--seconds 65] [--out <new report.json>]
 *
 *  One connection to the fixed public read-only stream, three fixed BTC subscriptions,
 *  ping/pong, no retries. Prints the JSON report to stdout; with --out it is also written
 *  to a NEW file (never overwritten). Exit 0 = complete observation (planned duration ran and
 *  every expected channel delivered BTC frames), 1 = incomplete (report still printed),
 *  2 = usage/output error before connecting. */
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { assertSafePath } from '../src/path-safety';
import { lighterStreamUrl } from '../src/lighter-stream';
import { FeedDiagnostic } from '../src/lighter-feed-diagnostic';

const usage = 'Usage: bun run scripts/diagnose-lighter-feed.ts [--seconds 10..900] [--out <new report.json>]';
export function parseArgs(argv: string[]): { seconds: number; out: string | null } | string {
  const options: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i], value = argv[i + 1];
    if (!['--seconds', '--out'].includes(key) || value === undefined || value.startsWith('--') || options[key]) return usage;
    options[key] = value;
  }
  const seconds = options['--seconds'] === undefined ? 65 : Number(options['--seconds']);
  if (!Number.isInteger(seconds) || seconds < 10 || seconds > 900) return usage;
  const out = options['--out'] ? resolve(options['--out']) : null;
  if (out) {
    if (existsSync(out)) return 'Report destination already exists; refusing overwrite';
    if (!existsSync(dirname(out)) || !statSync(dirname(out)).isDirectory()) return 'Report destination directory does not exist';
    try { assertSafePath(out); } catch { return 'Report destination path is unsafe'; }
  }
  return { seconds, out };
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (typeof args === 'string') { console.error(args); return 2; }
  const socket = new WebSocket(lighterStreamUrl);
  const clock = () => ({ wall: Date.now(), mono: performance.now() });
  const diagnostic = new FeedDiagnostic(clock, socket, args.seconds * 1000);
  socket.onopen = () => diagnostic.open();
  socket.onmessage = event => diagnostic.message(event.data);
  socket.onerror = () => diagnostic.closed('socket error');
  socket.onclose = () => diagnostic.closed('socket closed');
  while (!diagnostic.done) { await Bun.sleep(1000); diagnostic.tick(); }
  const report = diagnostic.report(), json = JSON.stringify(report, null, 2) + '\n';
  if (args.out) writeFileSync(args.out, json, { flag: 'wx' });
  process.stdout.write(json);
  if (report.missingChannels.length) console.error(`Missing expected channels: ${report.missingChannels.join(', ')}`);
  return report.observationComplete ? 0 : 1;
}
if (import.meta.main) process.exitCode = await main();
