/** Shared exact settlement and cost checks for the archived IOC diagnostics. */
import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertSafePath } from '../src/path-safety';
import { matchIocWithFee } from '../src/paper-fee-matching';
import { units } from '../src/paper-math';
import { sha256Hex } from '../src/paper-release-manifest';

export type AuditFill = {
  side: 'buy' | 'sell';
  status: string;
  filledAtoms: string;
  quoteMicros: string;
  feeMicros: string;
  costVsMidMilliBps: number | null;
  costVsCandleMilliBps: number | null;
};
export type AuditLevel = { price: number; quantity: number };

export function readPinnedIocArtifact(path: string, pin: string, max: number) {
  const file = assertSafePath(resolve(path)), info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || info.size < 1 || info.size > max || !/^[a-f0-9]{64}$/.test(pin)) {
    throw new Error('Invalid or oversized pinned execution artifact');
  }
  const bytes = readFileSync(file);
  if (bytes.length !== info.size || sha256Hex(bytes) !== pin) throw new Error(`Execution artifact differs from its pin: ${path}`);
  return bytes;
}

// Prices are scaled to 8 decimals and twicePrice keeps the exact half tick.
function adverseCost(quote: string, filledAtoms: string, twicePrice: bigint, direction: AuditFill['side']) {
  const expected = BigInt(filledAtoms) * twicePrice * 1_000_000n;
  const actual = BigInt(quote) * 2n * 10n ** 13n;
  const difference = direction === 'buy' ? actual - expected : expected - actual;
  return { expected, difference };
}

function roundedCost(fill: AuditFill, twicePrice: bigint) {
  const { expected, difference } = adverseCost(fill.quoteMicros, fill.filledAtoms, twicePrice, fill.side);
  const delta = difference * 10_000_000n, magnitude = delta < 0 ? -delta : delta;
  return Number(((2n * magnitude + expected) / (2n * expected)) * (delta < 0 ? -1n : 1n));
}

export function withinIocCost(fill: AuditFill, twicePrice: bigint, maximumBps: number) {
  const { expected, difference } = adverseCost(fill.quoteMicros, fill.filledAtoms, twicePrice, fill.side);
  return expected > 0n && difference * 10_000n <= expected * BigInt(maximumBps);
}

export function verifyAuditFill(fill: AuditFill, requested: number, levels: AuditLevel[], marketMidTwice: bigint, candleTwice: bigint) {
  let matched: ReturnType<typeof matchIocWithFee>;
  try { matched = matchIocWithFee(fill.side, requested, levels, 5, 1, 0); }
  catch (error) {
    if ((error as Error).message !== 'No executable depth' || fill.status !== 'no-depth' ||
        fill.filledAtoms !== '0' || fill.quoteMicros !== '0' || fill.feeMicros !== '0' ||
        fill.costVsMidMilliBps !== null || fill.costVsCandleMilliBps !== null) throw error;
    return;
  }
  const filledAtoms = units(matched.filled, 5).toString(), status = filledAtoms === units(requested, 5).toString() ? 'filled' : 'partial';
  if (fill.status !== status || fill.filledAtoms !== filledAtoms || fill.quoteMicros !== matched.quoteMicros || fill.feeMicros !== matched.feeMicros ||
      fill.costVsMidMilliBps !== roundedCost(fill, marketMidTwice) || fill.costVsCandleMilliBps !== roundedCost(fill, candleTwice)) {
    throw new Error('IOC matcher disagrees with a sampled fill');
  }
}
