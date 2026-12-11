/** Cross-check each selected snapshot against the terminal IOC matcher. */
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import { units } from '../src/paper-math';
import { assertSafePath } from '../src/path-safety';
import { readPinnedIocArtifact as checked, verifyAuditFill, type AuditFill, type AuditLevel } from './lighter-ioc-audit-math';

type Marker = [line: number, publication: number, receipt: number];
type Fill = AuditFill & { requested: string };
type Decision = { timeUs: number; reference: Marker | null; scenarios: { delayMs: number; quote: Marker | null; fills: Fill[] }[] };
type Report = { schema: string; snapshotInventorySha256: string; candleSha256: string; days: Record<string, { snapshotRows: number; decisions: Decision[] }> };
type Inventory = { schema: string; receipts: { file: string; bytes: number; sha256: string }[] };

async function verifyDay(path: string, pin: string, snapshotBytes: number, day: Report['days'][string], opens: Map<number, number>) {
  const compressed = checked(path, pin, 64 * 1024 * 1024);
  if (compressed.byteLength !== snapshotBytes) throw new Error('Snapshot length differs from the inventory');
  const required = new Map<number, Marker>();
  for (const decision of day.decisions) {
    for (const marker of [decision.reference, ...decision.scenarios.map(s => s.quote)]) if (marker) required.set(marker[0], marker);
  }
  const views = new Map<number, { asks: AuditLevel[]; bids: AuditLevel[] }>();
  const input = Readable.from([compressed]);
  const decompressed = createGunzip();
  input.on('error', error => decompressed.destroy(error));
  const lines = createInterface({ input: input.pipe(decompressed), crlfDelay: Infinity });
  let count = -1;
  try {
    for await (const line of lines) {
      count++;
      if (count > day.snapshotRows) throw new Error('Snapshot row inventory differs');
      const marker = required.get(count);
      if (!marker) continue;
      const [exchange, symbol, publication, receipt, ...fields] = line.split(',');
      if (exchange !== 'lighter' || symbol !== '1' || fields.length !== 20 || Number(publication) !== marker[1] || Number(receipt) !== marker[2]) {
        throw new Error('Selected snapshot pointer differs from the exact CSV row');
      }
      const asks: AuditLevel[] = [], bids: AuditLevel[] = [];
      for (let i = 0; i < fields.length; i += 4) {
        if (fields[i]) asks.push({ price: Number(fields[i]), quantity: Number(fields[i + 1]) });
        if (fields[i + 2]) bids.push({ price: Number(fields[i + 2]), quantity: Number(fields[i + 3]) });
      }
      views.set(count, { asks, bids });
    }
  } finally { lines.close(); input.destroy(); decompressed.destroy(); }
  if (count !== day.snapshotRows || views.size !== required.size) throw new Error('Snapshot row inventory differs');
  let fills = 0;
  for (const decision of day.decisions) {
    const open = opens.get(decision.timeUs);
    if (open === undefined) throw new Error('No pinned candle open for decision');
    const reference = decision.reference && views.get(decision.reference[0]);
    if (decision.reference && (!reference || decision.reference[1] > decision.reference[2] || decision.reference[2] >= decision.timeUs ||
        decision.timeUs - decision.reference[1] > 1_500_000)) throw new Error('Reference snapshot is outside the causal lookback');
    if (decision.scenarios.map(row => row.delayMs).join(',') !== '300,700,1500') throw new Error('Unexpected latency scenarios');
    const twiceMid = reference ? units(reference.asks[0].price, 8) + units(reference.bids[0].price, 8) : 0n;
    const twiceCandle = 2n * units(open, 8);
    for (const scenario of decision.scenarios) {
      const quote = scenario.quote && views.get(scenario.quote[0]);
      if (!quote && scenario.fills.length) throw new Error('Fills lack a matched snapshot');
      if (quote && (!reference || scenario.fills.length !== 6)) throw new Error('Missing reference or modeled orders');
      if (scenario.quote && (scenario.quote[1] <= decision.timeUs || scenario.quote[1] > scenario.quote[2] ||
          scenario.quote[2] - scenario.quote[1] > 1_500_000 || scenario.quote[2] < decision.timeUs + scenario.delayMs * 1000 ||
          scenario.quote[2] >= decision.timeUs + 2_500_000)) throw new Error('Matched snapshot is outside the frozen IOC window');
      for (const fill of scenario.fills) {
        verifyAuditFill(fill, Number(fill.requested), fill.side === 'buy' ? quote!.asks : quote!.bids, twiceMid, twiceCandle);
        fills++;
      }
    }
  }
  return { rows: count, selectedSnapshots: views.size, fills };
}

const usage = 'Usage: bun scripts/verify-btc-execution-envelope.ts <report.json> <report-sha256> <sources.json> <klines.json>';
try {
  const [resultPath, pin, inventoryPath, candlePath, ...extra] = Bun.argv.slice(2);
  if (resultPath === '--help' && !pin) console.log(usage);
  else {
    if (!resultPath || !pin || !inventoryPath || !candlePath || extra.length) throw new Error(usage);
    const report = JSON.parse(checked(resultPath, pin, 8 * 1024 * 1024).toString()) as Report;
    const inventory = JSON.parse(checked(inventoryPath, report.snapshotInventorySha256, 64 * 1024).toString()) as Inventory;
    if (report.schema !== 'algory-lighter-btc-execution-cost-envelope-v1' || inventory.schema !== 'algory-lighter-btc-public-depth-snapshots-v1') {
      throw new Error('Unsupported execution envelope or inventory schema');
    }
    const candles = JSON.parse(checked(candlePath, report.candleSha256, 8 * 1024 * 1024).toString()) as { openTime: number; open: number }[];
    const opens = new Map(candles.map(row => [row.openTime * 1000, row.open]));
    const root = dirname(resolve(inventoryPath));
    const days = [];
    for (const item of inventory.receipts) {
      if (!/^\d{4}-\d\d-01\.csv\.gz$/.test(item.file)) throw new Error('Unexpected snapshot file identity');
      const date = item.file.slice(0, 10);
      days.push({ date, ...await verifyDay(assertSafePath(join(root, item.file), root), item.sha256, item.bytes, report.days[date], opens) });
    }
    console.log(JSON.stringify({ reportSha256: pin, days, totalModeledFills: days.reduce((sum, day) => sum + day.fills, 0) }, null, 2));
  }
} catch (error) { console.error((error as Error).message); process.exitCode = 2; }
