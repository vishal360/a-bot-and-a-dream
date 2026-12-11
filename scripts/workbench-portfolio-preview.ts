/** Offline portfolio/execution note from one pinned Paper snapshot; prints JSON only. */
import { resolve } from 'node:path';
import { readBoundedBtcReviewFile, readBtcDevelopmentReview } from '../src/workbench-btc-review';
import { ResearchTrials, trialsPath } from '../src/research-trials';
import { assertSafePath } from '../src/path-safety';
import type { Database } from 'bun:sqlite';
import { advisoryPreview, verifyPreviewDigest } from '../research/workbench/src/advisory-preview';
import { HEX64, sha256, UUID } from '../research/workbench/src/ids';
import { btcFleetEvidenceBrief } from '../src/fleet-evidence-brief';
import { isIso, strictJsonParse } from '../src/paper-release-manifest';
import type { Fill } from '../src/ledger';
import { positionEffect } from '../src/paper-ledger';
import { units } from '../src/paper-math';
import { withShadowModelSnapshot } from './btc-shadow-model-costs';

type Fact = { field: string; evidenceId: string; observedAt: string; value: string | number; unit: string };
type Row = { id: number; time: string; inputs: string | null; order_id: string | null; strategy_hash: string | null };
const safeId = (id: number) => Number.isSafeInteger(id) && id > 0 && id < Number.MAX_SAFE_INTEGER;
const micros = (value: unknown): value is string => typeof value === 'string' && /^(0|[1-9][0-9]{0,15})$/.test(value) && BigInt(value) <= BigInt(Number.MAX_SAFE_INTEGER);

function decision(db: Database, id: number, cutoff: string, hasStrategyHash: boolean) {
  const row = db.query<Row, [number]>(`SELECT id,time,bot_id,strategy_id,symbol,decision,side,quantity,price,order_id,
    ${hasStrategyHash ? 'strategy_hash' : 'NULL'} AS strategy_hash,
    CASE WHEN length(CAST(inputs AS BLOB))<=16384 THEN inputs END AS inputs FROM decision_history WHERE id=?`).get(id);
  if (!row || !isIso(row.time) || row.time > cutoff) return null;
  const inputs = row.inputs === null ? null : strictJsonParse(Buffer.from(row.inputs));
  const brief = btcFleetEvidenceBrief({ historyBeforeId: () => [{ ...row, inputs }] }, id);
  return { brief, orderId: row.order_id, strategyHash: row.strategy_hash };
}

/** Reconcile the recorded BTC quantity against exact signed Paper settlement atoms.
 * Same-millisecond fills lack an ordering witness against the decision clock. */
function positionFromLedger(db: Database, cutoff: string) {
  const rows = db.query<{ time: string; fillTime: string; account: string; agrees: number; side: string; quantity: number;
    version: number; atoms: string; effect: string; source: string }, [string]>(`SELECT time, json_extract(payload,'$.time') AS fillTime,
    json_extract(payload,'$.account') AS account, id=json_extract(payload,'$.id') AS agrees, json_extract(payload,'$.side') AS side,
    json_extract(payload,'$.quantity') AS quantity, json_extract(payload,'$.settlement.version') AS version,
    json_extract(payload,'$.settlement.quantityAtoms') AS atoms, json_extract(payload,'$.settlement.effect') AS effect,
    json_extract(payload,'$.source') AS source FROM fills WHERE account='paper-mainnet' AND time<=?
    AND json_extract(payload,'$.symbol')='BTC-USD' ORDER BY time,rowid LIMIT 257`).all(cutoff);
  if (rows.length > 256) return { missing: 'ledger-window-exceeds-256-fills' } as const;
  let held = 0n;
  for (const row of rows) {
    if (row.time === cutoff) return { missing: 'ambiguous-same-instant-fill' } as const;
    if (row.version !== 2) return { missing: 'incomplete-exact-settlement-history' } as const;
    if (!isIso(row.time) || row.time !== row.fillTime || row.account !== 'paper-mainnet' || row.agrees !== 1 || row.source !== 'paper' ||
        (row.side !== 'buy' && row.side !== 'sell') || !micros(row.atoms) || typeof row.quantity !== 'number' ||
        units(row.quantity, 8).toString() !== row.atoms) throw new Error('Invalid exposure ledger evidence');
    const atoms = BigInt(row.atoms);
    if (row.effect !== positionEffect(row.side, atoms, held)) throw new Error('Inconsistent Paper exposure history');
    held += row.side === 'buy' ? atoms : -atoms;
  }
  return { held } as const;
}

