import { expect, test } from 'bun:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { btcHoldoutReviewBytes, verifyBtcHoldoutReview, verifyBtcSettlementEvidence } from '../src/btc-holdout-qualification';
import { canonicalBytes, sha256Hex } from '../src/paper-release-manifest';

import { settlementFixture, settlementBefore as before } from './fixtures/btc-holdout-review';

test('settlement corroboration verifies 48 hours with signed inventory and an informative boundary fill', () => {
  const material = settlementFixture();
  expect(verifyBtcSettlementEvidence(material, sha256Hex(material.manifest), before)).toMatchObject({ boundaries: 48, accountRows: 32, finalityLagSeconds: 3600 });
  const wrongOrder = settlementFixture({ alter: row => row.funding_id === 1 ? { ...row, change: '-0.15', position_size: '1.5' } : row });
  expect(() => verifyBtcSettlementEvidence(wrongOrder, sha256Hex(wrongOrder.manifest), before)).toThrow('Account funding disagrees');
  const discount = settlementFixture({ alter: row => ({ ...row, discount: '0.01' }) });
  expect(() => verifyBtcSettlementEvidence(discount, sha256Hex(discount.manifest), before)).toThrow('Account funding disagrees');
  expect(() => verifyBtcSettlementEvidence({ ...material, pages: wrongOrder.pages }, sha256Hex(material.manifest), before)).toThrow('exact-byte pin');
});

test.each([
  ['long payer with a negative rate', 1, '-0.000125'],
  ['short payer with a positive rate', 7, '0.000125'],
  ['short payer with a one-unit magnitude error at 18 decimal places', 7, '-0.000125000000000001'],
  ['account rate expressed as a percent', 1, '0.0125'],
  ['zero public percent with a nonzero account rate', 5, '0.000000000000000001'],
] as const)('rejects a matched settlement row: %s', (_, fundingId, rate) => {
  const material = settlementFixture({ alter: row => row.funding_id === fundingId ? { ...row, rate } : row });
  expect(() => verifyBtcSettlementEvidence(material, sha256Hex(material.manifest), before)).toThrow('Account funding rate');
});

function verifyPagedFixture(cursors: readonly (string | null | undefined)[], includeContext = false) {
  const material = settlementFixture();
  const { position_fundings: rows } = JSON.parse(new TextDecoder().decode(material.pages[0]));
  if (includeContext) {
    rows.push({ ...rows[0], timestamp: rows[0].timestamp - 3600, funding_id: 1000 });
  }
  const pages = cursors.map((cursor, index) => canonicalBytes({
    code: 200, ...(cursor === undefined ? {} : { next_cursor: cursor }),
    position_fundings: rows.slice(index * 2, index === cursors.length - 1 ? rows.length : (index + 1) * 2),
  }));
  const manifest = canonicalBytes({ ...JSON.parse(new TextDecoder().decode(material.manifest)), pageSha256: pages.map(sha256Hex) });
  return verifyBtcSettlementEvidence({ ...material, pages, manifest }, sha256Hex(manifest), before);
}

test.each([undefined, '', null])('accepts a pinned continuation followed by terminal %p', terminal => {
  expect(verifyPagedFixture(['cursor-a', terminal]).accountRows).toBe(32);
});

test('counts only retained account rows compared at sampled boundaries', () => {
  expect(verifyPagedFixture(['cursor-a', ''], true)).toMatchObject({ boundaries: 48, accountRows: 32 });
});

test.each([
  ['repeated continuation', ['cursor-a', 'cursor-b', 'cursor-a', '']],
  ['dangling continuation', ['cursor-a']],
  ['extra page after absent terminal', [undefined, '']],
  ['extra page after empty terminal', ['', '']],
  ['extra page after null terminal', [null, '']],
  ['malformed continuation', ['cursor with spaces', '']],
] as const)('rejects %s', (_, cursors) => {
  expect(() => verifyPagedFixture(cursors)).toThrow(/cursor|terminal/i);
});

