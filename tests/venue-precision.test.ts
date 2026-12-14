import { describe, expect, test } from 'bun:test';
import {
  atomsToDecimal, budgetQuantityAtoms, ceilAtoms, exactDecimal, floorAtoms, INSTRUMENT_MAX_AGE_MS, parseLighterInstrument, precisionFromMarket,
  roundOrder, scaleQuantityAtoms, type InstrumentPrecision,
} from '../src/venue-precision';

// Isolation: pure module, no store, fetch or clock. Every vector is an exact decimal string or a finite number.

/** Independent exact comparison for plain decimal strings (test-side, does not use the module under test). */
function compare(a: string, b: string): number {
  const parse = (text: string) => { const [whole, fraction = ''] = text.split('.'); return { digits: BigInt(whole + fraction || '0'), scale: fraction.length }; };
  const x = parse(a), y = parse(b), scale = Math.max(x.scale, y.scale);
  const left = x.digits * 10n ** BigInt(scale - x.scale), right = y.digits * 10n ** BigInt(scale - y.scale);
  return left === right ? 0 : left < right ? -1 : 1;
}

const BTC = { symbol: 'BTC', market_id: 1, market_type: 'perp', status: 'active', is_frozen: false, size_decimals: 5, price_decimals: 1,
  supported_size_decimals: 5, supported_price_decimals: 1, supported_quote_decimals: 6, min_base_amount: '0.00020', min_quote_amount: '10.000000' };
const FLEET_FIXTURE = { symbol: 'BTC', market_id: 0, supported_price_decimals: 2, supported_size_decimals: 4, min_base_amount: 0.001, min_quote_amount: 10 };
const NOW = 1_800_000_000_000;
const precision = (overrides: Partial<InstrumentPrecision> = {}): InstrumentPrecision =>
  ({ sizeDecimals: 4, priceDecimals: 2, minBaseAtoms: 10n, minQuote: { digits: 10n, scale: 0 }, ...overrides });

describe('exactDecimal', () => {
  test.each([
    ['0.01230', 1230n, 5], [0.001, 1n, 3], [1e-7, 1n, 7], ['.5', 5n, 1], [57, 57n, 0], ['0', 0n, 0], ['1.5e-3', 15n, 4], ['123.456', 123456n, 3],
  ] as const)('%p -> digits %p scale %p', (value, digits, scale) => {
    expect(exactDecimal(value)).toEqual({ digits, scale });
  });
  test.each([
    [-1], [Number.NaN], [Number.POSITIVE_INFINITY], ['1e5'], [' 1'], ['1,0'], [''], ['1.'], ['-0.5'], ['+1'], ['0x10'], [1e21], ['1'.repeat(41)],
    ['0.' + '1'.repeat(19)], ['1e-19'], ['1e-99999999'], [null], [undefined], [true],
  ] as const)('refuses %p', value => {
    expect(() => exactDecimal(value as any)).toThrow('Invalid decimal');
  });
  test('accepts exactly 40 characters and scale 18', () => {
    expect(exactDecimal('0.' + '1'.repeat(18)).scale).toBe(18);
    expect(exactDecimal('1'.repeat(40)).digits).toBe(BigInt('1'.repeat(40)));
  });
});

describe('floorAtoms and ceilAtoms', () => {
  test.each([
    ['0.123456', 5, 12345n, 12346n], ['0.123451', 5, 12345n, 12346n], ['0.12345', 5, 12345n, 12345n], ['7', 0, 7n, 7n], ['7.9', 0, 7n, 8n],
    ['0.5', 3, 500n, 500n], [0.001, 3, 1n, 1n], ['0.0000001', 2, 0n, 1n], ['0', 4, 0n, 0n],
  ] as const)('%p at %p decimals -> floor %p ceil %p', (value, decimals, floor, ceil) => {
    expect(floorAtoms(value, decimals)).toBe(floor);
    expect(ceilAtoms(value, decimals)).toBe(ceil);
  });
  test('ceilAtoms(0.123451, 5) is 12346n', () => { expect(ceilAtoms('0.123451', 5)).toBe(12346n); });
  test.each([[-1], [9], [1.5], [Number.NaN]])('decimals %p is refused', decimals => {
    expect(() => floorAtoms('1', decimals)).toThrow('Invalid precision');
    expect(() => ceilAtoms('1', decimals)).toThrow('Invalid precision');
  });
  test('malformed values are refused', () => {
    expect(() => floorAtoms('abc', 2)).toThrow('Invalid decimal');
    expect(() => ceilAtoms(-0.5, 2)).toThrow('Invalid decimal');
  });
});