type SelectedDecision = NonNullable<ReturnType<typeof decision>>;

function citePriorExecution(db: Database, current: SelectedDecision, prior: SelectedDecision, facts: Fact[]) {
  const field = (name: string) => prior.brief.facts.find(f => f.field === name);
  const side = field('side')?.value;
  if (prior.brief.botId !== current.brief.botId || prior.brief.answer.strategy.value !== current.brief.answer.strategy.value ||
      prior.brief.answer.decision.value !== 'submit' || prior.brief.answer.stage?.value !== 'paper-submission' ||
      !prior.orderId || !UUID.test(prior.orderId) || (side !== 'buy' && side !== 'sell')) throw new Error('Invalid prior submission for the selected BTC decision');

  // Outcome rows also carry the order ID. Only submissions claim authorship.
  const submissions = db.query<{ id: number }, [string, string]>(`SELECT id FROM decision_history
    WHERE order_id=? AND decision='submit' AND time<=? LIMIT 2`).all(prior.orderId, current.brief.asOf);
  if (submissions.length !== 1 || submissions[0].id !== prior.brief.journalId) {
    throw new Error('Ambiguous Paper submission for the selected order');
  }
  const settlements = db.query<{ time: string; payload: string | null }, [string, string]>(`SELECT time,
    CASE WHEN length(CAST(payload AS BLOB))<=16384 THEN payload END AS payload FROM fills
    WHERE account='paper-mainnet' AND id=? AND time<? LIMIT 2`).all(prior.orderId, current.brief.asOf);
  if (settlements.length > 1) throw new Error('Ambiguous Paper settlement for the selected order');
  const [row] = settlements;
  if (!row) return null;
  if (!isIso(row.time)) throw new Error('Invalid Paper ledger time');
  if (!row.payload || row.time < prior.brief.asOf) throw new Error('Invalid linked Paper settlement');
  const f = strictJsonParse(Buffer.from(row.payload)) as Partial<Fill> | null;
  if (!f || f.id !== prior.orderId || f.time !== row.time || f.account !== 'paper-mainnet' || f.symbol !== 'BTC-USD' ||
      f.source !== 'paper' || f.multiplier !== 1 || f.botId !== current.brief.botId || f.side !== side) throw new Error('Paper fill does not match the prior submission');
  const s = f.settlement;
  if (s?.version !== 2) return null;
  const requested = field('decision-quantity')?.value;
  if (!micros(s.feeMicros) || !micros(s.quoteMicros) || s.quoteMicros === '0' || !micros(s.quantityAtoms) || s.quantityAtoms === '0' ||
      (s.effect !== 'reduce' && s.effect !== 'open') || s.liquidationFeeMicros !== undefined ||
      typeof f.quantity !== 'number' || units(f.quantity, 8).toString() !== s.quantityAtoms ||
      typeof requested !== 'number' || f.quantity > requested) throw new Error('Invalid Paper settlement economics');
  for (const [name, value, unit] of [['side', side, 'label'], ['quantityAtoms', s.quantityAtoms, 'BTC-atoms'],
    ['quoteMicros', s.quoteMicros, 'quote-micros'], ['feeMicros', s.feeMicros, 'quote-micros']] as const) {
    facts.push({ field: name, value, unit, observedAt: row.time, evidenceId: `paper-fill:${prior.orderId}#${name}` });
  }
  const quote = field(side === 'buy' ? 'bestAsk' : 'bestBid');
  if (!quote || typeof quote.value !== 'number' || quote.value <= 0 || quote.value !== field('decision-price')?.value) return null;
  facts.push({ field: 'submissionTouch', value: quote.value, unit: 'quote-per-BTC', evidenceId: quote.evidenceId, observedAt: prior.brief.asOf });
  const average = Number(s.quoteMicros) / Number(s.quantityAtoms) * 100;
  const slippageBps = (side === 'buy' ? 1 : -1) * (average / quote.value - 1) * 10_000;
  if (!Number.isFinite(slippageBps)) throw new Error('Invalid slippage calculation');
  return slippageBps;
}

