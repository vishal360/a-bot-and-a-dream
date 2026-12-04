import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { verifyBtcCandleBundle } from '../src/btc-candle-provenance';
import { BUCKET_MS, collectCandles } from '../src/lighter-candles';

const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
const anchor = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

test('reconstructs candles and binds the full manifest including collection time', async () => {
  const fromMs = Date.UTC(2026, 4, 1), toMs = fromMs + BUCKET_MS, observedAt = toMs + 60_000;
  const raw = { code: 200, r: '5m', c: [{ t: fromMs, o: 100, h: 102, l: 99, c: 101, v: 2, V: 200, i: 1 }] };
  const request = Object.assign(async () => new Response(encode(raw)), { preconnect: () => {} });
  const collected = await collectCandles({ fromMs, toMs, now: () => observedAt, request });
  const manifestBytes = encode(collected.manifest);
  const input = { manifestBytes, expectedManifestSha256: anchor(manifestBytes), candleBytes: encode(collected.klines),
    pages: collected.pages.map(page => page.body), verifiedAtMs: observedAt };
  const verified = await verifyBtcCandleBundle(input);
  expect(verified).toMatchObject({ candles: 1, pages: 1, candlesObservedAtMs: observedAt });

  const changedTime = encode({ ...collected.manifest, collectedAtUtc: new Date(observedAt + 1).toISOString() });
  await expect(verifyBtcCandleBundle({ ...input, manifestBytes: changedTime })).rejects.toThrow('anchor mismatch');
  await expect(verifyBtcCandleBundle({ ...input, verifiedAtMs: observedAt - 1 })).rejects.toThrow('collection time');
  await expect(verifyBtcCandleBundle({ ...input, candleBytes: encode([]) })).rejects.toThrow('Normalized candle bytes');
  raw.c[0].i = 2;
  await expect(verifyBtcCandleBundle({ ...input, pages: [encode(raw)] })).rejects.toThrow('do not reproduce');
});
