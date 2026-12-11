/** Translate frozen synthetic BTC documents into one ordinary approval-required fixture job. */
import { strictJsonParse } from '../../../src/paper-release-manifest';
import { researcherStub } from './agents';
import { buildHypothesis } from './hypothesis';
import { NAME, canonicalHash, canonicalJson, sha256 } from './ids';
import { executeJobCommand } from './jobs';

const proposalId = 'fixture:btc-proposal';
const specId = 'fixture:btc-spec';
const scope = { synthetic: true, developmentOnly: true, market: 'lighter-btc-1' } as const;
const family = 'btc-hourly-failed-auction-v1';
const proposal = {
  schema: 'btc-fixture-hypothesis-v1', ...scope, family, hypothesis: 'synthetic-drift-demo', specRef: specId,
  rationale: 'A completed BTC hour that breaches a recent low and closes back above it may mean-revert.',
};

function readDocument(input: Uint8Array, label: string) {
  if (!(input instanceof Uint8Array) || input.byteLength === 0 || input.byteLength > 16 * 1024)
    throw new Error(`${label} must be 1..16384 UTF-8 JSON bytes`);
  // Hash and parse the same snapshot, including whitespace and trailing newlines.
  const bytes = new Uint8Array(input);
  const doc = strictJsonParse(bytes, 6);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error(`${label} must be a JSON object`);
  return { doc: doc as Record<string, unknown>, digest: sha256(bytes) };
}

/** Validate exact documents and reproduce the unsigned plan used by the workspace issuer. */
export function prepareBtcFixture(run: string, hypothesisBytes: Uint8Array, specBytes: Uint8Array) {
  if (typeof run !== 'string' || !NAME.test(run)) throw new Error('Invalid fixture run name');
  const hypothesis = readDocument(hypothesisBytes, 'BTC fixture hypothesis');
  if (canonicalJson(hypothesis.doc) !== canonicalJson(proposal))
    throw new Error('Expected the synthetic BTC market 1 development-only fixture hypothesis');

  const spec = readDocument(specBytes, 'BTC fixture spec');
  const { seed, bars } = spec.doc;
  if (typeof seed !== 'number' || typeof bars !== 'number') throw new Error('Frozen spec requires numeric seed and bars');
  const stub = buildHypothesis({ name: proposal.hypothesis, seed, bars });
  const rule = spec.doc.rule;
  const holdHours = rule && typeof rule === 'object' && 'holdHours' in rule ? rule.holdHours : undefined;
  if (typeof holdHours !== 'number' || !Number.isSafeInteger(holdHours) || holdHours < 1 || holdHours > 24)
    throw new Error('Expected a fixture hold of 1..24 whole hours');
  const expected = {
    schema: 'btc-fixture-spec-v1', ...scope, proposalSha256: hypothesis.digest, seed, bars, maxAttempts: 1,
    rule: { family, priorLowHours: 6, signal: 'low-below-prior-low-and-close-above-prior-low',
      closeLocation: 'top-quartile', entry: 'next-open-long', exitDecisionReentry: false, holdHours },
    candidate: researcherStub(stub, canonicalHash(stub)).candidate,
  };
  if (canonicalJson(spec.doc) !== canonicalJson(expected))
    throw new Error('Frozen BTC fixture spec differs from the referenced hypothesis, scope or synthetic stub plan');

  return {
    schema: 'synthetic-job-plan-v1', run, hypothesisSha256: canonicalHash(stub), seed, bars, maxAttempts: 1,
    references: [{ id: proposalId, sha256: hypothesis.digest }, { id: specId, sha256: spec.digest }],
  } as const;
}

export async function submitBtcFixture(dir: string, run: string, hypothesisBytes: Uint8Array,
    specBytes: Uint8Array, approval: unknown) {
  const { seed, bars, maxAttempts, references } = prepareBtcFixture(run, hypothesisBytes, specBytes);
  if (!approval || typeof approval !== 'object' || Array.isArray(approval)) throw new Error('Signed job approval required');
  // A present envelope makes executeJobCommand require the workspace issuer and verify its signature.
  return executeJobCommand(dir, {
    type: 'submit', run, hypothesis: proposal.hypothesis, seed, bars, maxAttempts, references,
    approval: structuredClone(approval),
  });
}
