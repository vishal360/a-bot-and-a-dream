import { LIGHTER_FEE_SCHEDULE, LIGHTER_STANDARD_IOC_TIER } from './lighter-fee-schedule';
import { paperBookPublication } from './paper-liquidity';
import { units } from './paper-math';

export type PaperBtcExecution = {
  deadlineMs: number;
  latencyMs: number;
  maxQuoteAgeMs: number;
  adverseCapBps: number;
  maxDepthLevels: number;
  maximumQuantity: string;
  sizeDecimals: number;
  priceDecimals: number;
  minBaseAmount: string;
  minQuoteAmount: string;
};

export type PaperDepthLevel = { price: number; quantity: number };
type Observation = Parameters<typeof paperBookPublication>[0] & {
  market?: { market_id: number; symbol: string; supported_price_decimals: number; supported_size_decimals?: number;
    min_base_amount?: string | number; min_quote_amount?: string | number };
};

const integer = (value: number, low: number, high: number) => Number.isSafeInteger(value) && value >= low && value <= high;
const decimal = (value: string) => typeof value === 'string' && /^(?:\d{1,16}(?:\.\d{1,8})?|\.\d{1,8})$/.test(value);
export const paperBtcBookDigest = (payload: string) => new Bun.CryptoHasher('sha256').update(payload).digest('hex');

/** Only called by the internal bot entry. Return a stable, detached intent snapshot. */
export function parsePaperBtcExecution(raw: unknown): PaperBtcExecution {
  const p = raw as PaperBtcExecution | null;
  if (!p || typeof p !== 'object' || Array.isArray(p) || Object.keys(p).length !== 10 ||
      !integer(p.deadlineMs, 1, 8.64e15) || !integer(p.latencyMs, LIGHTER_STANDARD_IOC_TIER.venueTakerDelayMs, 60_000) ||
      !integer(p.maxQuoteAgeMs, 1, 5000) || !integer(p.adverseCapBps, 0, 50) || !integer(p.maxDepthLevels, 1, 100) ||
      !integer(p.sizeDecimals, 0, 8) || !integer(p.priceDecimals, 0, 8) || !decimal(p.maximumQuantity) ||
      !decimal(p.minBaseAmount) || !decimal(p.minQuoteAmount) ||
      !units(p.minBaseAmount, p.sizeDecimals) || units(p.maximumQuantity, p.sizeDecimals) < units(p.minBaseAmount, p.sizeDecimals)) {
    throw new Error('Invalid frozen BTC Paper execution policy');
  }
  units(p.minQuoteAmount, 6);
  const { deadlineMs, latencyMs, maxQuoteAgeMs, adverseCapBps, maxDepthLevels, maximumQuantity,
    sizeDecimals, priceDecimals, minBaseAmount, minQuoteAmount } = p;
  return { deadlineMs, latencyMs, maxQuoteAgeMs, adverseCapBps, maxDepthLevels, maximumQuantity,
    sizeDecimals, priceDecimals, minBaseAmount, minQuoteAmount };
}

export function assertPaperBtcInventory(policy: PaperBtcExecution, side: 'buy' | 'sell', held: bigint, requested: bigint) {
  if (held < 0n || (side === 'sell' && requested > held) ||
      (side === 'buy' && held + requested > units(policy.maximumQuantity, 8))) {
    throw new Error('Frozen BTC order would exceed its long-flat inventory bound');
  }
}

export function assertStandardBtcPaperFee(session: { feeBps?: number; feeProfile?: { id?: string; scheduleVersion?: string; orderPath?: string } }) {
  if (session.feeBps !== LIGHTER_STANDARD_IOC_TIER.takerBps || session.feeProfile?.id !== LIGHTER_STANDARD_IOC_TIER.id ||
      session.feeProfile?.scheduleVersion !== LIGHTER_FEE_SCHEDULE.version || session.feeProfile.orderPath !== LIGHTER_FEE_SCHEDULE.orderPath) {
    throw new Error('Frozen BTC execution requires the published Standard regular IOC fee profile');
  }
}

