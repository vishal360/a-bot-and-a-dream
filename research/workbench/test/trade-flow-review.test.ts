import { expect, test } from 'bun:test';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { canonicalHash, canonicalJson, sha256 } from '../src/ids';
import { intakeTradeFlow, reviewTradeFlow, tradeFlowResearch } from '../src/trade-flow-review';

const checkout = resolve(import.meta.dir, '../../..');
const archive = 'data/btc-trade-flow-full-denominator-20261206';
const citations = {
  audit: { path: archive + '/admission-with-partials.json', sha256: '0f7e3ad7d2ef5d4b337a482425d21353d81adfeef768e672dccbf8aac1fd4070' },
  funding: { path: archive + '/funding-witness.json', sha256: '11c5c51fc19b030e0238c424e6934d79a430429c3098ebfb6c80c3f468423634' },
};
const archiveTest = test.skipIf(Object.values(citations).every(({ path }) => !existsSync(join(checkout, path))));
const blockers = [
  'insufficient-contiguous-development-days', 'insufficient-cycle-ceiling', 'unresolved-causal-intents',
  'account-settlement-unverified', 'representative-history-unverified',
];

function withRoot(run: (root: string) => void) {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-trade-flow-review-'));
  try { run(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

function copyArchive(root: string) {
  mkdirSync(join(root, archive), { recursive: true });
  for (const { path } of Object.values(citations)) copyFileSync(join(checkout, path), join(root, path));
}

test('missing trade-flow archive cannot produce a research packet', () => withRoot(root => {
  expect(() => tradeFlowResearch(root)).toThrow(/missing/i);
}));

archiveTest('retained BTC evidence yields a reproducible parked review and zero portfolio allocation', () => withRoot(root => {
  copyArchive(root);
  const research = tradeFlowResearch(root);
  expect(research).toMatchObject({
    role: 'researcher', marketId: 1, citations,
    facts: {
      dates: ['2026-06-01', '2026-07-01', '2026-08-01'], longestContiguousDays: 1, scheduledDecisions: 861,
      priceSignals: 93, fullPaths: 58, partialClosed: 7, residualExits: 4, minimum: { days: 90, cycles: 25 },
      candidate: { ceiling: 21, closed: 13 }, control: { ceiling: 37, closed: 17 }, blockers,
      developmentOnly: true, accountSettlementVerified: false, strategyScored: false, ordersAuthorized: false,
    },
  });
  const review = reviewTradeFlow(root, research);
  const shortfalls = { contiguousDays: 89, candidateCycles: 4, controlCycles: 0 };
  expect(review).toMatchObject({ role: 'reviewer', researchSha256: canonicalHash(research), citations, blockers,
    disposition: 'park-before-scoring', shortfalls });
  const { receipt, ...body } = review;
  const bytes = readFileSync(join(root, receipt.path));
  expect(bytes.toString()).toBe(canonicalJson(body));
  expect(sha256(bytes)).toBe(receipt.sha256);
  expect(intakeTradeFlow(root, research, review)).toMatchObject({ role: 'portfolio', receipt, shortfalls, blockers,
    allocation: 0, disposition: 'park-before-scoring', strategyScored: false, ordersAuthorized: false });
}));

archiveTest('review and intake reopen each canonical archive even when supplied replacement pins match the bytes', () => withRoot(root => {
  copyArchive(root);
  const research = tradeFlowResearch(root);
  const review = reviewTradeFlow(root, research);
  for (const key of ['audit', 'funding'] as const) {
    const file = join(root, citations[key].path);
    const original = readFileSync(file);
    const replacement = Buffer.concat([original, Buffer.from('\n')]);
    writeFileSync(file, replacement);
    const substituted = { ...research, citations: { ...research.citations,
      [key]: { ...research.citations[key], sha256: sha256(replacement) } } };
    for (const packet of [research, substituted]) {
      expect(() => reviewTradeFlow(root, packet)).toThrow();
      expect(() => intakeTradeFlow(root, packet, review)).toThrow();
    }
    writeFileSync(file, original);
    expect(tradeFlowResearch(root)).toEqual(research);
  }
  const alternate = archive + '/alternate-audit.json';
  copyFileSync(join(root, citations.audit.path), join(root, alternate));
  const redirected = { ...research, citations: { ...research.citations, audit: { ...research.citations.audit, path: alternate } } };
  expect(() => reviewTradeFlow(root, redirected)).toThrow();
  expect(() => intakeTradeFlow(root, redirected, review)).toThrow();
}));

archiveTest('intake refuses falsified findings even with a self-consistent receipt, and requires the genuine stored bytes', () => withRoot(root => {
  copyArchive(root);
  const research = tradeFlowResearch(root);
  const review = reviewTradeFlow(root, research);
  const inflated = { ...research, facts: { ...research.facts, candidate: { ...research.facts.candidate, ceiling: 25 } } };
  expect(() => reviewTradeFlow(root, inflated)).toThrow();
  expect(() => intakeTradeFlow(root, inflated, review)).toThrow();

  const { receipt, ...body } = review;
  const forgedBody = { ...body, shortfalls: { ...body.shortfalls, candidateCycles: 0 } };
  const digest = canonicalHash(forgedBody);
  const forgedRef = { path: 'data/btc-workbench-evidence/trade-flow-review/' + digest + '.json', sha256: digest };
  const forgedFile = join(root, forgedRef.path);
  mkdirSync(dirname(forgedFile), { recursive: true });
  writeFileSync(forgedFile, canonicalJson(forgedBody));
  expect(() => intakeTradeFlow(root, research, { ...forgedBody, receipt: forgedRef })).toThrow();

  const file = join(root, receipt.path);
  writeFileSync(file, canonicalJson(body) + '\n');
  expect(() => intakeTradeFlow(root, research, review)).toThrow();
  rmSync(file);
  expect(() => intakeTradeFlow(root, research, review)).toThrow();
}));