describe('atomsToDecimal', () => {
  test.each([[1230n, 5, '0.01230'], [57n, 0, '57'], [0n, 2, '0.00'], [123456n, 3, '123.456'], [5n, 8, '0.00000005']] as const)('%p at %p -> %p', (atoms, decimals, text) => {
    expect(atomsToDecimal(atoms, decimals)).toBe(text);
  });
  test('round trips with floorAtoms', () => { expect(floorAtoms(atomsToDecimal(98765n, 4), 4)).toBe(98765n); });
  test('negative atoms and bad decimals are refused', () => {
    expect(() => atomsToDecimal(-1n, 2)).toThrow();
    expect(() => atomsToDecimal(1n, 9)).toThrow('Invalid precision');
  });
});

describe('budgetQuantityAtoms', () => {
  test('57 / 100 at 4 decimals is 5700 atoms, one atom above the float floor', () => {
    expect(Math.floor((57 / 100) * 10 ** 4)).toBe(5699);
    expect(budgetQuantityAtoms(57, 100, 4)).toBe(5700n);
  });
  test.each([[29, 100, 2, 29n], ['100', '30000.5', 5, 333n], ['10', '3', 0, 3n], ['0', '5', 4, 0n], ['1000', '0.07', 2, 1428571n]] as const)(
    '%p / %p at %p -> %p', (budget, price, decimals, atoms) => { expect(budgetQuantityAtoms(budget, price, decimals)).toBe(atoms); });
  test('never exceeds the budget', () => {
    for (const [budget, price] of [['57', '100'], ['99.99', '3.33'], ['10', '30123.7'], ['1', '0.3']]) {
      const atoms = budgetQuantityAtoms(budget, price, 4);
      const spentTimes10k = atoms * exactDecimal(price).digits, budgetScaled = exactDecimal(budget).digits;
      const p = exactDecimal(price).scale, b = exactDecimal(budget).scale;
      expect(spentTimes10k * 10n ** BigInt(b)).toBeLessThanOrEqual(budgetScaled * 10n ** BigInt(4 + p));
      expect((atoms + 1n) * exactDecimal(price).digits * 10n ** BigInt(b)).toBeGreaterThan(budgetScaled * 10n ** BigInt(4 + p));
    }
  });
  test('zero, negative or malformed prices are refused', () => {
    expect(() => budgetQuantityAtoms(57, 0, 4)).toThrow('Invalid price');
    expect(() => budgetQuantityAtoms(57, '0.000', 4)).toThrow('Invalid price');
    expect(() => budgetQuantityAtoms(57, -1, 4)).toThrow();
    expect(() => budgetQuantityAtoms(-1, 100, 4)).toThrow('Invalid decimal');
    expect(() => budgetQuantityAtoms(1, 1, 9)).toThrow('Invalid precision');
  });
});

describe('scaleQuantityAtoms', () => {
  test.each([[0.03, 0.5, 5, 1500n], ['0.0123', '1', 4, 123n], ['0.0123', '0.333', 4, 40n], ['1', '0', 3, 0n], ['0.00001', '0.5', 5, 0n]] as const)(
    '%p x %p at %p -> %p', (quantity, fraction, decimals, atoms) => { expect(scaleQuantityAtoms(quantity, fraction, decimals)).toBe(atoms); });
  test('a fraction above 1 is refused so a reduction is never enlarged', () => {
    expect(() => scaleQuantityAtoms('0.5', '1.0001', 4)).toThrow('Invalid fraction');
  });
  test('malformed inputs are refused', () => {
    expect(() => scaleQuantityAtoms(-0.1, 0.5, 4)).toThrow('Invalid decimal');
    expect(() => scaleQuantityAtoms(0.1, Number.NaN, 4)).toThrow('Invalid decimal');
  });
});

