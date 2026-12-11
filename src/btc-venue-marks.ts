/** Exact inputs for prospective common-mark valuation. Archive provenance is verified separately. */
import { units } from './paper-math';
import { btcPriceAt } from './btc-valuation';

export const BTC_VENUE_MARK_POLICY = 'causal-lighter-venue-mark-v1';
export const BTC_VENUE_MARK_HOUR_MS = 3_600_000;
const hex = /^[a-f0-9]{64}$/;
const capture = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?:-r[1-9]\d*)?$/;
const positiveDecimal = /^\d{1,16}(?:\.\d{1,8})?$/;

export type BtcVenueMark = { receivedMs: number; publicationMs: number; price: string;
  captureId: string; fileSha256: string; frame: number };
export type BtcVenueMarkPoint = { t: number; observation: BtcVenueMark | null };
export type BtcVenueMarkGrid = { policy: typeof BTC_VENUE_MARK_POLICY; points: BtcVenueMarkPoint[] };

const fields = (value: unknown, names: string[]) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));

export function validateBtcVenueMarkGrid(raw: unknown, window: { fromMs: number; toMs: number }, maxAgeMs: number): BtcVenueMarkGrid {
  const grid = raw as BtcVenueMarkGrid;
  const periods = (window.toMs - window.fromMs) / BTC_VENUE_MARK_HOUR_MS;
  if (!fields(grid, ['policy', 'points']) || grid.policy !== BTC_VENUE_MARK_POLICY || !Array.isArray(grid.points) ||
      !Number.isSafeInteger(periods) || periods < 1 || periods > 750 || grid.points.length !== periods ||
      !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1 || maxAgeMs > 5000) throw new Error('Venue marks require the complete committed hourly grid');
  let prior: BtcVenueMark | null = null;
  for (const [index, point] of grid.points.entries()) {
    const t = window.fromMs + (index + 1) * BTC_VENUE_MARK_HOUR_MS;
    if (!fields(point, ['t', 'observation']) || point.t !== t) throw new Error('Venue mark boundary differs from the committed hourly grid');
    const row = point.observation;
    if (row === null) continue;
    if (!fields(row, ['receivedMs', 'publicationMs', 'price', 'captureId', 'fileSha256', 'frame']) ||
        !Number.isSafeInteger(row.receivedMs) || row.receivedMs < window.fromMs || row.receivedMs >= window.toMs ||
        !Number.isSafeInteger(row.publicationMs) || row.publicationMs < 1 || !btcPriceAt(row, t, maxAgeMs) ||
        typeof row.price !== 'string' || !positiveDecimal.test(row.price) || units(row.price, 8) <= 0n ||
        typeof row.captureId !== 'string' || !capture.test(row.captureId) || row.captureId.length > 48 ||
        typeof row.fileSha256 !== 'string' || !hex.test(row.fileSha256) ||
        !Number.isSafeInteger(row.frame) || row.frame < 1 || row.frame > 2000 ||
        (prior && (row.receivedMs <= prior.receivedMs || row.publicationMs < prior.publicationMs))) {
      throw new Error(`Invalid causal venue mark at ${t}`);
    }
    prior = row;
  }
  return grid;
}
