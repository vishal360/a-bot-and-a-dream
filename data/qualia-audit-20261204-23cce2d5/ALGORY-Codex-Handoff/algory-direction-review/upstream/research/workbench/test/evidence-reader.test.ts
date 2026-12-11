import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { backtestStub, researcherStub, reviewerStub, stubRule, syntheticSeries } from '../src/agents';
import { buildHypothesis } from '../src/hypothesis';
import { canonicalHash, canonicalJson, sha256 } from '../src/ids';
import { Workspace, initWorkspace, type ArtifactKind } from '../src/workspace';
import { runIdFor, trialIdFor } from '../src/workflow';
import { installedVersion } from '../src/checkpointer';
import { EVIDENCE_LIMITS, EvidenceRequestError, FIELDS, evidenceTools, projectEvidence, validateClaims, type ArtifactSource, type Claim, type ClaimStatus, type EvidenceProjection, type Field } from '../src/evidence-reader';
import { openArtifactSource, withRunEvidence } from '../src/evidence-store';
import { deterministicRoleFixture, rehearseFixtureRole } from '../src/role-rehearsal';

// Self-contained helpers: helpers/fixtures.ts imports @langchain/langgraph at load time, and these
// tests must also run where the pinned LangGraph packages are not installed.
const temp = () => mkdtempSync(join(tmpdir(), 'algory-evidence-'));
const snapshot = (dir: string) => Object.fromEntries(readdirSync(dir).sort().map(f => [f, sha256(readFileSync(join(dir, f)))]));
const LATER = '2999-01-01T00:00:00.000Z', EARLIER = '2000-01-01T00:00:00.000Z';
const KINDS: ArtifactKind[] = ['research-proposal', 'backtest-result', 'review'];

/** A fixture run published through the real Workspace API in the workflow's order and shapes.
 *  The review here is a reviewerStub over a short check list, not the workflow's private checks. */
function seedRun(name = 'evidence-run', seed = 7, options: { failCheck?: boolean } = {}) {
  const parent = temp(), dir = join(parent, 'ws');
  const sentinel = initWorkspace(dir);
  const ws = Workspace.open(dir);
  try {
    const hypothesis = buildHypothesis({ name: 'synthetic-drift-demo', seed });
    const inputSha256 = canonicalHash(hypothesis), runId = runIdFor(sentinel.workspaceId, name), trialId = trialIdFor(runId, inputSha256);
    ws.ensureRun({ runId, name, inputSha256, input: hypothesis, trialId });
    const proposal = ws.publish(runId, 'research-proposal', researcherStub(hypothesis, inputSha256));
    const series = syntheticSeries(hypothesis);
    const result = ws.publish(runId, 'backtest-result', backtestStub({ trialId, proposalSha256: proposal.sha256, proposal: proposal.body, series, seriesSha256: sha256(series.join('\n')) }));
    const review = ws.publish(runId, 'review', reviewerStub({
      checks: [{ check: 'proposal and backtest artifacts exist and pass digest checks', passed: true }, { check: 'independently recomputed stub metrics match', passed: !options.failCheck }],
      evidence: [{ ref: `workbench:${runId}/research-proposal`, sha256: proposal.sha256 }, { ref: `workbench:${runId}/backtest-result`, sha256: result.sha256 }, { ref: `registry:${trialId}`, sha256: 'e'.repeat(64) }],
    }));
    return { parent, dir, runId, trialId, hypothesis, series, proposal, result, review };
  } finally { ws.close(); }
}
type Seeded = ReturnType<typeof seedRun>;
const requestFor = (s: Seeded, asOf = LATER, kinds = KINDS) => ({ runId: s.runId, asOf, expected: kinds.map(kind => ({ kind, sha256: { 'research-proposal': s.proposal, 'backtest-result': s.result, review: s.review }[kind].sha256 })) });
const citeAll = (p: EvidenceProjection): Claim[] => p.facts.map(f => ({ claim: 'value', field: f.field, value: f.value, unit: f.unit, citation: { runId: f.runId, kind: f.kind, sha256: f.sha256, field: f.field } }));
const fact = (p: EvidenceProjection, field: Field) => p.facts.find(f => f.field === field)!;
const valueClaim = (p: EvidenceProjection, field: Field, patch: Record<string, unknown> = {}, citation: Record<string, unknown> = {}) => {
  const f = fact(p, field);
  return { claim: 'value', field, value: f.value, unit: f.unit, ...patch, citation: { runId: f.runId, kind: f.kind, sha256: f.sha256, field, ...citation } };
};
/** In-memory source over stored artifacts, with an optional per-kind override for lying adapters. */
const memorySource = (s: Seeded, override: Partial<Record<ArtifactKind, () => any>> = {}): ArtifactSource => ({
  artifact: (runId, kind) => override[kind] ? override[kind]!() : runId === s.runId ? ({ 'research-proposal': s.proposal, 'backtest-result': s.result, review: s.review } as const)[kind] : null,
});
const statusOf = (v: ReturnType<typeof validateClaims>, i = 0) => v.results[i].status;