describe('precisionFromMarket', () => {
  test('accepts the Fleet fixture with numeric minimums', () => {
    expect(precisionFromMarket(FLEET_FIXTURE)).toEqual({ ok: true, precision: { sizeDecimals: 4, priceDecimals: 2, minBaseAtoms: 10n, minQuote: { digits: 10n, scale: 0 } } });
  });
  test('accepts Lighter string minimums', () => {
    expect(precisionFromMarket(BTC)).toEqual({ ok: true, precision: { sizeDecimals: 5, priceDecimals: 1, minBaseAtoms: 20n, minQuote: { digits: 10_000_000n, scale: 6 } } });
  });
  test.each([
    ['not a record', null], ['array', []], ['string', 'BTC'],
    ['missing size decimals', { ...FLEET_FIXTURE, supported_size_decimals: undefined }], ['fractional size decimals', { ...FLEET_FIXTURE, supported_size_decimals: 2.5 }],
    ['negative size decimals', { ...FLEET_FIXTURE, supported_size_decimals: -1 }], ['size decimals 9', { ...FLEET_FIXTURE, supported_size_decimals: 9 }],
    ['string price decimals', { ...FLEET_FIXTURE, supported_price_decimals: '2' }], ['price decimals 9', { ...FLEET_FIXTURE, supported_price_decimals: 9 }],
    ['zero min base', { ...FLEET_FIXTURE, min_base_amount: 0 }], ['negative min base', { ...FLEET_FIXTURE, min_base_amount: -0.001 }],
    ['min base finer than size decimals', { ...FLEET_FIXTURE, min_base_amount: '0.00001' }], ['missing min base', { ...FLEET_FIXTURE, min_base_amount: undefined }],
    ['malformed min base', { ...FLEET_FIXTURE, min_base_amount: '1e5' }], ['boolean min base', { ...FLEET_FIXTURE, min_base_amount: true }],
    ['negative min quote', { ...FLEET_FIXTURE, min_quote_amount: -10 }], ['malformed min quote', { ...FLEET_FIXTURE, min_quote_amount: '10 USD' }],
    ['missing min quote', { ...FLEET_FIXTURE, min_quote_amount: undefined }], ['null min quote', { ...FLEET_FIXTURE, min_quote_amount: null }],
  ])('refuses %s', (_label, market) => {
    const verdict = precisionFromMarket(market as any);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) { expect(verdict.reason).toBe('metadata-unavailable'); expect(typeof verdict.detail).toBe('string'); }
  });
  test('min base with zero padding beyond size decimals is exact', () => {
    const verdict = precisionFromMarket({ ...FLEET_FIXTURE, min_base_amount: '0.001000' });
    expect(verdict.ok && verdict.precision.minBaseAtoms).toBe(10n);
  });
});

