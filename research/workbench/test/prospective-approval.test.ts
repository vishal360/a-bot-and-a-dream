import { expect, test } from 'bun:test';
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { STUB_STRATEGY_ID } from '../src/agents';
import { canonicalJson, sha256 } from '../src/ids';
import { executeJobCommand } from '../src/jobs';
import { cleanup, freshWorkspace, memory, temp, withWorkspace } from './helpers/fixtures';

// This issuer exists only for this test invocation. Nothing accepts a caller-supplied
// key, workspace path, clock or cutoff at the admission boundary.
const issuer = generateKeyPairSync('ed25519');
const issuerSha256 = sha256(issuer.publicKey.export({ type: 'spki', format: 'der' }));
const scope = 'one-synthetic-research-job';
const run = 'approval-fixture';
const hypothesis = 'synthetic-drift-demo';
const proposal = canonicalJson({ synthetic: true, hypothesis, rationale: 'Test the fixed trend stub on seeded drift.' });
const candidate = { strategyId: STUB_STRATEGY_ID, params: { lookback: 12, thresholdUnits: 100, rule: 1 } };

async function setup(late: boolean) {
  const workspace = freshWorkspace(realpathSync.native(temp()));
  const workspaceId = await withWorkspace(workspace.dir, ws => ws.id, { readonly: true });
  const cutoff = new Date(Date.now() + (late ? -60_000 : 60_000)).toISOString();
  const spec = { proposalSha256: sha256(proposal), seed: 7, bars: 240, candidate, cutoff };
  const plan = canonicalJson(spec);
  const required = { issuerSha256, scope, workspaceId, run, decision: 'admit', proposalSha256: sha256(proposal),
    specSha256: sha256(plan) };
  // A claimed signing time is deliberately early even in the late case.
  const body = { ...required, claimedAt: new Date(Math.min(Date.now(), Date.parse(cutoff) - 1000)).toISOString() };
  const issue = (decision: typeof body) => ({
    decision, signature: sign(null, Buffer.from(canonicalJson(decision)), issuer.privateKey).toString('hex'),
  });

  async function submit(envelope?: ReturnType<typeof issue>) {
    if (!envelope) throw new Error('Missing fixture decision');
    if (!verify(null, Buffer.from(canonicalJson(envelope.decision)), issuer.publicKey, Buffer.from(envelope.signature, 'hex')))
      throw new Error('Invalid fixture signature');
    const { claimedAt, ...binding } = envelope.decision;
    if (canonicalJson(binding) !== canonicalJson(required)) throw new Error('Decision binding mismatch');
    const observedAt = new Date().toISOString();
    if (observedAt >= cutoff) throw new Error('Decision observed too late');
    const decisionSha256 = sha256(canonicalJson(envelope));
    const receipt = { decisionSha256, observedAt, cutoff };
    const references = [
      { id: 'fixture:btc-proposal', sha256: required.proposalSha256 },
      { id: 'fixture:btc-spec', sha256: required.specSha256 },
      { id: 'fixture:admission-decision', sha256: decisionSha256 },
      { id: 'fixture:decision-observation', sha256: sha256(canonicalJson(receipt)) },
    ];
    const submission = await executeJobCommand(workspace.dir, { type: 'submit', run, hypothesis,
      seed: spec.seed, bars: spec.bars, references });
    if (!('job' in submission) || !submission.job) throw new Error('Expected fixture job');
    return { jobId: submission.job.jobId, observedAt };
  }
  return { ...workspace, body, issue, submit, cutoff, plan };
}