test('Researcher receives only proposal facts and the Reviewer can cite the same-run backtest', () => {
  const s = seedRun();
  try {
    const context = { inputSha256: canonicalHash(s.hypothesis), trialId: s.trialId };
    const research = requestFor(s, LATER, ['research-proposal']);
    const ready = requestFor(s, LATER, ['research-proposal', 'backtest-result']);
    const source = memorySource(s, { 'backtest-result': () => { throw new Error('result is outside the Researcher scope'); } });
    const first = rehearseFixtureRole(source, research, context, 'researcher', packet => {
      expect(packet.facts.every(f => f.kind === 'research-proposal')).toBe(true);
      expect(JSON.stringify(packet)).not.toContain(s.result.sha256);
      return deterministicRoleFixture(packet);
    });
    expect(first.status).toBe('validated-fixture');
    expect(first).toEqual(rehearseFixtureRole(source, research, context, 'researcher'));
    expect(() => rehearseFixtureRole(source, ready, context, 'researcher')).toThrow('exactly the researcher artifacts');
    const reviewed = rehearseFixtureRole(memorySource(s), ready, context, 'reviewer');
    expect(reviewed.status).toBe('validated-fixture');
    expect(reviewed.approval).toBe(false);
    expect(reviewed.packet.facts).toContainEqual(expect.objectContaining({ field: 'result.trialId', value: s.trialId }));
  } finally { rmSync(s.parent, { recursive: true, force: true }); }
});

test('role scope blocks future evidence and rejects unsupported, incomplete and authority-shaped output', () => {
  const s = seedRun();
  try {
    const scope = requestFor(s, LATER, ['research-proposal', 'backtest-result']);
    const run = { inputSha256: canonicalHash(s.hypothesis), trialId: s.trialId };
    let calls = 0;
    const blocked = rehearseFixtureRole(memorySource(s, { 'backtest-result': () => ({ ...s.result, publishedAt: '2999-01-02T00:00:00.000Z' }) }),
      scope, run, 'reviewer', () => { calls++; return null; });
    expect(blocked.status).toBe('blocked-evidence');
    expect(calls).toBe(0);
    const source = memorySource(s);
    expect(rehearseFixtureRole(source, scope, { ...run, trialId: crypto.randomUUID() }, 'reviewer').status).toBe('blocked-evidence');
    expect(rehearseFixtureRole(source, scope, run, 'reviewer', () => { throw new Error('private provider detail'); })).toMatchObject({ status: 'provider-failed' });
    const check = (mutate: (response: any) => void) => rehearseFixtureRole(source, scope, run, 'reviewer', packet => {
      const response = deterministicRoleFixture(packet);
      mutate(response);
      return response;
    });
    expect(check(r => { r.approval = true; }).status).toBe('invalid-response');
    expect(check(r => { r.claims.pop(); }).status).toBe('invalid-response');
    expect(check(r => { r.claims[0].citation.sha256 = 'a'.repeat(64); }).status).toBe('invalid-claims');
    expect(check(r => { r.claims[0] = { claim: 'unknown', field: r.claims[0].field }; }).status).toBe('invalid-claims');
    expect(check(r => { r.claims[0] = r.claims.at(-1); }).status).toBe('invalid-claims');
  } finally { rmSync(s.parent, { recursive: true, force: true }); }
});

