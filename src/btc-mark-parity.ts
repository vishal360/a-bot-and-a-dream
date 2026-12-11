/** Measure valuation differences on one exact-byte-pinned BTC connection root. */
import { LighterBook } from './lighter-book';
import { validateRootCapture, type ReplayCapture } from './lighter-evidence';
import { LighterStream, type StreamSocket } from './lighter-stream';
import { Operations } from './operations';
import { Paper } from './paper';
import { markedMicros } from './paper-ledger';
import { units } from './paper-math';
import { strictJsonParse } from './paper-release-manifest';
import { btcMarkedValueMicros, btcPriceAt } from './btc-valuation';
import { Store } from './store';
import type { Vault } from './vault';

const MARKET = { venue: 'lighter', marketId: 1, symbol: 'BTC' } as const;
const STALE_MS = 5000;
export const BTC_MARK_CAPTURE_MAX_BYTES = 16 * 1024 * 1024;
export type MarkParityRequest = { fromMs: number; toMs: number; stepMs: number; quantity: string };
type Price = { frame: number; receivedMs: number; publicationMs: number; price: number };

/** Shared venue-mark value in quote micros. Flat equity needs no market observation. */
export function btcCommonVenueEquity(cashMicros: bigint, positionAtoms: bigint, sizeDecimals: number,
  observation: (Price & { paperFresh: boolean }) | null, boundaryMs: number) {
  if (positionAtoms === 0n) return cashMicros;
  const mark = observation?.paperFresh ? btcPriceAt(observation, boundaryMs, STALE_MS) : null;
  return mark ? cashMicros + btcMarkedValueMicros(positionAtoms, sizeDecimals, units(mark.price, 8), 8) : null;
}

