import { lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { writeFlushedFile } from '../src/backup-verification';
import { parseTrades } from '../src/lighter-trades';
import { sha256Hex, strictJsonParse } from '../src/paper-release-manifest';
import { assertSafePath } from '../src/path-safety';
import { readPinnedIocArtifact } from './lighter-ioc-audit-math';

const MINUTE_MS = 60_000;
const SECOND_NS = 1_000_000_000n;
const LOOKBACK = 30n * SECOND_NS;
const MAX_GAP = 5n * SECOND_NS;
const PAGE_BYTES = 8 * 1024 * 1024;
const MARKET = { market_id: 1, symbol: 'BTC', supported_price_decimals: 1, supported_size_decimals: 5 };
const SCHEMA = 'algory-lighter-btc-trade-continuity-samples-v1';
const WINDOWS = [
  { date: '2026-09-01', offset: 0, minutes: 10 },
  { date: '2026-11-01', offset: 715, minutes: 30 },
  { date: '2026-12-01', offset: 540, minutes: 15 },
] as const;
type Slot = { date: string; offset: number; minutes: number };
type InventoryPage = Slot & { file: string; url: string; bytes: number; sha256: string };
type Slice = { fromMs: number; toMs: number; body: Uint8Array };
type Frame = { receipt: bigint; reset: boolean; wire: ReturnType<typeof strictJsonParse> };
const encode = (value: unknown) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
const ns = (ms: number) => BigInt(ms) * 1_000_000n;
const startMs = (slot: Slot) => Date.parse(`${slot.date}T00:00:00.000Z`) + slot.offset * MINUTE_MS;

function source(slot: Slot) {
  const url = new URL('https://api.tardis.dev/v1/data-feeds/lighter');
  url.search = new URLSearchParams({ from: slot.date, offset: String(slot.offset), sliceSize: String(slot.minutes),
    filters: '[{"channel":"trade","symbols":["1"]}]' }).toString();
  return url.toString();
}

function slots(window: Slot): Slot[] {
  const result: Slot[] = [];
  for (let minute = 0; minute < window.minutes; minute += 10) {
    result.push({ date: window.date, offset: window.offset + minute, minutes: Math.min(10, window.minutes - minute) });
  }
  return result;
}

function pageName(slot: Slot) {
  return `${slot.date}-${String(slot.offset).padStart(4, '0')}.jsonl`;
}

function receiptNs(stamp: string) {
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/.exec(stamp);
  const time = match ? Date.parse(`${match[1]}Z`) : NaN;
  if (!match || !Number.isSafeInteger(time) || new Date(time).toISOString().slice(0, 19) !== match[1]) {
    throw new Error('Invalid UTC trade receipt');
  }
  return ns(time) + BigInt((match[2] ?? '').padEnd(9, '0'));
}

function* orderedFrames(pages: readonly Slice[]): Generator<Frame> {
  let previous = -1n;
  let reset = false;
  let previousEnd = pages[0]?.fromMs;
  for (const { fromMs, toMs, body } of pages) {
    if (!Number.isSafeInteger(fromMs) || !Number.isSafeInteger(toMs) || toMs <= fromMs ||
        fromMs !== previousEnd || body.byteLength > PAGE_BYTES) throw new Error('Trade pages must be contiguous and bounded');
    previousEnd = toMs;
    const content = new TextDecoder('utf-8', { fatal: true }).decode(body);
    if (content && !content.endsWith('\n')) throw new Error('Trade page does not end on a line boundary');
    for (const line of content.split(/\r?\n/).slice(0, -1)) {
      if (!line) {
        reset = true;
        continue;
      }
      const space = line.indexOf(' ');
      if (space < 0 || line.length > 1024 * 1024) throw new Error('Malformed or oversized trade line');
      const receipt = receiptNs(line.slice(0, space));
      if (receipt < previous || receipt < ns(fromMs) || receipt >= ns(toMs)) {
        throw new Error('Trade receipt regressed or escaped its page');
      }
      yield { receipt, reset, wire: strictJsonParse(Buffer.from(line.slice(space + 1)), 12) };
      previous = receipt;
      reset = false;
    }
  }
}

/** Research witness. A quiet or interrupted stream leaves the feature unknown. */
export function replayTradeContinuity(pages: readonly Slice[], cutoffs: readonly number[], allowLegacyNullLiquidations = false) {
  if (!pages.length || !cutoffs.length || cutoffs.some((value, index) => !Number.isSafeInteger(value) ||
      value < pages[0].fromMs || value > pages.at(-1)!.toMs || (index > 0 && value <= cutoffs[index - 1]))) {
    throw new Error('Expected increasing trade decisions within the archived window');
  }
  const frames = orderedFrames(pages);
  let pending = frames.next(), last: bigint | null = null, activeFrom: bigint | null = null;
  let nonce: number | undefined;
  let lastBreak: 'disconnect' | 'receipt-gap' | 'resubscribe' | null = null;
  const seen = new Map<string, string>();
  let items: { execution: bigint; buy: boolean; quantity: bigint }[] = [];
  const decisions = cutoffs.map(decisionMs => {
    const cutoff = ns(decisionMs), left = cutoff - LOOKBACK;
    while (!pending.done && pending.value.receipt < cutoff) {
      const { wire, receipt, reset } = pending.value;
      const frame = wire as { type?: string; liquidation_trades?: unknown } | null;
      const snapshot = frame?.type === 'subscribed/trade';
      const breakKind = reset ? 'disconnect' : snapshot ? 'resubscribe' :
        last !== null && receipt - last > MAX_GAP ? 'receipt-gap' : null;
      if (breakKind) {
        activeFrom = null;
        nonce = undefined;
        items = [];
        lastBreak = breakKind;
      }
      const normalized = allowLegacyNullLiquidations && frame?.liquidation_trades === null ?
        { ...frame, liquidation_trades: [] } : wire;
      const parsed = parseTrades(normalized, MARKET, { wall: Number(receipt / 1_000_000n), mono: 0 }, nonce);
      nonce = parsed.nonce;
      last = receipt;
      if (!snapshot) {
        activeFrom ??= receipt;
        for (const trade of parsed.trades) {
          const body = JSON.stringify(trade);
          const duplicate = seen.get(trade.id);
          if (duplicate !== undefined && duplicate !== body) throw new Error('Conflicting raw trade identity');
          if (duplicate !== undefined) continue;
          seen.set(trade.id, body);
          if (trade.kind !== 'trade') continue;
          const execution = trade.executionTimeUs === null ? null : BigInt(trade.executionTimeUs) * 1000n;
          if (execution === null || execution > receipt) {
            // The clocks disagree. Start a new witnessed interval on a later update.
            activeFrom = null;
            items = [];
            continue;
          }
          items.push({ execution, buy: trade.makerAsk, quantity: BigInt(trade.quantityUnits) });
        }
      }
      pending = frames.next();
    }
    items = items.filter(item => item.execution >= left);
    const reason = last === null ? 'no-receipt' : cutoff - last > MAX_GAP ? 'stale-receipt' :
      activeFrom === null || activeFrom > left ? 'incomplete-lookback' : !items.length ? 'no-ordinary-trades' : null;
    let buys = 0n, sells = 0n;
    if (!reason) {
      for (const item of items) {
        if (item.buy) buys += item.quantity;
        else sells += item.quantity;
      }
    }
    return { decisionMs, status: reason ?? 'observed', lastBreak, receiptAgeNs: last === null ? null : (cutoff - last).toString(),
      ordinaryTrades: reason ? null : items.length, buyAtoms: reason ? null : buys.toString(), sellAtoms: reason ? null : sells.toString() };
  });
  // Verify the remaining line identities and bounds without feeding them into decisions.
  while (!pending.done) pending = frames.next();
  return decisions;
}

async function fetchBytes(url: string) {
  const response = await fetch(url, { headers: { 'Accept-Encoding': 'gzip' }, redirect: 'error', signal: AbortSignal.timeout(60_000) });
  if (response.status !== 200 || !response.body) throw new Error(`Public trade slice HTTP ${response.status}`);
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) return Buffer.concat(chunks, size);
      size += part.value.byteLength;
      if (size > PAGE_BYTES) throw new Error('Trade slice exceeded its decoded byte bound');
      chunks.push(part.value);
    }
  } finally { await reader.cancel().catch(() => undefined); }
}