test('real store: read-only projection recomputes every synthetic fact and leaves workspace bytes unchanged', () => {
  const s = seedRun();
  try {
    const before = snapshot(s.dir);
    const p = withRunEvidence(s.dir, requestFor(s), tools => tools.project());
    // As in the CLI inspect test: read-only SQLite may leave empty -wal/-shm sidecars; database bytes are unchanged.
    const after = snapshot(s.dir), main = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).filter(([f]) => !/-(wal|shm)$/.test(f)));
    expect(main(after)).toEqual(main(before));
    for (const [f, digest] of Object.entries(after)) if (f.endsWith('-wal')) expect(digest).toBe(sha256(''));
    expect(p).toMatchObject({ schema: 'algory-workbench-evidence-v1', synthetic: true, approval: false, runId: s.runId, asOf: LATER, unknown: [] });
    expect(p.artifacts.map(a => [a.kind, a.status, a.sha256])).toEqual([['research-proposal', 'in-scope', s.proposal.sha256], ['backtest-result', 'in-scope', s.result.sha256], ['review', 'in-scope', s.review.sha256]]);
    expect(p.facts.map(f => f.field)).toEqual(Object.keys(FIELDS) as Field[]);
    // Independent recomputation in the test: regenerate the series and rerun the stub rule.
    const metrics = stubRule(s.series, s.proposal.body.candidate.params);
    expect(fact(p, 'result.syntheticScoreUnits').value).toBe(metrics.syntheticScoreUnits);
    expect(fact(p, 'result.positionChanges')).toMatchObject({ value: metrics.positionChanges, unit: 'count' });
    expect(fact(p, 'result.maxSyntheticDrawdownUnits')).toMatchObject({ value: metrics.maxSyntheticDrawdownUnits, unit: 'synthetic-units' });
    expect(fact(p, 'result.seriesSha256').value).toBe(sha256(s.series.join('\n')));
    expect(fact(p, 'result.bars')).toMatchObject({ value: 500, unit: 'bars' });
    expect(fact(p, 'proposal.hypothesisSha256').value).toBe(canonicalHash(s.hypothesis));
    expect(fact(p, 'result.trialId').value).toBe(s.trialId);
    expect([fact(p, 'review.checksTotal').value, fact(p, 'review.checksPassed').value, fact(p, 'review.checksFailed').value]).toEqual([2, 2, 0]);
    for (const field of ['binding.resultCitesProposal', 'binding.reviewCitesProposal', 'binding.reviewCitesResult'] as Field[]) expect(fact(p, field).value).toBe(true);
    expect(fact(p, 'result.bars').evidenceId).toBe(`workbench:${s.runId}/backtest-result@${s.result.sha256}#result.bars`);
    expect(JSON.stringify(p)).not.toMatch(/profit|"approval":true|promot|order/i);
  } finally { rmSync(s.parent, { recursive: true, force: true }); }
});

