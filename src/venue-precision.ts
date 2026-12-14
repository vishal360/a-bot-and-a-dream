import { units } from './paper-math';

/** Venue metadata older than this refuses orders. Mirrors Paper's 120 s metadata bound (src/paper.ts, RESEARCH assumption A1). */
export const INSTRUMENT_MAX_AGE_MS = 120_000;

/** Exact rounding inputs for one instrument. Minimums are exact: base in size atoms, quote as a scaled decimal. */
export type InstrumentPrecision = { sizeDecimals: number; priceDecimals: number; minBaseAtoms: bigint; minQuote: { digits: bigint; scale: number } };
/** Validated, frozen Lighter instrument. `precision` uses the supported decimals; `signing` keeps the venue's signing decimals. */
export type LighterInstrument = Readonly<{
  symbol: string; marketId: number; precision: Readonly<InstrumentPrecision>; signing: Readonly<{ sizeDecimals: number; priceDecimals: number }>;
  signingMatchesSupported: boolean; fetchedAt: number;
}>;
export type PrecisionVerdict = { ok: true; precision: InstrumentPrecision } | { ok: false; reason: 'metadata-unavailable'; detail: string };
/** Fail-closed instrument verdict: anything missing, malformed, inactive, frozen or stale refuses. */
export type InstrumentVerdict = { ok: true; instrument: LighterInstrument } | { ok: false; reason: 'metadata-unavailable' | 'metadata-stale' | 'market-inactive'; detail: string };
/** An order before rounding. `referencePrice` prices the notional check for market orders (no `limitPrice`). */
export type RoundingIntent = { side: 'buy' | 'sell'; quantity: number | string; limitPrice?: number | string; referencePrice: number | string };
export type RoundingVerdict =
  | { ok: true; quantity: string; quantityAtoms: bigint; limitPrice?: string; priceAtoms?: bigint }
  | { ok: false; reason: 'minimum-quantity' | 'minimum-notional' | 'invalid-price' | 'invalid-quantity'; detail: string };

const MAX_TEXT = 40, MAX_SCALE = 18;
const pow10 = (n: number) => 10n ** BigInt(n);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const validDecimals = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 8;
function checkDecimals(decimals: number) { if (!validDecimals(decimals)) throw new Error('Invalid precision'); }
function fixed(digits: bigint, scale: number) {
  if (scale === 0) return digits.toString();
  const text = digits.toString().padStart(scale + 1, '0');
  return text.slice(0, -scale) + '.' + text.slice(-scale);
}
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * Exact non-negative decimal as integer digits over 10^scale. Accepts plain decimals, a leading '.', and the e- form that
 * String(number) produces for small numbers. Refuses signs, spaces, separators, e+ forms, over 40 characters or scale over 18,
 * before any BigInt parsing, so hostile strings cannot cost memory.
 */
export function exactDecimal(value: number | string): { digits: bigint; scale: number } {
  if (typeof value === 'number' ? !Number.isFinite(value) || value < 0 : typeof value !== 'string') throw new Error('Invalid decimal');
  let text = String(value);
  if (text.length === 0 || text.length > MAX_TEXT) throw new Error('Invalid decimal');
  if (text.startsWith('.')) text = '0' + text;
  const match = /^(\d+)(?:\.(\d+))?(?:e-(\d+))?$/.exec(text);
  if (!match) throw new Error('Invalid decimal');
  const [, whole, fraction = '', exponent = '0'] = match;
  const scale = fraction.length + Number(exponent);
  if (!Number.isSafeInteger(scale) || scale > MAX_SCALE) throw new Error('Invalid decimal');
  return { digits: BigInt(whole + fraction), scale };
}

/** Round toward zero to `decimals` atoms. Used for size and buy limits: an order is never enlarged and a buy never pays more. */
export function floorAtoms(value: number | string, decimals: number): bigint {
  checkDecimals(decimals);
  const { digits, scale } = exactDecimal(value);
  return scale <= decimals ? digits * pow10(decimals - scale) : digits / pow10(scale - decimals);
}

/** Round up to `decimals` atoms. Used for sell limits: a sell never accepts less than intended. */
export function ceilAtoms(value: number | string, decimals: number): bigint {
  checkDecimals(decimals);
  const { digits, scale } = exactDecimal(value);
  if (scale <= decimals) return digits * pow10(decimals - scale);
  const divisor = pow10(scale - decimals);
  return (digits + divisor - 1n) / divisor;
}

