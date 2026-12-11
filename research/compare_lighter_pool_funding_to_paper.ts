/** Offline arithmetic diagnostic over four independently pinned BTC public-pool reports. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fundingPayment } from '../src/paper-ledger';
import { units } from '../src/paper-math';
import { sha256Hex } from '../src/paper-release-manifest';
import { inspectLighterFundingEvidence } from '../scripts/inspect-lighter-funding-evidence';

const sources = [
  ['23c7682f-5297-4028-b5cd-802ed694f257', 'b5c664db49234e7f72ec3f0304b25c8e64f22112754da845c0d654dc4b5e151a'],
  ['c7b5e44b-6d29-4e20-9943-32fb23a4ab37', '303fae5f70b330f97ccb1c0ff57ae324d732d11f32504ba74e372437df746dcf'],
  ['b26a3343-6977-4c81-b207-d8d6fff040c7', '2a0ca5407d332c532327c0d04ca517012422b0a4b37b7c5439a72db72d364955'],
  ['d5ebca81-2dbc-4997-af5c-7c5543fd74eb', '0fa24d8f1481b83e81e8f7ffb2f81af62b5d6f6967c605aaa39cf086896722c9'],
];
const unique = new Map<number, { fundingId: number; pool: number; paperMicros: string; reportedMicros: string }>();
const receipts = sources.map(([name, pin]) => {
  const directory = join('data', 'funding-evidence', name);
  const verified = inspectLighterFundingEvidence(directory, pin);
  const bytes = readFileSync(join(directory, 'report.json'));
  if (sha256Hex(bytes) !== pin) throw new Error('Pool report changed after inspection');
  const report = JSON.parse(bytes.toString('utf8'));
  if (verified.candidateConsistent !== verified.rows) throw new Error('Unexpected inconsistent or missing candidate input');
  for (const row of report.comparisons) {
    const quantity = units(row.positionSize, 8) * (row.positionSide === 'long' ? 1n : -1n);
    const paper = fundingPayment(quantity, row.publicValue, row.publicDirection);
    const actual = units(row.accountChange.replace(/^-/, ''), 6) * (row.accountChange.startsWith('-') ? -1n : 1n);
    const observation = { fundingId: row.fundingId, pool: report.pool.accountIndex, paperMicros: paper.toString(), reportedMicros: actual.toString() };
    const prior = unique.get(row.timestamp);
    if (prior && JSON.stringify(prior) !== JSON.stringify(observation)) throw new Error('Public-pool observation changed across reads');
    unique.set(row.timestamp, observation);
  }
  return { directory: name, reportSha256: pin, observations: verified.rows };
});
const rows = [...unique].sort(([a], [b]) => a - b).map(([timestamp, observation]) => ({
  timestamp, ...observation, reportedMinusPaperMicros: (BigInt(observation.reportedMicros) - BigInt(observation.paperMicros)).toString(),
}));
const differences: Record<string, number> = {};
for (const { reportedMinusPaperMicros: delta } of rows) differences[delta] = (differences[delta] ?? 0) + 1;
console.log(JSON.stringify({ receipts, distinctHours: rows.length, differences, rows, venueRoundingVerified: false, authenticatedOperatorSettlement: false }, null, 2));