test('positive claims: every cited fact, plus explicit unknowns for out-of-scope fields, validate', () => {
  const s = seedRun();
  try {
    withRunEvidence(s.dir, requestFor(s), tools => {
      const all = tools.validate(citeAll(tools.project()));
      expect(all).toMatchObject({ valid: true, setError: null, counts: { claims: 23, supported: 23, rejected: 0, answerableFields: 23 } });
    });
    // Only the result is in scope: review and proposal fields must be explicit unknowns.
    withRunEvidence(s.dir, requestFor(s, LATER, ['backtest-result']), tools => {
      const p = tools.project();
      expect(p.unknown).toContainEqual({ field: 'review.verdict', reason: 'not-requested' });
      expect(p.unknown).toContainEqual({ field: 'binding.resultCitesProposal', reason: 'depends-on-unavailable' });
      const v = tools.validate([valueClaim(p, 'result.positionChanges'), { claim: 'unknown', field: 'review.verdict' }, { claim: 'unknown', field: 'result.bars' }]);
      expect(v.valid).toBe(true);
      expect(v.results.map(r => r.status)).toEqual(['supported', 'unknown-accepted', 'unknown-answerable']);
      expect(v.counts).toMatchObject({ supported: 1, unknownAccepted: 1, unknownAnswerable: 1, rejected: 0 });
    });
  } finally { rmSync(s.parent, { recursive: true, force: true }); }
});

test('negative claims fail closed with a specific status and invalidate the set', () => {
  const s = seedRun(), source = memorySource(s), req = requestFor(s);
  const p = projectEvidence(source, req);
  const other = seedRun('other-run', 8);
  try {
    const check = (claim: unknown, status: ClaimStatus) => {
      const v = validateClaims(source, req, [valueClaim(p, 'result.bars'), claim]);
      expect(v.valid).toBe(false);
      expect(statusOf(v, 1)).toBe(status);
    };
    check(valueClaim(p, 'result.syntheticScoreUnits', { value: (fact(p, 'result.syntheticScoreUnits').value as number) + 1 }), 'wrong-value');
    check(valueClaim(p, 'result.positionChanges', { value: String(fact(p, 'result.positionChanges').value) }), 'wrong-value');
    check(valueClaim(p, 'result.syntheticScoreUnits', { unit: 'count' }), 'wrong-unit');
    check(valueClaim(p, 'result.bars'), 'duplicate-claim');
    check({ claim: 'unknown', field: 'result.bars' }, 'duplicate-claim');
    check(valueClaim(p, 'result.positionChanges', {}, { runId: other.runId }), 'cross-run-citation');
    check(valueClaim(p, 'result.positionChanges', {}, { sha256: other.result.sha256 }), 'citation-digest-mismatch');
    check(valueClaim(p, 'result.positionChanges', {}, { field: 'result.barsInMarket' }), 'citation-field-mismatch');
    check(valueClaim(p, 'result.positionChanges', {}, { kind: 'review', sha256: s.review.sha256 }), 'citation-kind-mismatch');
    check({ claim: 'unknown', field: 'result.trialId', citation: valueClaim(p, 'result.trialId').citation }, 'unknown-with-citation');
    check({ claim: 'unknown', field: 'review.verdict', value: 'fixture-consistent' }, 'unknown-with-citation');
    check({ ...valueClaim(p, 'result.bars'), field: 'result.sharpe' }, 'unknown-field');
    check({ claim: 'unknown', field: 'result.profit' }, 'unknown-field');
    check({ ...valueClaim(p, 'result.barsInMarket'), extra: 1 }, 'malformed');
    check(valueClaim(p, 'result.barsInMarket', { value: 1.5 }), 'malformed');
    check(valueClaim(p, 'result.barsInMarket', { value: { $ref: '/metrics/0' } }), 'malformed');
    check(valueClaim(p, 'result.barsInMarket', {}, { sha256: 'NOT-HEX' }), 'malformed');
    check({ claim: 'value', field: 'result.barsInMarket', value: 1, unit: 'bars', citation: 'workbench:x#result.barsInMarket' }, 'malformed');
    check({ claim: 'approve', field: 'result.bars' }, 'malformed');
    check(null, 'malformed');
    // Future: the artifacts exist but were published after asOf, so citing them is refused.
    const early = { ...req, asOf: EARLIER };
    const future = validateClaims(source, early, [valueClaim(p, 'result.bars')]);
    expect([future.valid, statusOf(future)]).toEqual([false, 'future-citation']);
    expect(projectEvidence(source, early).facts).toEqual([]);
    expect(validateClaims(source, early, [{ claim: 'unknown', field: 'result.bars' }]).valid).toBe(true);
    // Set-level failures.
    expect(validateClaims(source, req, []).setError).toBe('empty');
    expect(validateClaims(source, req, Array(1)).results).toEqual([{ index: 0, field: null, status: 'malformed' }]);
    expect(() => projectEvidence(source, { ...req, expected: Array(1) })).toThrow(EvidenceRequestError);
    expect(validateClaims(source, req, { claims: [] }).setError).toBe('not-an-array');
    expect(validateClaims(source, req, Array.from({ length: EVIDENCE_LIMITS.claims + 1 }, () => ({ claim: 'unknown', field: 'result.bars' }))).setError).toBe('too-many-claims');
  } finally { rmSync(s.parent, { recursive: true, force: true }); rmSync(other.parent, { recursive: true, force: true }); }
});