function portfolioPacket(db: Database, snapshotSha256: string, decisionId: number, priorSubmissionId: number, asOf: string, strategyId?: string) {
  db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
  for (const table of ['fills', 'decision_history']) {
    if (!db.query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)) throw new Error('Expected Paper and Fleet evidence tables');
  }
  const hasStrategyHash = !!db.query("SELECT 1 FROM pragma_table_info('decision_history') WHERE name='strategy_hash'").get();
  const current = decision(db, decisionId, asOf, hasStrategyHash);
  const prior = current && decision(db, priorSubmissionId, current.brief.asOf, hasStrategyHash);
  if (strategyId !== undefined && [current, prior].some(row => row?.brief.answer.strategy.value !== strategyId)) {
    throw new Error('Reviewed candidate differs from the recorded Fleet strategy');
  }
  const facts: Fact[] = [];
  const missing: { field: string; reason: string }[] = [];
  const exposure = current?.brief.facts.find(row => row.field === 'positionQuantity');
  if (current && exposure && typeof exposure.value === 'number') {
    facts.push({ field: 'recordedPosition', evidenceId: exposure.evidenceId, observedAt: current.brief.asOf, value: exposure.value, unit: 'BTC' });

    const position = positionFromLedger(db, current.brief.asOf);
    if (position.held === undefined) missing.push({ field: 'ledgerPositionAtoms', reason: position.missing });
    else {
      const reported = units(Math.abs(exposure.value), 8) * (exposure.value < 0 ? -1n : 1n);
      if (reported !== position.held) throw new Error('Recorded BTC exposure disagrees with Paper ledger');
      facts.push({ field: 'ledgerPositionAtoms', unit: 'BTC-atoms', value: position.held.toString(), observedAt: current.brief.asOf,
        evidenceId: `paper-ledger:${snapshotSha256}#btc-position-before:${decisionId}` });
    }
  } else {
    missing.push({ field: 'recordedPosition', reason: 'not-recorded-by-cutoff' },
      { field: 'ledgerPositionAtoms', reason: 'no-recorded-position-to-reconcile' });
  }

  let slippageBps: number | null = null;
  if (current && prior) {
    for (const selected of [current, prior]) {
      const hash = selected.strategyHash;
      if (hash === null) continue;
      if (typeof hash !== 'string' || !HEX64.test(hash)) throw new Error('Invalid recorded strategy artifact');
      facts.push({ field: 'strategyHash', evidenceId: `fleet-decision:${selected.brief.journalId}:strategyHash`,
        unit: 'sha256', value: hash, observedAt: selected.brief.asOf });
    }
    if (!current.strategyHash || !prior.strategyHash) {
      missing.push({ field: 'strategyArtifact', reason: 'missing-recorded-strategy-hash' });
    } else {
      if (current.strategyHash !== prior.strategyHash) throw new Error('Different strategy artifacts for selected BTC decisions');
      slippageBps = citePriorExecution(db, current, prior, facts);
    }
  }
  if (!facts.some(f => f.field === 'quantityAtoms')) missing.push({ field: 'priorSettlement', reason: 'no-linked-exact-settlement-before-decision' });
  if (slippageBps === null) missing.push({ field: 'slippageBps', reason: 'requires-linked-settlement-and-causal-submission-touch' });
  missing.push({ field: 'allocationWeight', reason: 'no-verified-account-valuation' }, { field: 'venueFills', reason: 'outside-paper-ledger' });
  const packet = { schema: 'algory-portfolio-execution-input-v1', role: 'portfolio-execution-adviser', scope: 'recorded-btc-paper',
    snapshotSha256, decisionId, priorSubmissionId, asOf, facts, missing };
  const cited = (field: string) => facts.find(f => f.field === field);
  const witnesses = [cited('recordedPosition'), cited('ledgerPositionAtoms'), cited('quantityAtoms'), cited('feeMicros')];
  const preview = witnesses.every(Boolean);
  return advisoryPreview(packet, { schema: 'algory-portfolio-note-preview-v1', status: preview ? 'preview' : 'blocked-evidence',
    recommendation: preview ? { allocation: 'defer allocation until account valuation is verified',
      focus: exposure!.value === 0 ? 'review prior execution costs before adding exposure' : 'review existing BTC exposure and prior execution costs',
      citations: [...witnesses.map(f => f!.evidenceId), ...facts.filter(f => f.field === 'strategyHash').map(f => f.evidenceId)] } : null,
    execution: slippageBps === null ? null : { adverseSlippageBps: slippageBps, benchmark: 'recorded submission touch; fees excluded',
      citations: ['side', 'quoteMicros', 'quantityAtoms', 'submissionTouch'].map(name => cited(name)!.evidenceId) }, missing });
}