export function verifyPaperBtcMarket(policy: PaperBtcExecution, market: Observation['market']) {
  if (market?.market_id !== 1 || market.symbol !== 'BTC' || market.supported_price_decimals !== policy.priceDecimals ||
      market.supported_size_decimals !== policy.sizeDecimals || market.min_base_amount === undefined || market.min_quote_amount === undefined ||
      units(market.min_base_amount, policy.sizeDecimals) !== units(policy.minBaseAmount, policy.sizeDecimals) ||
      units(market.min_quote_amount, 6) !== units(policy.minQuoteAmount, 6)) throw new Error('Frozen BTC Paper market metadata changed');
}

export function verifyPaperBtcBook(policy: PaperBtcExecution, observation: Observation, submittedMs: number, reservation?: Observation) {
  verifyPaperBtcMarket(policy, observation.market);
  const received = Date.parse(observation.receivedAt ?? ''), published = paperBookPublication(observation);
  const observed = Date.parse(observation.time ?? '');
  if (!Number.isSafeInteger(submittedMs) || policy.deadlineMs - submittedMs > 3_600_000 || submittedMs + policy.latencyMs >= policy.deadlineMs ||
      published === null || !Number.isSafeInteger(observed) || received > observed || received - published > policy.maxQuoteAgeMs) {
    throw new Error('Frozen BTC execution requires a valid fresh sequenced book and attempt window');
  }
  if (!reservation) {
    if (received > submittedMs || submittedMs - published > policy.maxQuoteAgeMs) throw new Error('Frozen BTC reservation book was unavailable at submission');
    return;
  }
  if (observation.epoch !== reservation.epoch || observation.nonce! <= reservation.nonce! ||
      published <= submittedMs || received < submittedMs + policy.latencyMs || observed >= policy.deadlineMs) {
    throw new Error('Frozen BTC fill requires a newer book in the same epoch after latency and before the deadline');
  }
}

/** The live Paper adapter, startup recovery and read-only parity audit share these receipts. */
export function verifyPaperBtcReceipts(policy: PaperBtcExecution, order: { time: string; reservationObservationId: string; observationId: string;
  reservationObservationSha256?: string; executionObservationSha256?: string }, reservationBytes: string, executionBytes: string, fillTime: string) {
  if (paperBtcBookDigest(reservationBytes) !== order.reservationObservationSha256 ||
      paperBtcBookDigest(executionBytes) !== order.executionObservationSha256) throw new Error('Frozen BTC book differs from its persisted digest');
  const reservation = JSON.parse(reservationBytes), observation = JSON.parse(executionBytes), submittedMs = Date.parse(order.time);
  if (reservation.id !== order.reservationObservationId || observation.id !== order.observationId) throw new Error('Frozen BTC book identity differs from the order');
  verifyPaperBtcBook(policy, reservation, submittedMs);
  verifyPaperBtcBook(policy, observation, submittedMs, reservation);
  const settledMs = Date.parse(fillTime);
  const receiptMs = Date.parse(observation.receivedAt ?? '');
  if (!Number.isSafeInteger(settledMs) || settledMs < Date.parse(observation.time) || settledMs >= policy.deadlineMs ||
      Math.floor(receiptMs / 3_600_000) !== Math.floor(settledMs / 3_600_000)) {
    throw new Error('Frozen BTC fill settled outside the attempt window');
  }
}

/** Match the research collar against the actual best price before subtracting consumed depth. */
export function paperLevelsWithinCollar<T extends PaperDepthLevel>(levels: T[], priceDecimals: number, adverseCapBps: number): T[] {
  if (!levels.length) return [];
  const best = units(levels[0].price, priceDecimals), cap = BigInt(adverseCapBps);
  return levels.filter(level => {
    const price = units(level.price, priceDecimals);
    const distance = price > best ? price - best : best - price;
    return distance * 10_000n <= best * cap;
  });
}