test('the seam is not trusted: lying, foreign, oversized, malformed or failing sources make facts unknown', () => {
  const s = seedRun();
  try {
    const req = requestFor(s);
    const statuses = (override: Parameters<typeof memorySource>[1]) => {
      const p = projectEvidence(memorySource(s, override), req);
      return { status: p.artifacts.find(a => a.kind === 'backtest-result')!.status, p };
    };
    const forged = { ...s.result, body: { ...s.result.body, metrics: { ...s.result.body.metrics, syntheticScoreUnits: 999_999 } } };
    expect(statuses({ 'backtest-result': () => forged }).status).toBe('digest-mismatch');
    expect(statuses({ 'backtest-result': () => ({ ...s.result, bytes: s.result.bytes + 1 }) }).status).toBe('digest-mismatch');
    expect(statuses({ 'backtest-result': () => ({ ...s.result, runId: '00000000-0000-4000-8000-000000000000' }) }).status).toBe('identity-mismatch');
    expect(statuses({ 'backtest-result': () => ({ ...s.review }) }).status).toBe('identity-mismatch');
    expect(statuses({ 'backtest-result': () => { throw new Error('tampered'); } }).status).toBe('unreadable');
    expect(statuses({ 'backtest-result': () => null }).status).toBe('missing');
    const huge = { ...s.result.body, label: `SYNTHETIC FIXTURE ${'x'.repeat(EVIDENCE_LIMITS.artifactBytes)}` };
    expect(statuses({ 'backtest-result': () => ({ ...s.result, body: huge, sha256: sha256(canonicalJson(huge)) }) }).status).toBe('oversize');
    // Self-consistent but outside the closed v1 shape: needs a matching expected digest to get past the digest check.
    const shaped = (body: any) => {
      const sha = sha256(canonicalJson(body)), artifact = { ...s.result, body, sha256: sha, bytes: Buffer.byteLength(canonicalJson(body)) };
      const r = { ...req, expected: req.expected.map(e => e.kind === 'backtest-result' ? { kind: e.kind, sha256: sha } : e) };
      return projectEvidence(memorySource(s, { 'backtest-result': () => artifact }), r).artifacts.find(a => a.kind === 'backtest-result')!.status;
    };
    expect(shaped({ ...s.result.body, pnlUsd: 5 })).toBe('unsupported-shape');
    expect(shaped({ ...s.result.body, metrics: { ...s.result.body.metrics, positionChanges: 1.5 } })).toBe('unsupported-shape');
    expect(shaped({ ...s.result.body, synthetic: false })).toBe('unsupported-shape');
    expect(shaped({ ...s.result.body, metrics: { ...s.result.body.metrics, barsInMarket: 501 } })).toBe('unsupported-shape');
    expect(shaped(s.result.body)).toBe('in-scope');
    // A review whose verdict contradicts its own checks is refused rather than projected.
    const lying = { ...s.review.body, verdict: 'fixture-consistent', checks: [{ check: 'x', passed: false }] };
    const lyingSha = sha256(canonicalJson(lying));
    const lyingReq = { ...req, expected: req.expected.map(e => e.kind === 'review' ? { kind: e.kind, sha256: lyingSha } : e) };
    expect(projectEvidence(memorySource(s, { review: () => ({ ...s.review, body: lying, sha256: lyingSha, bytes: Buffer.byteLength(canonicalJson(lying)) }) }), lyingReq)
      .artifacts.find(a => a.kind === 'review')!.status).toBe('unsupported-shape');
    // A forged result with consistent fields cannot be cited: the claim names the forged value, the validator re-reads the source.
    const { p } = statuses({ 'backtest-result': () => forged });
    expect(p.unknown).toContainEqual({ field: 'result.syntheticScoreUnits', reason: 'digest-mismatch' });
    const v = validateClaims(memorySource(s, { 'backtest-result': () => forged }), req,
      [{ claim: 'value', field: 'result.syntheticScoreUnits', value: 999_999, unit: 'synthetic-units', citation: { runId: s.runId, kind: 'backtest-result', sha256: s.result.sha256, field: 'result.syntheticScoreUnits' } }]);
    expect([v.valid, statusOf(v)]).toEqual([false, 'citation-not-in-scope']);
  } finally { rmSync(s.parent, { recursive: true, force: true }); }
});