describe('parseLighterInstrument', () => {
  const options = { marketId: 1, now: NOW, fetchedAt: NOW - 1_000 };
  test('INSTRUMENT_MAX_AGE_MS mirrors the Paper metadata bound', () => { expect(INSTRUMENT_MAX_AGE_MS).toBe(120_000); });
  test('parses an active perp row into a frozen instrument', () => {
    const verdict = parseLighterInstrument(BTC, options);
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.instrument).toEqual({ symbol: 'BTC', marketId: 1, precision: { sizeDecimals: 5, priceDecimals: 1, minBaseAtoms: 20n, minQuote: { digits: 10_000_000n, scale: 6 } },
      signing: { sizeDecimals: 5, priceDecimals: 1 }, signingMatchesSupported: true, fetchedAt: NOW - 1_000 });
    expect(Object.isFrozen(verdict.instrument)).toBe(true);
    expect(Object.isFrozen(verdict.instrument.precision)).toBe(true);
    expect(Object.isFrozen(verdict.instrument.signing)).toBe(true);
  });
  test('reports signing decimals that differ from supported decimals', () => {
    const verdict = parseLighterInstrument({ ...BTC, size_decimals: 6, price_decimals: 2 }, options);
    expect(verdict.ok && verdict.instrument.signingMatchesSupported).toBe(false);
    expect(verdict.ok && verdict.instrument.signing).toEqual({ sizeDecimals: 6, priceDecimals: 2 });
  });
  test('age exactly at the bound is accepted; a custom bound is honoured', () => {
    expect(parseLighterInstrument(BTC, { ...options, fetchedAt: NOW - 120_000 }).ok).toBe(true);
    expect(parseLighterInstrument(BTC, { ...options, fetchedAt: NOW - 5_001, maxAgeMs: 5_000 }).ok).toBe(false);
  });
  test.each([
    ['not a record', null, {}, 'metadata-unavailable'], ['array row', [BTC], {}, 'metadata-unavailable'],
    ['market id mismatch', { ...BTC, market_id: 2 }, {}, 'metadata-unavailable'], ['string market id', { ...BTC, market_id: '1' }, {}, 'metadata-unavailable'],
    ['unsafe market id', { ...BTC, market_id: 2 ** 53 }, { marketId: 2 ** 53 }, 'metadata-unavailable'], ['missing symbol', { ...BTC, symbol: '' }, {}, 'metadata-unavailable'],
    ['inactive', { ...BTC, status: 'inactive' }, {}, 'market-inactive'], ['missing status', { ...BTC, status: undefined }, {}, 'market-inactive'],
    ['spot market', { ...BTC, market_type: 'spot' }, {}, 'market-inactive'], ['binary options', { ...BTC, market_type: 'binary_options' }, {}, 'market-inactive'],
    ['frozen', { ...BTC, is_frozen: true }, {}, 'market-inactive'], ['frozen as non-boolean', { ...BTC, is_frozen: 1 }, {}, 'market-inactive'],
    ['stale', BTC, { fetchedAt: NOW - 120_001 }, 'metadata-stale'], ['fetched in the future', BTC, { fetchedAt: NOW + 1 }, 'metadata-stale'],
    ['non-finite now', BTC, { now: Number.NaN }, 'metadata-stale'], ['non-finite fetchedAt', BTC, { fetchedAt: Number.POSITIVE_INFINITY }, 'metadata-stale'],
    ['negative max age', BTC, { maxAgeMs: -1 }, 'metadata-stale'],
    ['bad supported decimals', { ...BTC, supported_size_decimals: 2.5 }, {}, 'metadata-unavailable'], ['missing signing decimals', { ...BTC, size_decimals: undefined }, {}, 'metadata-unavailable'],
    ['signing decimals out of range', { ...BTC, price_decimals: 9 }, {}, 'metadata-unavailable'], ['zero min base', { ...BTC, min_base_amount: '0' }, {}, 'metadata-unavailable'],
    ['malformed min quote', { ...BTC, min_quote_amount: 'ten' }, {}, 'metadata-unavailable'],
  ])('refuses %s', (_label, row, override, reason) => {
    const verdict = parseLighterInstrument(row as any, { ...options, ...override });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) { expect(verdict.reason).toBe(reason as any); expect(typeof verdict.detail).toBe('string'); }
  });
});