/** Fixed-point string for non-negative atoms, e.g. (1230n, 5) -> '0.01230'. */
export function atomsToDecimal(atoms: bigint, decimals: number): string {
  checkDecimals(decimals);
  if (typeof atoms !== 'bigint' || atoms < 0n) throw new Error('Invalid atoms');
  return fixed(atoms, decimals);
}

/** floor(budget / price) in size atoms, exact. The quantity never costs more than the budget at `price`. */
export function budgetQuantityAtoms(budget: number | string, price: number | string, sizeDecimals: number): bigint {
  checkDecimals(sizeDecimals);
  const b = exactDecimal(budget), p = exactDecimal(price);
  if (p.digits === 0n) throw new Error('Invalid price');
  return b.digits * pow10(p.scale + sizeDecimals) / (p.digits * pow10(b.scale));
}

/** floor(quantity * fraction) in size atoms, exact. Fractions above 1 are refused so a reduction never grows the order. */
export function scaleQuantityAtoms(quantity: number | string, fraction: number | string, sizeDecimals: number): bigint {
  checkDecimals(sizeDecimals);
  const q = exactDecimal(quantity), f = exactDecimal(fraction);
  if (f.digits > pow10(f.scale)) throw new Error('Invalid fraction');
  return q.digits * f.digits * pow10(sizeDecimals) / pow10(q.scale + f.scale);
}

/**
 * Exact precision from a market row's supported decimals and minimums. The minimum base amount goes through Paper's units(),
 * so a minimum finer than the size decimals or otherwise malformed refuses exactly as Paper would. Numeric minimums are accepted.
 */
export function precisionFromMarket(market: unknown): PrecisionVerdict {
  const refuse = (detail: string): PrecisionVerdict => ({ ok: false, reason: 'metadata-unavailable', detail });
  if (!isRecord(market)) return refuse('Market metadata is not a record');
  const sizeDecimals = market.supported_size_decimals, priceDecimals = market.supported_price_decimals;
  if (!validDecimals(sizeDecimals)) return refuse(`Invalid supported_size_decimals ${String(sizeDecimals)}`);
  if (!validDecimals(priceDecimals)) return refuse(`Invalid supported_price_decimals ${String(priceDecimals)}`);
  const minBase = market.min_base_amount, minQuoteValue = market.min_quote_amount;
  if (typeof minBase !== 'number' && typeof minBase !== 'string') return refuse('Missing min_base_amount');
  let minBaseAtoms: bigint;
  try { minBaseAtoms = units(minBase, sizeDecimals); } catch (error) { return refuse(`Invalid min_base_amount: ${message(error)}`); }
  if (minBaseAtoms <= 0n) return refuse('min_base_amount must be positive');
  if (typeof minQuoteValue !== 'number' && typeof minQuoteValue !== 'string') return refuse('Missing min_quote_amount');
  let minQuote: { digits: bigint; scale: number };
  try { minQuote = exactDecimal(minQuoteValue); } catch (error) { return refuse(`Invalid min_quote_amount: ${message(error)}`); }
  return { ok: true, precision: { sizeDecimals, priceDecimals, minBaseAtoms, minQuote } };
}

/**
 * Validate one Lighter orderBookDetails row for `marketId` at caller-supplied `now`. Only active, unfrozen perps with fresh,
 * well-formed metadata pass; the result is deeply frozen. `is_frozen` that is present and not `false` counts as frozen.
 */