test('expected digests pin the evidence: a caller digest that differs from the store yields no facts for that kind', () => {
  const s = seedRun(), other = seedRun('other-run', 9);
  try {
    const req = { ...requestFor(s), expected: [{ kind: 'backtest-result', sha256: other.result.sha256 }, { kind: 'review', sha256: s.review.sha256 }] };
    withRunEvidence(s.dir, req, tools => {
      const p = tools.project();
      expect(p.artifacts.map(a => a.status)).toEqual(['not-requested', 'digest-mismatch', 'in-scope']);
      expect(p.facts.some(f => f.kind === 'backtest-result')).toBe(false);
      expect(p.unknown).toContainEqual({ field: 'binding.reviewCitesResult', reason: 'depends-on-unavailable' });
      expect(fact(p, 'review.citedResultSha256').value).toBe(s.result.sha256);
    });
  } finally { rmSync(s.parent, { recursive: true, force: true }); rmSync(other.parent, { recursive: true, force: true }); }
});

test('a failed check is projected as a fact, never as approval or a score', () => {
  const s = seedRun('failed-review', 7, { failCheck: true });
  try {
    const p = withRunEvidence(s.dir, requestFor(s), tools => tools.project());
    expect([fact(p, 'review.verdict').value, fact(p, 'review.checksPassed').value, fact(p, 'review.checksFailed').value]).toEqual(['fixture-inconsistent', 1, 1]);
    expect(p.approval).toBe(false);
  } finally { rmSync(s.parent, { recursive: true, force: true }); }
});

test('a tampered store row makes that artifact unreadable; requests are validated strictly', () => {
  const s = seedRun();
  try {
    const db = new Database(join(s.dir, 'workbench.sqlite'));
    try {
      const triggers = db.query("SELECT name, sql FROM sqlite_master WHERE type='trigger' ORDER BY name").all() as { name: string; sql: string }[];
      db.exec('BEGIN IMMEDIATE');
      for (const t of triggers) db.exec(`DROP TRIGGER ${t.name}`);
      db.query("UPDATE artifacts SET body=replace(body, '\"bars\":500', '\"bars\":501') WHERE kind='backtest-result'").run();
      for (const t of triggers) db.exec(t.sql);
      db.exec('COMMIT');
    } finally { db.close(); }
    const p = withRunEvidence(s.dir, requestFor(s), tools => tools.project());
    expect(p.artifacts.map(a => a.status)).toEqual(['in-scope', 'unreadable', 'in-scope']);
    expect(fact(p, 'binding.reviewCitesProposal').value).toBe(true);
    const { source, close } = openArtifactSource(s.dir);
    try {
      const good = requestFor(s);
      for (const bad of [null, { ...good, extra: 1 }, { ...good, runId: s.runId.toUpperCase() }, { ...good, runId: 'evidence-run' }, { ...good, asOf: '2026-01-01' },
        { ...good, asOf: '2026-01-01T00:00:00Z' }, { ...good, expected: [] }, { ...good, expected: [...good.expected, good.expected[0]] },
        { ...good, expected: [good.expected[0], good.expected[0]] }, { ...good, expected: [{ kind: 'trial', sha256: 'a'.repeat(64) }] },
        { ...good, expected: [{ kind: 'review', sha256: 'A'.repeat(64) }] }, { ...good, expected: [{ kind: 'review', sha256: 'a'.repeat(64), path: 'x' }] }])
        expect(() => projectEvidence(source, bad)).toThrow(EvidenceRequestError);
      expect(() => evidenceTools(source, { ...good, asOf: 'now' })).toThrow(EvidenceRequestError);
    } finally { close(); }
    expect(() => source.artifact(s.runId, 'review')).toThrow('closed');
    expect(() => withRunEvidence(s.dir, requestFor(s), async () => 1)).toThrow('synchronous');
  } finally { rmSync(s.parent, { recursive: true, force: true }); }
});