const exactCredit = { value: '0.1', change: '0.1' }, exactDebit = { value: '0.1', change: '-0.1' };
test.each([
  ['all products are whole micros', { credit: exactCredit, debit: exactDebit }],
  ['only the debit discriminates', { credit: exactCredit }],
  ['only the credit discriminates', { debit: exactDebit }],
  ['nearest agrees on the credit', { credit: { value: '0.10000025', change: '0.100000' } }],
  ['nearest agrees on the debit', { debit: { value: '0.10000075', change: '-0.100001' } }],
  ['credit is a half-micro tie', { credit: { value: '0.10000050', change: '0.100000' } }],
  ['debit is a half-micro tie', { debit: { value: '0.10000050', change: '-0.100001' } }],
  ['zero-micro credit lacks an account row', { credit: { value: '0.00000075', change: null } }],
] as const)('rejects floor corroboration when %s', (_, options) => {
  const material = settlementFixture(options);
  expect(() => verifyBtcSettlementEvidence(material, sha256Hex(material.manifest), before)).toThrow('floor rounding');
});

test('a retained zero-micro change can corroborate a fractional credit', () => {
  const material = settlementFixture({ credit: { value: '0.00000075', change: '0' } });
  expect(verifyBtcSettlementEvidence(material, sha256Hex(material.manifest), before).accountRows).toBe(32);
});

test('operator review binds the exact registration and private evidence, closes custody, and expires', () => {
  const facts = { registrationId: 'a-reg', protocolSha256: '1'.repeat(64), engineSha256: '2'.repeat(64),
    window: '2026-06-01T00:00:00Z/2026-06-03T00:00:00Z', manifestSha256: '3'.repeat(64), lineageSha256: '4'.repeat(64),
    settlementSha256: '5'.repeat(64), candidateReviewSha256: '6'.repeat(64) };
  const { publicKey, privateKey } = generateKeyPairSync('ed25519'), keyDer = publicKey.export({ format: 'der', type: 'spki' });
  const keySha256 = sha256Hex(keyDer), reviewedAt = '2026-06-03T01:00:00.000Z', expiresAt = '2026-06-03T04:00:00.000Z';
  const bytes = btcHoldoutReviewBytes(facts, keySha256, reviewedAt, expiresAt);
  const review = { bytes, signature: sign(null, bytes, privateKey), keyDer, keySha256 };
  expect(verifyBtcHoldoutReview(review, facts, reviewedAt)).toMatchObject({ expiresAt });
  expect(() => verifyBtcHoldoutReview(review, facts, expiresAt)).toThrow('remain valid');
  expect(() => verifyBtcHoldoutReview(review, { ...facts, lineageSha256: '7'.repeat(64) }, reviewedAt)).toThrow('binding differs');
  expect(() => verifyBtcHoldoutReview({ ...review, keySha256: '7'.repeat(64) }, facts, reviewedAt)).toThrow('independently pinned key');
  expect(() => verifyBtcHoldoutReview(review, { ...facts, settlementSha256: '8'.repeat(64) }, reviewedAt)).toThrow('binding differs');
  const early = btcHoldoutReviewBytes(facts, keySha256, '2026-06-02T22:00:00.000Z', expiresAt);
  expect(() => verifyBtcHoldoutReview({ ...review, bytes: early, signature: sign(null, early, privateKey) }, facts, reviewedAt)).toThrow('closed window');
});

test('runner CLI exposes unsigned drafting and refuses scoring before opening any paths without confirmation', () => {
  const file = fileURLToPath(new URL('../scripts/btc-holdout-runner.ts', import.meta.url));
  const help = Bun.spawnSync([process.execPath, file, '--help']);
  expect(help.exitCode).toBe(0);
  expect(help.stdout.toString()).toContain('draft');
  const score = Bun.spawnSync([process.execPath, file, 'score', 'missing.db', 'output', 'bundle', 'pin', 'key', 'NO']);
  expect(score.exitCode).toBe(2);
  expect(score.stderr.toString()).toContain('Usage:');
});