export function portfolioExecutionPreview(file: string, pin: string, decisionId: number, priorSubmissionId: number, asOf: string, strategyId?: string) {
  if (!isIso(asOf) || !safeId(decisionId) || !safeId(priorSubmissionId) || priorSubmissionId >= decisionId) throw new Error('Expected distinct ordered IDs and a canonical UTC cutoff');
  return withShadowModelSnapshot(file, pin, db => portfolioPacket(db, pin, decisionId, priorSubmissionId, asOf, strategyId));
}

export const developmentScope = '<trial-id> <report-sha256> <review-method> <receipt-sha256> <candidate-id>';
export function reviewedDevelopmentPreview(strategySha256: string, scope: string[]) {
  const [trialId, reportSha256, method, receiptSha256, candidateId] = scope;
  if (scope.length !== 5 || !UUID.test(trialId) || ![strategySha256, reportSha256, receiptSha256].every(pin => HEX64.test(pin)) ||
      !/^[a-z0-9-]{2,60}$/.test(candidateId) || (method !== 'deterministic' && method !== 'imported' && method !== 'provider')) {
    throw new Error('Expected a pinned development review and candidate');
  }
  const registry = new ResearchTrials(assertSafePath(trialsPath(process.cwd())), { readonly: true });
  try {
    const review = readBtcDevelopmentReview(resolve('data/btc-workbench-evidence'), registry, trialId, reportSha256, method, receiptSha256);
    if (review.status !== 'verified') throw new Error('Missing verified development review');
    const candidates = registry.get(trialId).candidates.filter(row => row.strategyId === candidateId);
    if (candidates.length !== 1 || candidates[0].artifactHash !== strategySha256) {
      throw new Error('Reviewed candidate strategy hash differs from the requested strategy');
    }
    const decisions = review.decisions.filter(row => row.candidate === candidateId);
    if (decisions.length !== 2 || decisions[0].costBps !== 5 || decisions[1].costBps !== 10) throw new Error('Incomplete candidate review');
    const packet = { schema: 'algory-portfolio-development-input-v1', role: 'portfolio-execution-adviser',
      scope: 'retrospective-development-only', trialId, reportSha256, method, receiptSha256, candidateId, strategySha256,
      asOf: review.asOf, reviewerResponseSha256: review.responseHashes.reviewer, decisions };
    return developmentNote(packet);
  } finally { registry.close(); }
}

