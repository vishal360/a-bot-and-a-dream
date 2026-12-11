/** Bounded read-only inspection of recorded public rollover frames. */
import { evaluatorDigest } from '../src/btc-execution-evaluator';
import { BUCKET_MS } from '../src/lighter-candles';
import { readLighterBtcCandleRollover } from '../src/lighter-btc-candle-rollover';
import { sha256Hex, strictJsonParse } from '../src/paper-release-manifest';
import { readBoundedCandleFile } from './verify-btc-candle-bundle';

export function inspectLighterBtcCandleRollover(bytes: Uint8Array, pin: string) {
  if (!bytes.byteLength || bytes.byteLength > 128 * 1024 || sha256Hex(bytes) !== pin) throw new Error('BTC candle capture anchor mismatch');
  const lines = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim().split(/\r?\n/);
  if (lines.length < 3 || lines.length > 122) throw new Error('Candle capture requires a bounded frame inventory');
  const header = strictJsonParse(Buffer.from(lines[0])) as { boundaryMs: number };
  const footer = strictJsonParse(Buffer.from(lines.at(-1)!)) as { count: number; closedMs: number; status: string };
  const { boundaryMs } = header;
  if (!Number.isSafeInteger(boundaryMs) || boundaryMs < 1e12 || boundaryMs > 8.64e15 || boundaryMs % BUCKET_MS ||
      footer?.status !== 'observing' || footer.count !== lines.length - 2 || !Number.isSafeInteger(footer.closedMs) ||
      footer.closedMs < boundaryMs) throw new Error('Invalid candle capture header or footer');
  let previousReceiptMs = boundaryMs - BUCKET_MS;
  let rollover: ReturnType<typeof readLighterBtcCandleRollover> = null;
  let updates = 0;
  for (const line of lines.slice(1, -1)) {
    const { receivedMs, frame } = strictJsonParse(Buffer.from(line)) as { receivedMs: number; frame: { type: string; channel: string } };
    if (!Number.isSafeInteger(receivedMs) || receivedMs < previousReceiptMs || receivedMs > footer.closedMs ||
        !frame || !(['connected', 'subscribed/candle', 'update/candle'].includes(frame.type)) ||
        (frame.type !== 'connected' && frame.channel !== 'candle:1:5m')) throw new Error('Candle capture contains an unexpected message or receipt time');
    previousReceiptMs = receivedMs;
    if (frame.type === 'update/candle') updates++;
    const candidate = readLighterBtcCandleRollover(frame, receivedMs);
    if (candidate?.closeMs !== boundaryMs) continue;
    if (rollover && evaluatorDigest(rollover.closed) !== evaluatorDigest(candidate.closed)) throw new Error('Candle close changed within the capture');
    rollover ??= candidate;
  }
  return { schema: 'algory-lighter-btc-candle-rollover-v1', boundaryMs, sourceSha256: pin, updates,
    status: rollover ? 'observed-rollover' : 'rollover-unobserved', rollover,
    scope: { clock: 'local-wall-diagnostic', forwardParityProven: false, orderAuthority: false } } as const;
}

if (import.meta.main) {
  try {
    const [path, pin, ...extra] = Bun.argv.slice(2);
    if (!path || !pin || !/^[a-f0-9]{64}$/.test(pin) || extra.length) {
      throw new Error('Usage: bun scripts/inspect-lighter-btc-candle-rollover.ts <capture.ndjson> <trusted-sha256>');
    }
    const report = inspectLighterBtcCandleRollover(readBoundedCandleFile(path, 128 * 1024), pin);
    console.log(JSON.stringify(report, null, 2));
    if (!report.rollover) process.exitCode = 1;
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