export async function collectTradeContinuity(directory: string, windows: readonly Slot[] = WINDOWS) {
  mkdirSync(directory, { mode: 0o700 });
  const pages: InventoryPage[] = [];
  for (const slot of windows.flatMap(slots)) {
    const url = source(slot), file = pageName(slot);
    const bytes = await fetchBytes(url);
    writeFlushedFile(assertSafePath(join(directory, file), directory), bytes);
    pages.push({ ...slot, file, url, bytes: bytes.length, sha256: sha256Hex(bytes) });
  }
  const manifest = encode({ schema: SCHEMA, marketId: MARKET.market_id, pages });
  writeFlushedFile(join(directory, 'manifest.json'), manifest);
  return { manifestSha256: sha256Hex(manifest), slices: pages.length };
}

export function verifyTradeContinuity(directory: string, pin: string, windows: readonly Slot[] = WINDOWS,
  { stepMinutes = 5, allowLegacyNullLiquidations = false } = {}) {
  if (!Number.isSafeInteger(stepMinutes) || stepMinutes < 1 || windows.some(window => window.minutes % stepMinutes !== 0)) {
    throw new Error('Trade slice does not align with the decision interval');
  }
  const inventory = strictJsonParse(readPinnedIocArtifact(join(directory, 'manifest.json'), pin, 8192)) as {
    schema?: string; marketId?: number; pages?: InventoryPage[];
  } | null;
  const expected = windows.flatMap(slots);
  if (inventory?.schema !== SCHEMA || inventory.marketId !== MARKET.market_id || !Array.isArray(inventory.pages) ||
      inventory.pages.length !== expected.length) throw new Error('Wrong trade sample inventory');
  const decoded = expected.map((slot, index) => {
    const page = inventory.pages![index], file = pageName(slot), url = source(slot);
    if (page?.date !== slot.date || page.offset !== slot.offset || page.minutes !== slot.minutes ||
        page.url !== url || page.file !== file || !Number.isSafeInteger(page.bytes) || page.bytes < 0 || page.bytes > PAGE_BYTES) {
      throw new Error('Wrong trade sample inventory slice');
    }
    const path = assertSafePath(join(directory, file), directory);
    const body = page.bytes === 0 ? readEmptyPage(path, page.sha256) : readPinnedIocArtifact(path, page.sha256, PAGE_BYTES);
    if (body.length !== page.bytes) throw new Error('Trade slice size differs');
    const fromMs = startMs(slot);
    return { fromMs, toMs: fromMs + slot.minutes * MINUTE_MS, body };
  });
  const decisions = windows.flatMap(window => {
    const from = startMs(window);
    const to = from + window.minutes * MINUTE_MS;
    const cutoffs = Array.from({ length: window.minutes / stepMinutes }, (_, index) => from + (index + 1) * stepMinutes * MINUTE_MS);
    return replayTradeContinuity(decoded.filter(slice => slice.fromMs >= from && slice.toMs <= to), cutoffs, allowLegacyNullLiquidations);
  });
  return { schema: 'algory-lighter-btc-trade-continuity-audit-v1', manifestSha256: pin, marketId: MARKET.market_id,
    lookbackSeconds: 30, maximumReceiptGapSeconds: 5, decisions, developmentOnly: true,
    tradeCoverageQualified: false, strategyScored: false, ordersAuthorized: false };
}

function readEmptyPage(path: string, pin: string) {
  // Handle an empty successful provider slice separately from normal artifact reads.
  const info = lstatSync(path), bytes = Buffer.alloc(0);
  if (!info.isFile() || info.nlink !== 1 || info.size !== 0 || sha256Hex(bytes) !== pin) {
    throw new Error('Empty trade slice differs from its pin');
  }
  return bytes;
}

if (import.meta.main) {
  const [command, path, pin, output, ...extra] = Bun.argv.slice(2);
  try {
    if (command === 'collect' && path && !pin) console.log(JSON.stringify(await collectTradeContinuity(assertSafePath(path))));
    else if (command === 'verify' && path && pin && output && !extra.length) {
      const report = verifyTradeContinuity(assertSafePath(path), pin), bytes = encode(report);
      writeFlushedFile(assertSafePath(output), bytes);
      console.log(JSON.stringify({ reportSha256: sha256Hex(bytes), decisions: report.decisions.length,
        observed: report.decisions.filter(row => row.status === 'observed').length }));
    } else throw new Error('Usage: btc-trade-continuity.ts collect NEW_DIR | verify DIR MANIFEST_SHA256 NEW_REPORT');
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