describe('roundOrder', () => {
  test('size floors; buy limit floors; sell limit ceils', () => {
    expect(roundOrder({ side: 'buy', quantity: '0.123456', limitPrice: '30000.129', referencePrice: '30000' }, precision()))
      .toEqual({ ok: true, quantity: '0.1234', quantityAtoms: 1234n, limitPrice: '30000.12', priceAtoms: 3000012n });
    expect(roundOrder({ side: 'sell', quantity: '0.123456', limitPrice: '30000.121', referencePrice: '30000' }, precision()))
      .toEqual({ ok: true, quantity: '0.1234', quantityAtoms: 1234n, limitPrice: '30000.13', priceAtoms: 3000013n });
  });
  test('market orders carry no limit and use the exact reference price for the notional check', () => {
    const verdict = roundOrder({ side: 'buy', quantity: 0.001, referencePrice: '10000' }, precision());
    expect(verdict).toEqual({ ok: true, quantity: '0.0010', quantityAtoms: 10n });
    expect(roundOrder({ side: 'buy', quantity: 0.001, referencePrice: '9999.99' }, precision())).toMatchObject({ ok: false, reason: 'minimum-notional' });
  });
  test('the notional check uses the rounded limit, not the input limit', () => {
    // 0.001 x 10000.009 rounds the buy limit down to 10000.00 (= 10 exactly, passes); a sell of 9999.981 ceils to 9999.99 (< 10, refused).
    expect(roundOrder({ side: 'buy', quantity: '0.001', limitPrice: '10000.009', referencePrice: '1' }, precision()).ok).toBe(true);
    expect(roundOrder({ side: 'buy', quantity: '0.001', limitPrice: '9999.999', referencePrice: '1' }, precision())).toMatchObject({ ok: false, reason: 'minimum-notional' });
    expect(roundOrder({ side: 'sell', quantity: '0.001', limitPrice: '9999.981', referencePrice: '1' }, precision())).toMatchObject({ ok: false, reason: 'minimum-notional' });
  });
  test('minimum notional compares exactly at a fractional minimum quote', () => {
    const p = precision({ minBaseAtoms: 1n, minQuote: { digits: 10_500_000n, scale: 6 } });
    expect(roundOrder({ side: 'buy', quantity: '0.0105', referencePrice: '1000' }, p).ok).toBe(true);
    expect(roundOrder({ side: 'buy', quantity: '0.0104', referencePrice: '1000' }, p)).toMatchObject({ ok: false, reason: 'minimum-notional' });
  });
  test.each([
    ['rounds to zero', { side: 'buy', quantity: '0.00009', referencePrice: '100000' }, 'minimum-quantity'],
    ['below minimum base', { side: 'sell', quantity: '0.0009', referencePrice: '100000' }, 'minimum-quantity'],
    ['malformed quantity', { side: 'buy', quantity: 'abc', referencePrice: '100' }, 'invalid-quantity'],
    ['negative quantity', { side: 'buy', quantity: -1, referencePrice: '100' }, 'invalid-quantity'],
    ['NaN quantity', { side: 'buy', quantity: Number.NaN, referencePrice: '100' }, 'invalid-quantity'],
    ['zero reference price', { side: 'buy', quantity: '1', referencePrice: '0' }, 'invalid-price'],
    ['malformed reference price', { side: 'buy', quantity: '1', referencePrice: 'x' }, 'invalid-price'],
    ['zero limit', { side: 'buy', quantity: '1', limitPrice: '0', referencePrice: '100' }, 'invalid-price'],
    ['buy limit floors to zero', { side: 'buy', quantity: '1', limitPrice: '0.001', referencePrice: '100' }, 'invalid-price'],
    ['malformed limit', { side: 'sell', quantity: '1', limitPrice: '1e3', referencePrice: '100' }, 'invalid-price'],
  ])('refuses %s', (_label, intent, reason) => {
    const verdict = roundOrder(intent as any, precision());
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) { expect(verdict.reason).toBe(reason as any); expect(typeof verdict.detail).toBe('string'); }
  });
  test('an order is never enlarged and never pays more than intended', () => {
    const p = precision({ minBaseAtoms: 1n, minQuote: { digits: 0n, scale: 0 } });
    for (const quantity of ['0.00011', '0.12349', '1', '0.99999', '3.14159265', '0.0001']) for (const limit of ['0.019', '1.005', '30000.129', '99999.999', '42']) {
      for (const side of ['buy', 'sell'] as const) {
        const verdict = roundOrder({ side, quantity, limitPrice: limit, referencePrice: limit }, p);
        expect(verdict.ok).toBe(true);
        if (!verdict.ok) continue;
        expect(compare(verdict.quantity, quantity)).toBeLessThanOrEqual(0);
        if (side === 'buy') expect(compare(verdict.limitPrice!, limit)).toBeLessThanOrEqual(0);
        else expect(compare(verdict.limitPrice!, limit)).toBeGreaterThanOrEqual(0);
      }
    }
  });
});
