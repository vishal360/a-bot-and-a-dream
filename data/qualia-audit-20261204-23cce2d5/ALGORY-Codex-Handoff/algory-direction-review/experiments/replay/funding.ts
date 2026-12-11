import { writeFileSync } from 'node:fs';
import { fundingPayment, markedMicros, paperBalance, type FundingEvent } from '../../upstream/src/paper-ledger';
import { replayFundingDigest, validateFundingHistory, type FundingHistoryInput } from '../../upstream/src/replay-funding';

const boundary = Date.UTC(2026, 0, 1, 1), hour = boundary / 1000;
const time = (offset: number) => new Date(boundary + offset).toISOString();
const market = { market_id: 1, symbol: 'BTC' };
const body = { version: 1 as const, market: { marketId: 1, symbol: 'BTC' }, resolution: '1h' as const, from: hour, to: hour,
  observedAt: hour + 3600, source: 'https://fixture.invalid/fundings', rows: [{ timestamp: hour, value: '0.03333333', direction: 'long' as const }] };
const seal = (x: typeof body): FundingHistoryInput => ({ ...x, sourceDigest: replayFundingDigest(x) });
const good = seal(body);
const failure = (test: () => unknown) => {
  try { test(); return null; } catch (e) { return (e as Error).message; }
};
const admission = Object.fromEntries(Object.entries({
  complete: good, missing: seal({ ...body, rows: [] }), duplicate: seal({ ...body, rows: [...body.rows, ...body.rows] }),
  nonfinal: seal({ ...body, observedAt: hour + 3599 }), wrong_market: seal({ ...body, market: { marketId: 2, symbol: 'BTC' } }),
  excess_precision: seal({ ...body, rows: [{ ...body.rows[0], value: '0.033333331' }] }),
  explicit_zero: seal({ ...body, rows: [{ ...body.rows[0], value: '0' }] }),
  bad_digest: { ...good, rows: [{ ...body.rows[0], value: '0.03333334' }] },
}).map(([name, input]) => [name, failure(() => validateFundingHistory(input, market, hour, hour))]));
if (Object.entries(admission).some(([name, error]) => (error === null) !== ['complete', 'explicit_zero'].includes(name))) throw new Error('Funding admission invariant');
const fundingUnknown = validateFundingHistory(undefined, market, hour, hour).coverage;
if (fundingUnknown.status !== 'unknown' || fundingUnknown.economicModelComplete) throw new Error('Missing evidence became zero');

const value = '0.03333333';
const amount = 1_000_000n;
const directionCases = ['long', 'short'].flatMap(side => [amount, -amount, 0n].map(quantity => ({
  quantityAtoms: quantity.toString(), payer: side, paymentMicros: fundingPayment(quantity, value, side as 'long' | 'short').toString(),
})));
if (directionCases.map(r => r.paymentMicros).join(',') !== '-334,333,0,333,-334,0') throw new Error('Funding sign and floor invariant');

function ledger(offset: number, capital: number) {
  const positionAtoms = offset < 0 ? amount : 0n;
  const event: FundingEvent = { version: 1, id: 'fixture-funding', marketId: 1, symbol: 'BTC-USD',
    timestamp: hour, time: time(0), recordedAt: time(3600000), rate: '0.0001', valuePerUnit: value, direction: 'long',
    positionAtoms: positionAtoms.toString(), paymentMicros: fundingPayment(positionAtoms, value, 'long').toString(), source: 'fixture', raw: null, sha256: 'fixture' };
  const fill = { id: 'fixture-fill', account: 'paper-mainnet', symbol: 'BTC-USD', botId: 'orion', multiplier: 1,
    time: time(offset), side: 'buy', quantity: 0.01, settlement: { version: 2, effect: 'open', leverage: 3,
      quantityAtoms: amount.toString(), quoteMicros: '1234567', feeMicros: '31' } } as Parameters<typeof paperBalance>[0][number];
  const b = paperBalance([fill], capital, { funding: [event] });
  return { offsetMs: offset, positionAtFundingAtoms: event.positionAtoms, paymentMicros: b.funding.toString(),
    marginMicros: b.inventory.get('BTC-USD')?.margin.toString(), cashMicros: b.cash.toString() };
}
const boundaryCases = [-1, 0, 1].map(offset => ledger(offset, 1));
if (boundaryCases.map(r => r.cashMicros).join(',') !== '588112,588446,588446' || boundaryCases.some(r => r.marginMicros !== '411523')) throw new Error('Collateral/ordering invariant');
const cashRefusal = failure(() => ledger(-1, 0.411553));
if (cashRefusal !== 'Paper ledger negative cash') throw new Error('Expected exact one-micro insufficiency');
const exactCash = ledger(-1, 0.411554);
if (exactCash.cashMicros !== '-334') throw new Error('Delayed funding debit must not erase committed opening');
const settlementClockStress = {
  offsetMs: 125, openedAfterNominalMs: 100, closedAfterNominalMs: 150, nominalPaymentMicros: '0',
  receiptTimePaymentMicros: fundingPayment(amount, value, 'long').toString(),
};
const proxyCases = [
  { name: 'negative_control', mark: 100_000, candleClose: 100_000 },
  { name: 'proxy_above_mark', mark: 100_000, candleClose: 100_250 },
  { name: 'proxy_below_mark', mark: 100_000, candleClose: 99_500 },
].map(({ name, mark, candleClose }) => ({ name, mark, candleClose,
  valuationErrorMicros: (markedMicros(amount, candleClose) - markedMicros(amount, mark)).toString(),
  hypotheticalMarkScaledFundingErrorMicros: (fundingPayment(amount, (candleClose / 1000).toFixed(3), 'long') -
    fundingPayment(amount, (mark / 1000).toFixed(3), 'long')).toString(), basisErrorBps: (candleClose - mark) * 10000 / mark }));
if (proxyCases.map(r => r.valuationErrorMicros).join(',') !== '0,2500000,-5000000' ||
    proxyCases.map(r => r.hypotheticalMarkScaledFundingErrorMicros).join(',') !== '0,-2500,5000') throw new Error('Proxy arithmetic');
writeFileSync(process.argv[2], JSON.stringify({ admission, fundingUnknown, directionCases, boundaryCases, cashRefusal, exactCash, settlementClockStress, proxyCases }, null, 2) + '\n');
console.log('funding admission cases:', Object.keys(admission).length);