/** The scope is valuation. Raw feed reconstruction runs against an in-memory Store and a local socket stub. */
export function compareBtcRootMarks(captureBytes: Uint8Array, captureSha256: string, request: MarkParityRequest) {
  if (captureBytes.length > BTC_MARK_CAPTURE_MAX_BYTES || !/^[a-f0-9]{64}$/.test(captureSha256)) {
    throw new Error('A bounded capture and independently retained SHA-256 are required');
  }
  const bytes = Uint8Array.from(captureBytes);
  if (new Bun.CryptoHasher('sha256').update(bytes).digest('hex') !== captureSha256) throw new Error('Capture SHA-256 mismatch');
  const capture = strictJsonParse(bytes) as ReplayCapture;
  const { manifest, frames } = capture ?? {};
  const market = manifest?.markets?.[0];
  if (manifest?.markets?.length !== 1 || !market || market.market_id !== MARKET.marketId || market.symbol !== MARKET.symbol ||
      !['closed', 'limited'].includes(manifest.state)) throw new Error('Expected one ended Lighter BTC market 1 root');
  const proof = validateRootCapture(capture, [market]);
  const { fromMs, toMs, stepMs, quantity } = request;
  const position = units(quantity, market.supported_size_decimals);
  const sampleCount = (toMs - fromMs) / stepMs;
  if (![fromMs, toMs, stepMs].every(Number.isSafeInteger) || fromMs < frames[0].clock.wall ||
      toMs - stepMs > frames.at(-1)!.clock.wall || fromMs % stepMs || !Number.isSafeInteger(sampleCount) ||
      sampleCount < 1 || sampleCount > 6000 || stepMs < 100 || 3_600_000 % stepMs || position <= 0n) {
    throw new Error('Expected a bounded UTC-aligned mark grid inside the recorded root and a positive quantity');
  }
  for (const [index, frame] of frames.entries()) {
    const previous = frames[index - 1];
    if (previous && (frame.clock.wall < previous.clock.wall ||
        Math.abs((frame.clock.wall - previous.clock.wall) - (frame.clock.mono - previous.clock.mono)) > 1000)) {
      throw new Error('Recorded clock discontinuity invalidates paired valuation');
    }
  }

  const store = new Store(':memory:');
  const socket: StreamSocket = { readyState: 1, send() {}, close() {}, onopen: null, onmessage: null, onerror: null, onclose: null };
  let clock = frames[0].clock;
  const stream = new LighterStream(store, { connect: () => socket, clock: () => clock, marketStats: true, tradeEvidence: true });
  const book = new LighterBook(market, STALE_MS);
  let bid: Price | null = null, latestStats: Price | null = null, index = 0;
  const samples = [];
  try {
    const refuseNetwork: typeof fetch = Object.assign(async () => { throw new Error('Mark parity is offline'); }, { preconnect() {} });
    new Operations(store, {} as Vault, refuseNetwork);
    const paper = new Paper(store, refuseNetwork, stream);
    store.set('paperMarkets', [market]);
    stream.watch([market]);
    stream.start();
    socket.onopen?.call(socket as WebSocket, {} as Event);

    for (let t = fromMs; t < toMs; t += stepMs) {
      while (index < frames.length && frames[index].clock.wall <= t) {
        const recorded = frames[index++], frame = JSON.parse(recorded.raw);
        clock = recorded.clock;
        socket.onmessage?.call(socket as WebSocket, { data: recorded.raw } as MessageEvent);
        if (frame.type.endsWith('/order_book')) {
          book.apply(frame, clock);
          if (frame.timestamp <= clock.wall) {
            const view = book.view(clock, 1);
            if (!view.bids[0]) throw new Error('Causal best bid missing from accepted book');
            bid = { frame: recorded.sequence, receivedMs: clock.wall, publicationMs: frame.timestamp, price: view.bids[0].price };
          }
        } else if (frame.type.endsWith('/market_stats')) {
          latestStats = { frame: recorded.sequence, receivedMs: clock.wall, publicationMs: frame.timestamp,
            price: Number(frame.market_stats.mark_price) };
        }
      }
      const lastClock = frames[index - 1].clock;
      clock = { wall: t, mono: lastClock.mono + (t - lastClock.wall) };
      const paperMark = paper.currentMarks().find(mark => mark.account === 'paper-mainnet' && mark.symbol === 'BTC-USD');
      if (paperMark && (!latestStats || latestStats.price !== paperMark.price || latestStats.receivedMs !== Date.parse(paperMark.time))) {
        throw new Error('Paper mark cannot be reconciled to the retained frame');
      }
      const paperObs = paperMark && latestStats ? latestStats : null;
      const replayObs = btcPriceAt(bid, t, STALE_MS);
      const paperValue = paperObs ? markedMicros(position * 10n ** BigInt(8 - market.supported_size_decimals), paperObs.price) : null;
      const bidValue = replayObs ? btcMarkedValueMicros(position, market.supported_size_decimals,
        units(replayObs.price, market.supported_price_decimals), market.supported_price_decimals) : null;
      const common = btcCommonVenueEquity(0n, position, market.supported_size_decimals, latestStats && {
        ...latestStats, paperFresh: !!paperObs,
      }, t);
      samples.push({ t, paper: paperObs, replay: replayObs, paperValueMicros: paperValue?.toString() ?? null,
        replayBidValueMicros: bidValue?.toString() ?? null, researchCommonMarkMicros: common?.toString() ?? null,
        paperMinusReplayMicros: paperValue !== null && bidValue !== null ? (paperValue - bidValue).toString() : null,
        paperMinusCommonMicros: paperValue !== null && common !== null ? (paperValue - common).toString() : null });
    }
    const streamStatus = stream.status();
    if (streamStatus.counts.accepted !== index || streamStatus.counts.disconnects || streamStatus.counts.recordingFailures ||
        paper.orders().length !== 0) {
      throw new Error('Retained data did not replay cleanly through the real Paper feed');
    }
  } finally {
    stream.stop();
    store.db.close();
  }
  const paired = samples.filter(row => row.paperMinusReplayMicros !== null);
  const common = samples.filter(row => row.paperMinusCommonMicros !== null);
  return { schema: 'algory-btc-mark-parity-v1', scope: 'offline-root-valuation-only', market: MARKET, captureSha256,
    captureId: proof.id, retainedFrames: proof.frames, deterministicRootStateSha256: proof.stateSha256, request, replayedFrames: index,
    summary: { plannedSamples: sampleCount, pairedPaperAndBid: paired.length, pairedDivergent: paired.filter(row => row.paperMinusReplayMicros !== '0').length,
      commonMarkSamples: common.length, commonMarkMismatches: common.filter(row => row.paperMinusCommonMicros !== '0').length,
      nonCausalPaperSamples: samples.filter(row => row.paper && row.researchCommonMarkMicros === null).length },
    samples, coverageQualified: false, scoringAuthorized: false, orderAuthority: false } as const;
}