// Use the same disposition, evidence citations and authority policy for sealed and replay-job reviews.
function developmentNote<P extends { trialId: string; reportSha256: string;
  decisions: { reason: string; witnesses: string[] }[] }>(packet: P,
  citation = (field: string) => `stage-a:${packet.trialId}/report@${packet.reportSha256}#${field}`) {
  return advisoryPreview(packet, { schema: 'algory-portfolio-development-note-v1', status: 'preview',
    disposition: packet.decisions.every(row => row.reason === 'criteria-cleared') ? 'historical-criteria-cleared' : 'parked',
    allocation: 'no allocation from development evidence', citations: packet.decisions.flatMap(row =>
      row.witnesses.map(citation)) });
}

export async function reviewedJobDevelopmentPreview(args: string[]) {
  if (args.length !== 6 || !HEX64.test(args[5])) throw new Error('Expected job pins, Reviewer receipt path and its SHA-256');
  const bytes = readBoundedBtcReviewFile(args[4]);
  if (sha256(bytes) !== args[5]) throw new Error('Job Reviewer receipt digest mismatch');
  const { reviewCompletedStageAJob, jobReviewBytes } = await import('./workbench-stage-a-job-review');
  const verified = await reviewCompletedStageAJob(args.slice(0, 4));
  if (!bytes.equals(jobReviewBytes(verified))) throw new Error('Reviewer receipt differs from independently reconstructed job review');
  const { packet, responseSha256, decisions, candidate } = verified;
  const selected = decisions.filter(row => row.candidate === candidate.strategyId);
  if (selected.length !== 2 || selected[0].costBps !== 5 || selected[1].costBps !== 10) throw new Error('Incomplete replay-job review');
  return developmentNote({ schema: 'algory-portfolio-job-development-input-v1', role: 'portfolio-execution-adviser',
    scope: 'retrospective-development-only', trialId: packet.trialId, reportSha256: packet.reportSha256,
    job: packet.job, candidateId: candidate.strategyId, strategySha256: candidate.artifactHash, method: 'deterministic',
    reviewReceiptSha256: args[5], reviewerResponseSha256: responseSha256, decisions: selected }, field => {
    const fact = packet.facts.find(row => row.field === field);
    if (!fact || fact.sha256 !== packet.job.evaluationSha256) throw new Error('Missing reviewed job evidence');
    return fact.evidenceId;
  });
}

if (import.meta.main) {
  const usage = 'Usage: bun scripts/workbench-portfolio-preview.ts <standalone.sqlite> <snapshot-sha256> <decision-id> <prior-submission-id> <as-of-utc> [expected-response-sha256]\n' +
    '       bun scripts/workbench-portfolio-preview.ts reviewed-development <strategy-sha256> ' + developmentScope + '\n       bun scripts/workbench-portfolio-preview.ts reviewed-job <job-directory> <job-id> <completed-checkpoint-id> <evaluation-file-sha256> <review-file> <review-file-sha256>';
  const args = Bun.argv.slice(2);
  try {
    if (args.length === 1 && args[0] === '--help') console.log(usage);
    else if (args[0] === 'reviewed-job') console.log(JSON.stringify(await reviewedJobDevelopmentPreview(args.slice(1)), null, 2));
    else if (args[0] === 'reviewed-development') console.log(JSON.stringify(reviewedDevelopmentPreview(args[1], args.slice(2)), null, 2));
    else {
      if ((args.length !== 5 && args.length !== 6) || !args.slice(2, 4).every(id => /^[1-9][0-9]{0,15}$/.test(id))) throw new Error(usage);
      const result = portfolioExecutionPreview(args[0], args[1], Number(args[2]), Number(args[3]), args[4]);
      verifyPreviewDigest(result, args[5]);
      console.log(JSON.stringify(result, null, 2));
      if (!result.response.recommendation) process.exitCode = 1;
    }
  } catch (error) { console.error((error as Error).message); process.exitCode = 2; }
}
