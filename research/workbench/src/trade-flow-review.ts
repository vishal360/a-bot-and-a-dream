/** Offline, pre-score Lighter BTC review of the full trade-flow denominator. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { atomicWrite } from '../../../src/backup-verification';
import { BTC_TRADE_FLOW_ANCHORS, readBtcTradeFlowEvidence } from '../../../src/btc-trade-flow-evidence';
import { assertSafePath } from '../../../src/path-safety';
import { readBoundedBtcReviewFile } from '../../../src/workbench-btc-review';
import { canonicalHash, canonicalJson } from './ids';

function citedArtifact(anchor: { path: string; sha256: string }) {
  return { path: 'data/' + anchor.path, sha256: anchor.sha256 };
}

export function tradeFlowResearch(root: string) {
  const evidence = readBtcTradeFlowEvidence(join(root, 'data'));
  if (evidence.status !== 'verified-record') throw new Error(`Canonical trade-flow evidence is ${evidence.status}`);
  const { scheduledDecisions, priceSignals, fullPaths, partialClosed, residualExits, minimum, candidate, control, blockers } = evidence;
  return {
    schema: 'algory-trade-flow-research-v1', role: 'researcher', marketId: evidence.marketId,
    hypothesis: 'Can the fixed trade-flow filter on the lagged BTC price signal support enough cost-bounded, nonoverlapping cycles to justify scoring?',
    citations: { audit: citedArtifact(BTC_TRADE_FLOW_ANCHORS.audit), funding: citedArtifact(BTC_TRADE_FLOW_ANCHORS.funding) },
    facts: { dates: evidence.days.map(day => day.date), longestContiguousDays: evidence.longest,
      scheduledDecisions, priceSignals, fullPaths, partialClosed, residualExits, minimum, candidate, control, blockers,
      modeledFundingDebits: evidence.days.reduce((n, day) =>
        n + day.paths.filter(path => path.fundingMicros !== null && path.fundingMicros < 0).length, 0),
      accountSettlementVerified: false, developmentOnly: evidence.developmentOnly,
      strategyScored: evidence.strategyScored, ordersAuthorized: evidence.ordersAuthorized },
  } as const;
}
export type TradeFlowResearch = ReturnType<typeof tradeFlowResearch>;

/** Reconstruct from canonical paths, never from a caller-selected path or digest. */
function reproduceReview(root: string, research: unknown) {
  const reopened = tradeFlowResearch(root);
  if (!isDeepStrictEqual(reopened, research)) throw new Error('Trade-flow research differs from the canonical pins or facts');
  const { minimum, candidate, control, longestContiguousDays, blockers } = reopened.facts;
  const shortfalls = {
    contiguousDays: Math.max(0, minimum.days - longestContiguousDays),
    candidateCycles: Math.max(0, minimum.cycles - candidate.ceiling),
    controlCycles: Math.max(0, minimum.cycles - control.ceiling),
  };
  if (!shortfalls.contiguousDays || !shortfalls.candidateCycles ||
      !blockers.includes('account-settlement-unverified')) throw new Error('Evidence does not establish the pre-score shortfalls');
  const body = {
    schema: 'algory-trade-flow-review-v1', role: 'reviewer', researchSha256: canonicalHash(reopened),
    citations: reopened.citations,
    findings: { priceSignals: reopened.facts.priceSignals, minimum, candidate, control, longestContiguousDays,
      modeledFundingDebits: reopened.facts.modeledFundingDebits, accountSettlementVerified: false },
    shortfalls, blockers, disposition: 'park-before-scoring',
  } as const;
  const digest = canonicalHash(body);
  return { ...body, receipt: { path: `data/btc-workbench-evidence/trade-flow-review/${digest}.json`, sha256: digest } };
}
export type TradeFlowReview = ReturnType<typeof reproduceReview>;

function receiptBytes({ receipt, ...body }: TradeFlowReview) {
  return Buffer.from(canonicalJson(body));
}

export function reviewTradeFlow(root: string, research: unknown): TradeFlowReview {
  const review = reproduceReview(root, research);
  const file = assertSafePath(join(root, review.receipt.path), root);
  const bytes = receiptBytes(review);
  if (!existsSync(file)) atomicWrite(file, bytes);
  if (!readBoundedBtcReviewFile(file).equals(bytes)) throw new Error('Stored trade-flow review receipt differs from the verified evidence');
  return review;
}

export function intakeTradeFlow(root: string, research: unknown, review: unknown) {
  const expected = reproduceReview(root, research);
  if (!isDeepStrictEqual(review, expected)) throw new Error('Portfolio trade-flow review differs from the reproduced receipt or pins');
  const file = assertSafePath(join(root, expected.receipt.path), root);
  if (!readBoundedBtcReviewFile(file).equals(receiptBytes(expected))) throw new Error('Portfolio could not verify the stored trade-flow receipt');
  return {
    role: 'portfolio', researchSha256: expected.researchSha256, receipt: expected.receipt,
    disposition: expected.disposition, allocation: 0, shortfalls: expected.shortfalls,
    blockers: expected.blockers, strategyScored: false, ordersAuthorized: false,
  } as const;
}
export type TradeFlowIntake = ReturnType<typeof intakeTradeFlow>;