test('only a prospectively observed fixture decision admits the matching synthetic trial', async () => {
  const refused: Record<string, number> = {};
  const lateObservation: { claimedAt?: string; cutoff?: string; rejectedBy?: string } = {};
  for (const scenario of ['missing', 'late', 'mismatchedProposal', 'mismatchedSpec', 'wrongScope', 'denied', 'forged']) {
    const f = await setup(scenario === 'late');
    try {
      const decision = { ...f.body };
      if (scenario === 'mismatchedProposal') decision.proposalSha256 = sha256(proposal + ' ');
      if (scenario === 'mismatchedSpec') decision.specSha256 = sha256(f.plan + ' ');
      if (scenario === 'denied') decision.decision = 'reject';
      if (scenario === 'wrongScope') decision.scope = 'paper';
      const envelope = f.issue(decision);
      if (scenario === 'forged') envelope.signature = '00'.repeat(64);
      const error = scenario === 'missing' ? 'Missing fixture decision' : scenario === 'late' ? 'observed too late'
        : scenario === 'forged' ? 'Invalid fixture signature' : 'Decision binding mismatch';
      await expect(f.submit(scenario === 'missing' ? undefined : envelope)).rejects.toThrow(error);
      expect(await executeJobCommand(f.dir, { type: 'list' })).toMatchObject({ jobs: [] });
      refused[scenario] = await withWorkspace(f.dir, ws => ws.registry.list().length, { readonly: true });
      expect(refused[scenario]).toBe(0);
      if (scenario === 'late') Object.assign(lateObservation, { claimedAt: decision.claimedAt, cutoff: f.cutoff, rejectedBy: new Date().toISOString() });
    } finally { cleanup(f.parent); }
  }

  const f = await setup(false);
  try {
    const envelope = f.issue(f.body);
    const submission = await f.submit(envelope);
    expect(await executeJobCommand(f.dir, { type: 'work', jobId: submission.jobId }, memory()))
      .toMatchObject({ approval: false, results: [{ jobId: submission.jobId, state: 'succeeded' }] });
    const accepted = await withWorkspace(f.dir, ws => {
      const groups = ws.registry.list();
      expect(groups).toHaveLength(1);
      const trial = ws.registry.get(groups[0].id);
      const jobRun = ws.run(run)!;
      expect(jobRun.trialId).toBe(trial.id);
      expect(ws.registry.verify(trial.id)).toBe(true);
      expect(trial).toMatchObject({ status: 'completed', lane: 'research-lab', candidates: [candidate] });
      expect(jobRun.input).toMatchObject({ name: hypothesis, seed: 7, bars: 240, synthetic: true });
      const { observedAt } = submission;
      expect(Date.parse(observedAt)).toBeLessThan(Date.parse(f.cutoff));
      expect(Date.parse(observedAt)).toBeLessThanOrEqual(Date.parse(trial.admittedAt));
      const references = trial.inputs.filter(i => i.role === 'reference').map(i => ({ ref: i.ref, sha256: i.sha256 }));
      const decisionSha256 = sha256(canonicalJson(envelope));
      expect(references).toEqual([
        { ref: 'reference:fixture:btc-proposal', sha256: sha256(proposal) },
        { ref: 'reference:fixture:btc-spec', sha256: sha256(f.plan) },
        { ref: 'reference:fixture:admission-decision', sha256: decisionSha256 },
        { ref: 'reference:fixture:decision-observation', sha256: sha256(canonicalJson({ decisionSha256, observedAt, cutoff: f.cutoff })) },
      ]);
      return { trialCount: groups.length, trialId: trial.id, admittedAt: trial.admittedAt, observedAt, cutoff: f.cutoff, references };
    }, { readonly: true });
    if (process.env.ALGORY_APPROVAL_FIXTURE_EVIDENCE === '1')
      console.log('APPROVAL_FIXTURE ' + JSON.stringify({ scope, refusedTrialCounts: refused, lateObservation, accepted,
        hypothesisDocument: JSON.parse(proposal), frozenPlan: JSON.parse(f.plan), decisionEnvelope: envelope,
        issuerSpkiDerHex: issuer.publicKey.export({ type: 'spki', format: 'der' }).toString('hex') }));
  } finally { cleanup(f.parent); }
});