export function parseLighterInstrument(row: unknown, options: { marketId: number; now: number; fetchedAt: number; maxAgeMs?: number }): InstrumentVerdict {
  const { marketId, now, fetchedAt, maxAgeMs = INSTRUMENT_MAX_AGE_MS } = options;
  if (!isRecord(row)) return { ok: false, reason: 'metadata-unavailable', detail: 'Instrument row is not a record' };
  if (!Number.isSafeInteger(marketId) || !Number.isSafeInteger(row.market_id) || row.market_id !== marketId) {
    return { ok: false, reason: 'metadata-unavailable', detail: `market_id ${String(row.market_id)} does not match ${String(marketId)}` };
  }
  if (typeof row.symbol !== 'string' || row.symbol.length === 0) return { ok: false, reason: 'metadata-unavailable', detail: 'Missing symbol' };
  if (row.status !== 'active' || row.market_type !== 'perp' || (row.is_frozen !== undefined && row.is_frozen !== false)) {
    return { ok: false, reason: 'market-inactive', detail: `status ${String(row.status)}, market_type ${String(row.market_type)}, is_frozen ${String(row.is_frozen)}` };
  }
  if (!Number.isFinite(now) || !Number.isFinite(fetchedAt) || !Number.isFinite(maxAgeMs) || maxAgeMs < 0 || now < fetchedAt || now - fetchedAt > maxAgeMs) {
    return { ok: false, reason: 'metadata-stale', detail: `fetchedAt ${String(fetchedAt)}, now ${String(now)}, maxAgeMs ${String(maxAgeMs)}` };
  }
  const signingSize = row.size_decimals, signingPrice = row.price_decimals;
  if (!validDecimals(signingSize) || !validDecimals(signingPrice)) {
    return { ok: false, reason: 'metadata-unavailable', detail: `Invalid signing decimals ${String(signingSize)}/${String(signingPrice)}` };
  }
  const verdict = precisionFromMarket(row);
  if (!verdict.ok) return verdict;
  const precision = Object.freeze({ ...verdict.precision, minQuote: Object.freeze({ ...verdict.precision.minQuote }) });
  return { ok: true, instrument: Object.freeze({
    symbol: row.symbol, marketId, precision, signing: Object.freeze({ sizeDecimals: signingSize, priceDecimals: signingPrice }),
    signingMatchesSupported: signingSize === precision.sizeDecimals && signingPrice === precision.priceDecimals, fetchedAt,
  }) };
}

/**
 * Round an order to the instrument: size floors, buy limits floor, sell limits ceil, so the result is never larger than asked
 * and never pays more than intended. Orders below the minimum base or quote amount are refused, never enlarged. The notional
 * check uses the rounded limit, or the exact reference price for market orders, compared as scale-aligned integers.
 */
export function roundOrder(intent: RoundingIntent, precision: InstrumentPrecision): RoundingVerdict {
  const { side, quantity, limitPrice, referencePrice } = intent, { sizeDecimals, priceDecimals, minBaseAtoms, minQuote } = precision;
  if (side !== 'buy' && side !== 'sell') throw new Error('Invalid side');
  checkDecimals(sizeDecimals); checkDecimals(priceDecimals);
  let quantityAtoms: bigint, reference: { digits: bigint; scale: number }, priceAtoms: bigint | undefined;
  try { quantityAtoms = floorAtoms(quantity, sizeDecimals); } catch (error) { return { ok: false, reason: 'invalid-quantity', detail: message(error) }; }
  try { reference = exactDecimal(referencePrice); } catch (error) { return { ok: false, reason: 'invalid-price', detail: `Reference price: ${message(error)}` }; }
  if (reference.digits === 0n) return { ok: false, reason: 'invalid-price', detail: 'Reference price must be positive' };
  if (limitPrice !== undefined) {
    try { priceAtoms = side === 'buy' ? floorAtoms(limitPrice, priceDecimals) : ceilAtoms(limitPrice, priceDecimals); }
    catch (error) { return { ok: false, reason: 'invalid-price', detail: `Limit price: ${message(error)}` }; }
    if (priceAtoms === 0n) return { ok: false, reason: 'invalid-price', detail: `Limit price ${String(limitPrice)} rounds to zero at ${priceDecimals} decimals` };
  }
  if (quantityAtoms === 0n || quantityAtoms < minBaseAtoms) {
    return { ok: false, reason: 'minimum-quantity', detail: `Quantity ${atomsToDecimal(quantityAtoms, sizeDecimals)} below venue minimum ${atomsToDecimal(minBaseAtoms, sizeDecimals)}` };
  }
  const price = priceAtoms === undefined ? reference : { digits: priceAtoms, scale: priceDecimals };
  if (quantityAtoms * price.digits * pow10(minQuote.scale) < minQuote.digits * pow10(sizeDecimals + price.scale)) {
    return { ok: false, reason: 'minimum-notional', detail: `Order value below venue minimum ${fixed(minQuote.digits, minQuote.scale)}` };
  }
  const rounded = { ok: true as const, quantity: atomsToDecimal(quantityAtoms, sizeDecimals), quantityAtoms };
  return priceAtoms === undefined ? rounded : { ...rounded, limitPrice: atomsToDecimal(priceAtoms, priceDecimals), priceAtoms };
}