test('tools re-read the source on every validation instead of trusting an earlier projection', () => {
  const s = seedRun();
  try {
    let forge = false;
    const forged = { ...s.result, body: { ...s.result.body, bars: 499 } };
    const tools = evidenceTools(memorySource(s, { 'backtest-result': () => forge ? forged : s.result }), requestFor(s));
    const claims = citeAll(tools.project());
    expect(tools.validate(claims).valid).toBe(true);
    forge = true;
    const v = tools.validate(claims);
    expect(v.valid).toBe(false);
    expect(v.results.filter(r => r.status === 'citation-not-in-scope').map(r => r.field)).toEqual(Object.keys(FIELDS).filter(f => FIELDS[f as Field].kind === 'backtest-result') as Field[]);
  } finally { rmSync(s.parent, { recursive: true, force: true }); }
});

test('the pure core imports only stable types, canonical hashing and nothing with I/O', () => {
  const core = readFileSync(resolve(import.meta.dir, '..', 'src', 'evidence-reader.ts'), 'utf8');
  const imports = [...core.matchAll(/^import .*$/gm)].map(m => m[0]);
  expect(imports).toEqual([
    "import type { BacktestResult, ResearchProposal, Review } from './agents';",
    "import type { Artifact, ArtifactKind } from './workspace';",
    "import { HEX64, UUID, canonicalJson, sha256 } from './ids';",
  ]);
  expect(core).not.toMatch(/\bfetch\(|WebSocket|Bun\.(spawn|file|write|connect)|Date\.now|new Date\(\)|process\.env|readFileSync|Database/);
});

// Real graph run: only where the pinned LangGraph package is installed (Codex's Windows checkout).
const langgraph = installedVersion('@langchain/langgraph') === '1.7.5';
test.skipIf(!langgraph)('genuine workflow run: digests from the run report pin a fully supported claim set', async () => {
  const { MemorySaver } = await import('@langchain/langgraph');
  const { runWorkbench } = await import('../src/workflow');
  const parent = temp(), dir = join(parent, 'ws');
  try {
    initWorkspace(dir);
    const ws = Workspace.open(dir);
    let report: any;
    try { report = await runWorkbench(ws, 'evidence-e2e', { hypothesis: buildHypothesis({ name: 'synthetic-reversion-demo', seed: 11 }) }, { checkpointer: { saver: new MemorySaver(), label: 'injected-test' } }); }
    finally { ws.close(); }
    expect(report.status).toBe('completed');
    const request = { runId: report.run.runId, asOf: LATER, expected: report.artifacts.map((a: any) => ({ kind: a.kind, sha256: a.sha256 })) };
    withRunEvidence(dir, request, tools => {
      const p = tools.project();
      expect(p.unknown).toEqual([]);
      expect(fact(p, 'review.verdict').value).toBe('fixture-consistent');
      expect(fact(p, 'review.checksFailed').value).toBe(0);
      expect(tools.validate(citeAll(p)).valid).toBe(true);
    });
    const cli = resolve(import.meta.dir, '../src/cli.ts');
    const argv = [process.execPath, cli, 'evidence', '--lab-dir', dir, '--run', 'evidence-e2e', '--as-of', LATER];
    const args = request.expected.flatMap((a: { kind: string; sha256: string }) => ['--expect', `${a.kind}=${a.sha256}`]);
    const result = Bun.spawnSync([...argv, ...args]);
    expect(result.exitCode).toBe(0);
    const projection: EvidenceProjection = JSON.parse(result.stdout.toString());
    expect(projection.facts).toHaveLength(23);
    expect(projection.unknown).toEqual([]);
    expect(Bun.spawnSync(argv).exitCode).toBe(2);
    const roleArgs = [process.execPath, cli, 'rehearse-role', '--lab-dir', dir, '--run', 'evidence-e2e', '--as-of', LATER];
    const before = snapshot(dir);
    const researcher = Bun.spawnSync([...roleArgs, '--role', 'researcher', ...args.slice(0, 2)]);
    const reviewer = Bun.spawnSync([...roleArgs, '--role', 'reviewer', ...args.slice(0, 4)]);
    expect(researcher.exitCode).toBe(0);
    expect(reviewer.exitCode).toBe(0);
    expect(JSON.parse(researcher.stdout.toString())).toMatchObject({ status: 'validated-fixture', packet: { role: 'researcher' }, approval: false });
    expect(JSON.parse(reviewer.stdout.toString())).toMatchObject({ status: 'validated-fixture', packet: { role: 'reviewer' }, approval: false });
    expect(Bun.spawnSync([...roleArgs, '--role', 'researcher', ...args.slice(0, 4)]).exitCode).toBe(1);
    const transcriptFile = join(parent, 'reviewer-transcript.json');
    const recordArgs = [...roleArgs, '--role', 'reviewer', ...args.slice(0, 4)];
    const recorded = Bun.spawnSync([...recordArgs, '--transcript-out', transcriptFile]);
    expect(recorded.exitCode).toBe(0);
    const { transcript, ...recordResult } = JSON.parse(recorded.stdout.toString());
    expect(transcript.sha256).toBe(sha256(readFileSync(transcriptFile)));
    expect(Bun.spawnSync([...recordArgs, '--transcript-out', transcriptFile]).exitCode).toBe(1);
    const replayArgs = ['--transcript-in', transcriptFile, '--transcript-sha256', transcript.sha256];
    const replay = Bun.spawnSync([...recordArgs, ...replayArgs]);
    expect(replay.exitCode).toBe(0);
    expect(JSON.parse(replay.stdout.toString())).toEqual(recordResult);
    const later = recordArgs.map(arg => arg === LATER ? new Date(Date.parse(LATER) + 1000).toISOString() : arg);
    expect(Bun.spawnSync([...later, ...replayArgs]).exitCode).toBe(1);
    const changed = JSON.parse(readFileSync(transcriptFile, 'utf8'));
    changed.response.claims[0].value = '0'.repeat(64);
    changed.responseSha256 = canonicalHash(changed.response);
    const changedBytes = `${canonicalJson(changed)}\n`;
    writeFileSync(transcriptFile, changedBytes);
    expect(Bun.spawnSync([...recordArgs, ...replayArgs]).exitCode).toBe(1);
    const repinned = Bun.spawnSync([...recordArgs, ...replayArgs.slice(0, 3), sha256(changedBytes)]);
    expect(repinned.exitCode).toBe(1);
    expect(JSON.parse(repinned.stdout.toString()).status).toBe('invalid-claims');
    const persisted = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).filter(([name]) => !/-(wal|shm)$/.test(name)));
    expect(persisted(snapshot(dir))).toEqual(persisted(before));
  } finally { rmSync(parent, { recursive: true, force: true }); }
});
if (!langgraph) console.log('Evidence reader: genuine workflow-run case skipped (pinned @langchain/langgraph 1.7.5 not installed)');
