import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { canonicalBytes, canonicalJson, manifestShapeErrors, resolvePointer, sha256Hex, strictJsonParse, verifyPaperReleaseManifest, EXTERNAL_PREREQUISITES, RELEASE_POLICY, type ReleaseReview } from '../src/paper-release-manifest';
import { assembleReleaseCandidate, fixtureEncoder, fixtureReleaseSpecs, syntheticReleaseChain, FIXTURE_NOW, type AssembledRelease, type Encoder, type ReleaseSpec } from '../src/paper-release-manifest-fixture';
import { main } from '../scripts/paper-release-manifest';
import { paperApprovalPayload, verifyPaperOperatorApproval } from '../src/paper-release-approval';

// Test-only positive control: an unpinned generic schema with synthetic=false facts. It exists to
// prove each block is caused by the specific defect under test. Even this reaches only
// "prequalified-pending-external-prerequisites", never an approval.
const TEST_SCHEMA = 'acme.research-evidence.v1';
const testEncoder: Encoder = e => ({ schema: TEST_SCHEMA, document: { schema: TEST_SCHEMA, facts: e.facts }, locators: Object.fromEntries(Object.keys(e.facts).map(k => [k, `/facts/${k}`])) });
/** Entry by id or, for per-release roles, by kind (adjust hooks run on both releases). */
const entry = (s: ReleaseSpec, idOrKind: string) => s.entries.find(e => e.id === idOrKind || e.kind === idOrKind)!;
const control = (adjust: (s: ReleaseSpec) => void = () => {}, encode = testEncoder) =>
  syntheticReleaseChain(encode, s => { (s.header as any).purpose = 'candidate'; for (const e of s.entries) e.facts.synthetic = false; adjust(s); });
const verify = (r: AssembledRelease, now: string, extra: Partial<Parameters<typeof verifyPaperReleaseManifest>[0]> = {}) =>
  verifyPaperReleaseManifest({ manifestBytes: r.manifestBytes, expectedManifestSha256: r.manifestSha256, evidence: r.evidence, now,
    expectedChainHead: r.manifest.previous?.manifestSha256 ?? null, ...extra });
const codes = (r: ReleaseReview) => [...new Set(r.blocked.map(b => b.code))].sort();
/** Re-serialize a mutated manifest canonically with a fresh digest (an attacker who controls the manifest). */
function reseal(r: AssembledRelease, mutate: (m: any) => void): AssembledRelease {
  const m = JSON.parse(new TextDecoder().decode(r.manifestBytes)); mutate(m);
  const manifestBytes = canonicalBytes(m);
  return { manifest: m, manifestBytes, manifestSha256: sha256Hex(manifestBytes), evidence: { ...r.evidence } };
}
const AUTHORITY: ReleaseReview['authority'] = { releaseApproved: false, paperActivation: false, liveExecution: false, orderControl: false, databaseWrites: false };

test('synthetic structural fixture is well-formed but can never be eligible', () => {
  const chain = syntheticReleaseChain();
  const genesis = verify(chain.genesis, FIXTURE_NOW.genesis), next = verify(chain.next, FIXTURE_NOW.next, { previousManifestBytes: chain.genesis.manifestBytes });
  for (const r of [genesis, next]) {
    expect(r.status).toBe('blocked'); expect(r.structurallyQualified).toBe(false); expect(r.authority).toEqual(AUTHORITY);
    expect(codes(r)).toEqual(['fixture-never-eligible', 'synthetic']);
    expect(r.blocked.filter(b => b.code === 'synthetic')).toHaveLength(7);
  }
  // Relabel as a candidate and declare synthetic=false: the pinned fixture schema still forces synthetic.
  const relabeled = syntheticReleaseChain(fixtureEncoder, s => { (s.header as any).purpose = 'candidate'; for (const e of s.entries) e.facts.synthetic = false; });
  const r = verify(relabeled.genesis, FIXTURE_NOW.genesis);
  expect(r.status).toBe('blocked'); expect(codes(r)).toEqual(['fact-contradiction']);
  expect(r.blocked.every(b => b.path.endsWith('.synthetic'))).toBe(true);
  // Point the synthetic locator elsewhere: pinned locators cannot be redirected.
  const redirected = reseal(relabeled.genesis, m => { for (const e of m.evidence) e.locators.synthetic = '/facts/marketId'; });
  const redirect = verify(redirected, FIXTURE_NOW.genesis);
  expect(redirect.status).toBe('blocked'); expect(codes(redirect)).toEqual(['locator']); expect(redirect.blocked).toHaveLength(7);
  // Even rewriting the document bytes themselves to synthetic=false is still forced synthetic.
  const rewritten = syntheticReleaseChain(e => { const x = fixtureEncoder(e); return { ...x, document: { ...x.document, synthetic: false } }; },
    s => { (s.header as any).purpose = 'candidate'; for (const e of s.entries) e.facts.synthetic = false; });
  expect(verify(rewritten.genesis, FIXTURE_NOW.genesis).status).toBe('blocked');
});

test('positive control reaches only prequalified-pending-external-prerequisites, never approval', () => {
  const chain = control();
  const genesis = verify(chain.genesis, FIXTURE_NOW.genesis), next = verify(chain.next, FIXTURE_NOW.next, { previousManifestBytes: chain.genesis.manifestBytes });
  for (const r of [genesis, next]) {
    expect(r.blocked).toEqual([]); expect(r.status).toBe('prequalified-pending-external-prerequisites');
    expect(r.authority).toEqual(AUTHORITY); expect(r.externalPrerequisites).toEqual(EXTERNAL_PREREQUISITES);
    expect(r.scope).toContain('Not a release approval');
    expect((r.facts!.evidence as any[]).every(e => e.bytesVerified && e.factsBlocked.length === 0)).toBe(true);
  }
  expect((next.facts!.previous as any).check).toEqual({ releaseId: 'btc-paper-fixture-r1', sequence: 1, manifestSha256: chain.genesis.manifestSha256, verified: true });
});

test('operator signature pins identity, report, risk and exact release bytes without authority', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyDer = publicKey.export({ format: 'der', type: 'spki' });
  const identity = { operatorId: 'fixture-operator', publicKeySha256: sha256Hex(publicKeyDer) };
  const { genesis } = control();
  const input = { manifestBytes: genesis.manifestBytes, expectedManifestSha256: genesis.manifestSha256,
    evidence: genesis.evidence, expectedChainHead: null, now: FIXTURE_NOW.genesis };
  const expiresAt = new Date(Date.parse(input.now) + 3600_000).toISOString();
  const payload = paperApprovalPayload(input, identity, expiresAt);
  const approval = { approvalBytes: payload.bytes, signature: sign(null, payload.bytes, privateKey), publicKeyDer };
  const receipt = verifyPaperOperatorApproval(input, identity, approval);
  expect(receipt).toMatchObject({ signatureVerified: true, approvalSha256: payload.sha256,
    manifestSha256: genesis.manifestSha256, authority: AUTHORITY, externalPrerequisites: EXTERNAL_PREREQUISITES });
  expect(() => verifyPaperOperatorApproval(input, { ...identity, operatorId: 'wrong-operator' }, approval)).toThrow('required release decision');
  expect(() => verifyPaperOperatorApproval(input, { ...identity, publicKeySha256: '0'.repeat(64) }, approval)).toThrow('pin');
  expect(() => verifyPaperOperatorApproval({ ...input, now: expiresAt }, identity, approval)).toThrow('expired');
  expect(() => paperApprovalPayload(input, identity, '2027-01-01T00:00:00.000Z')).toThrow('validity');
  const changed = Buffer.from(approval.signature);
  changed[0] ^= 1;
  expect(() => verifyPaperOperatorApproval(input, identity, { ...approval, signature: changed })).toThrow('signature verification');
  const modified = canonicalBytes({ ...JSON.parse(Buffer.from(payload.bytes).toString('utf8')), authority: { liveExecution: true } });
  expect(() => verifyPaperOperatorApproval(input, identity, { ...approval, approvalBytes: modified, signature: sign(null, modified, privateKey) })).toThrow('required release decision');
  const wrong = control(s => { s.header.limits.maxOrdersPerHour = 1; }).genesis;
  expect(() => verifyPaperOperatorApproval({ ...input, manifestBytes: wrong.manifestBytes,
    expectedManifestSha256: wrong.manifestSha256, evidence: wrong.evidence }, identity, approval)).toThrow('required release decision');
  const fixture = syntheticReleaseChain().genesis;
  expect(() => paperApprovalPayload({ ...input, manifestBytes: fixture.manifestBytes, expectedManifestSha256: fixture.manifestSha256,
    evidence: fixture.evidence }, identity, expiresAt)).toThrow('Blocked release');
});

test('operator approval CLI exports exact unsigned bytes once and verifies a separate signature', () => {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-approval-'));
  try {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const keyFile = join(root, 'key.der'), manifest = join(root, 'manifest.json'), evidence = join(root, 'evidence');
    const decisionFile = join(root, 'approval.json'), signatureFile = join(root, 'signature.bin');
    const key = publicKey.export({ format: 'der', type: 'spki' });
    const { genesis } = control();
    mkdirSync(evidence);
    for (const [name, bytes] of Object.entries(genesis.evidence)) writeFileSync(join(evidence, name), bytes);
    writeFileSync(keyFile, key); writeFileSync(manifest, genesis.manifestBytes);
    const opts = ['--manifest', manifest, '--sha256', genesis.manifestSha256, '--chain-head', 'none', '--evidence-dir', evidence,
      '--now', FIXTURE_NOW.genesis, '--operator-id', 'fixture-operator', '--operator-key-sha256', sha256Hex(key)];
    const expires = new Date(Date.parse(FIXTURE_NOW.genesis) + 3600_000).toISOString();
    const exportArgs = ['approval-payload', ...opts, '--approval-expires', expires, '--out', decisionFile];
    expect(main(exportArgs).code).toBe(0);
    expect(main(exportArgs).code).toBe(64);
    writeFileSync(signatureFile, sign(null, readFileSync(decisionFile), privateKey));
    const checked = main(['approval-check', ...opts, '--approval', decisionFile, '--operator-key', keyFile, '--signature', signatureFile]);
    expect(checked.code).toBe(3);
    expect(JSON.parse(checked.stdout)).toMatchObject({ signatureVerified: true, authority: AUTHORITY });
    const keys = join(root, 'operator-keys.json');
    const entry = { operatorId: 'fixture-operator', publicKeySha256: sha256Hex(key), enrolledAt: FIXTURE_NOW.genesis,
      expiresAt: expires, revokedAt: null };
    const enrollment = { schema: 'algory-btc-paper-operator-keys-v1', scope: 'lighter-btc-paper-candidate',
      issuedAt: FIXTURE_NOW.genesis, expiresAt: expires, keys: [entry] };
    const saveEnrollment = (data: unknown) => {
      const bytes = canonicalBytes(data);
      writeFileSync(keys, bytes);
      return sha256Hex(bytes);
    };
    const enrollmentSha256 = saveEnrollment(enrollment);
    const checkArgs = ['approval-check', ...opts, '--approval', decisionFile, '--operator-key', keyFile, '--signature', signatureFile];
    expect(main([...checkArgs, '--operator-keys', keys]).code).toBe(64);
    const enrolled = main([...checkArgs, '--operator-keys', keys, '--operator-keys-sha256', enrollmentSha256]);
    expect(enrolled.code).toBe(3);
    expect(JSON.parse(enrolled.stdout)).toMatchObject({ signatureVerified: true, authority: AUTHORITY,
      enrollment: { status: 'enrolled-key-verified', enrollmentSha256 } });
    const revoked = saveEnrollment({ ...enrollment, keys: [{ ...entry, revokedAt: FIXTURE_NOW.genesis }] });
    expect(main([...checkArgs, '--operator-keys', keys, '--operator-keys-sha256', enrollmentSha256]).stderr).toContain('trusted pin');
    expect(main([...checkArgs, '--operator-keys', keys, '--operator-keys-sha256', revoked]).stderr).toContain('revoked');
    const untouched = join(root, 'revoked-payload.json');
    const blocked = main(['approval-payload', ...opts, '--approval-expires', expires, '--out', untouched,
      '--operator-keys', keys, '--operator-keys-sha256', revoked]);
    expect(blocked.stderr).toContain('revoked');
    expect(() => readFileSync(untouched)).toThrow('ENOENT');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('verification and assembly are deterministic and never mutate inputs', () => {
  const a = control(), b = control();
  expect(a.genesis.manifestSha256).toBe(b.genesis.manifestSha256);
  expect(Object.entries(a.genesis.evidence).map(([k, v]) => [k, sha256Hex(v)])).toEqual(Object.entries(b.genesis.evidence).map(([k, v]) => [k, sha256Hex(v)]));
  const bytes = Uint8Array.from(a.genesis.manifestBytes), evidence = Object.freeze({ ...a.genesis.evidence });
  const one = verify({ ...a.genesis, evidence }, FIXTURE_NOW.genesis), two = verify({ ...a.genesis, evidence }, FIXTURE_NOW.genesis);
  expect(canonicalJson(one)).toBe(canonicalJson(two));
  expect(Buffer.from(a.genesis.manifestBytes).equals(Buffer.from(bytes))).toBe(true);
  expect(canonicalJson(verify(syntheticReleaseChain().genesis, FIXTURE_NOW.genesis))).toBe(canonicalJson(verify(syntheticReleaseChain().genesis, FIXTURE_NOW.genesis)));
});

test('strict bounded canonical shape refuses ambiguity, extra authority and non-BTC scope', () => {
  const g = control().genesis, now = FIXTURE_NOW.genesis;
  const pretty = new TextEncoder().encode(JSON.stringify(g.manifest, null, 2));
  expect(codes(verifyPaperReleaseManifest({ manifestBytes: pretty, expectedManifestSha256: sha256Hex(pretty), evidence: g.evidence, now, expectedChainHead: null }))).toEqual(['manifest-bytes']);
  const text = new TextDecoder().decode(g.manifestBytes), dup = new TextEncoder().encode(text.replace('{"bindings"', '{"releaseId":"other-release","bindings"'));
  expect(codes(verifyPaperReleaseManifest({ manifestBytes: dup, expectedManifestSha256: sha256Hex(dup), evidence: g.evidence, now, expectedChainHead: null }))).toContain('manifest-bytes');
  const bad = new Uint8Array([0xff, 0xfe, 0x7b]);
  expect(codes(verifyPaperReleaseManifest({ manifestBytes: bad, expectedManifestSha256: sha256Hex(bad), evidence: {}, now, expectedChainHead: null }))).toEqual(['manifest-bytes']);
  const huge = canonicalBytes({ ...g.manifest, pad: 'x'.repeat(300000) });
  expect(verifyPaperReleaseManifest({ manifestBytes: huge, expectedManifestSha256: sha256Hex(huge), evidence: {}, now, expectedChainHead: null }).blocked[0].detail).toContain('exceeds');
  const cases: [string, (m: any) => void, string][] = [
    ['approval claim', m => { m.approved = true; }, 'manifest.approved'],
    ['live execution', m => { m.scope.liveExecution = true; }, 'manifest.scope.liveExecution'],
    ['activation', m => { m.scope.programmaticActivation = true; }, 'manifest.scope.programmaticActivation'],
    ['other market', m => { m.market.marketId = 0; m.market.symbol = 'ETH'; }, 'manifest.market.marketId'],
    ['float money', m => { m.limits.maxOrderNotionalMicros = 1000.5; }, 'manifest.limits.maxOrderNotionalMicros'],
    ['missing expiry', m => { delete m.validity.expiresAt; }, 'manifest.validity.expiresAt'],
    ['loose time', m => { m.validity.issuedAt = '2026-02-16'; }, 'manifest.validity.issuedAt'],
    ['unknown fact', m => { m.evidence[0].facts.extra = 1; }, 'manifest.evidence[0].facts.extra'],
    ['unsorted hash list', m => { m.bindings.inputSha256s = ['f'.repeat(64), 'a'.repeat(64)]; }, 'manifest.bindings.inputSha256s'],
    ['path traversal file', m => { m.evidence[0].file = '../data.json'; }, 'manifest.evidence[0].file'],
    ['wrong schema', m => { m.schema = 'algory.btc-paper-release.manifest.v0'; }, 'manifest.schema'],
  ];
  for (const [name, mutate, path] of cases) {
    const r = verify(reseal(g, mutate), now);
    expect({ name, status: r.status, codes: codes(r), paths: r.blocked.map(b => b.path) }).toEqual({ name, status: 'blocked', codes: ['shape'], paths: expect.arrayContaining([path]) });
  }
  expect(manifestShapeErrors(g.manifest)).toEqual([]);
  expect(resolvePointer({ 'a/b': { '~x': [1, 2] } }, '/a~1b/~0x/1')).toEqual({ found: true, value: 2 });
  expect(resolvePointer({ a: [1] }, '/a/01').found).toBe(false);
});

test('exact bytes: pinned manifest digest, evidence tamper and missing evidence all block', () => {
  const chain = control(), g = chain.genesis, now = FIXTURE_NOW.genesis;
  expect(codes(verify(g, now, { expectedManifestSha256: chain.next.manifestSha256 }))).toEqual(['manifest-hash']);
  expect(codes(verify(g, now, { expectedManifestSha256: 'A'.repeat(64) }))).toEqual(['input']);
  expect(codes(verify(g, 'yesterday'))).toEqual(['input']);
  const tampered = { ...g.evidence, 'parity.json': Uint8Array.from(g.evidence['parity.json']) };
  tampered['parity.json'][tampered['parity.json'].length - 2] ^= 1;
  expect(verify(g, now, { evidence: tampered }).blocked).toEqual([{ code: 'evidence-hash', path: 'evidence:parity', detail: expect.any(String) }]);
  const { 'forward-r1.json': _gone, ...missing } = g.evidence;
  expect(verify(g, now, { evidence: missing }).blocked).toEqual([{ code: 'evidence-missing', path: 'evidence:forward-r1', detail: expect.stringContaining('not supplied') }]);
  expect(verify(g, now, { evidence: { ...g.evidence, 'unrelated.json': new Uint8Array([123, 125]) } }).status).toBe('prequalified-pending-external-prerequisites');
  // Removing an evidence role entirely.
  const noReview = reseal(g, m => { m.evidence = m.evidence.filter((e: any) => e.kind !== 'review'); });
  expect(codes(verify(noReview, now))).toEqual(['binding', 'evidence-missing']);
  const swapped = reseal(g, m => { m.bindings.paritySha256 = m.bindings.evaluationSha256; });
  expect(codes(verify(swapped, now))).toEqual(['binding']);
  const twice = reseal(g, m => { m.evidence.push({ ...m.evidence.find((e: any) => e.kind === 'input'), id: 'input-copy' }); });
  expect(codes(verify(twice, now))).toContain('evidence-duplicate');
});

test('failed, contradictory, unexposed and authority-claiming facts block', () => {
  const now = FIXTURE_NOW.genesis;
  const cases: [string, (s: ReleaseSpec) => void, string[]][] = [
    ['parity explained divergence', s => { entry(s, 'parity').facts.status = 'explained-divergence'; }, ['failed']],
    ['parity unexplained', s => { entry(s, 'parity').facts.unexplained = 1; entry(s, 'parity').facts.status = 'fail'; }, ['failed']],
    ['evaluation failed', s => { entry(s, 'evaluation').facts.verdict = 'fail'; entry(s, 'evaluation').facts.failureCount = 2; }, ['failed']],
    ['forward risk breach', s => { entry(s, 'forward').facts.riskBreaches = 1; }, ['failed']],
    ['forward unknown orders', s => { entry(s, 'forward').facts.unknownOrders = 1; }, ['failed']],
    ['reviewer objection', s => { entry(s, 'review').facts.verdict = 'objection'; entry(s, 'review').facts.openFindings = 3; }, ['failed']],
    ['evidence claims release', s => { entry(s, 'forward').facts.releaseEligible = true; }, ['authority-claim']],
    ['synthetic forward', s => { entry(s, 'forward').facts.synthetic = true; }, ['synthetic']],
    ['fee scope contradiction', s => { entry(s, 'evaluation').facts.feeTakerBps = 3; }, ['costs']],
    ['funding scope contradiction', s => { entry(s, 'forward').facts.fundingSourceDigest = 'e'.repeat(64); }, ['costs']],
    ['other candidate', s => { entry(s, 'parity').facts.candidateArtifactSha256 = 'c'.repeat(64); }, ['identity']],
    ['other market precision', s => { entry(s, 'market-metadata').facts.priceDecimals = 1; }, ['identity']],
    ['review misses evidence', s => { entry(s, 'review').facts.reviewedEvidenceSha256s = ['0'.repeat(64)]; }, ['review-scope']],
    ['insufficient forward', s => { entry(s, 'forward').facts.effectiveObservations = 12; s.header.measured.effectiveObservations = 12; }, ['insufficient']],
    ['measured mismatch', s => { s.header.measured.maxObservedLeverage = 5; }, ['measured']],
    ['limit above measured', s => { s.header.limits.maxOrdersPerHour = 6; }, ['limits']],
    ['limit above app cap', s => { s.header.limits.maxLeverage = 25; }, ['limits']],
    ['forward before freeze', s => { entry(s, 'evaluation').facts.producedAt = '2026-01-08T00:00:00.000Z'; entry(s, 'parity').facts.producedAt = '2026-01-09T00:00:00.000Z'; }, ['temporal']],
    ['funding coverage gap', s => { s.header.costs.funding.coverageFrom = '2026-01-10T00:00:00.000Z'; }, ['costs']],
  ];
  for (const [name, adjust, expected] of cases) {
    const r = verify(control(adjust).genesis, now);
    expect({ name, codes: codes(r) }).toEqual({ name, codes: expected });
  }
  // Manifest declares a value its own evidence bytes contradict.
  const g = control().genesis;
  const lie = reseal(g, m => { m.evidence.find((e: any) => e.kind === 'parity').facts.unknown = 1; });
  expect(codes(verify(lie, now))).toEqual(['fact-contradiction']);
  const unexposed = reseal(g, m => { m.evidence.find((e: any) => e.kind === 'forward').locators.riskBreaches = '/facts/notThere'; });
  expect(codes(verify(unexposed, now))).toEqual(['fact-not-exposed']);
  // The real parity fixture-run schema is pinned: forced synthetic, no candidate or production time.
  const parityRun = control(() => {}, e => e.kind === 'parity'
    ? { schema: 'algory.paper-parity.fixture-run.v1', document: { schema: 'algory.paper-parity.fixture-run.v1', observed: { venue: { marketId: 1, symbol: 'BTC' } }, report: { status: 'exact-match', counts: { unexplained: 0, unknown: 0 }, release: { eligible: false } } },
        locators: { marketId: '/observed/venue/marketId', symbol: '/observed/venue/symbol', status: '/report/status', unexplained: '/report/counts/unexplained', unknown: '/report/counts/unknown', releaseEligible: '/report/release/eligible', synthetic: '/x', producedAt: '/x', candidateArtifactSha256: '/x', configId: '/x' } }
    : testEncoder(e));
  const pr = verify(parityRun.genesis, now);
  expect(codes(pr)).toEqual(['fact-contradiction', 'fact-not-exposed']);
  expect(pr.blocked.map(b => b.path).sort()).toEqual(['evidence:parity.candidateArtifactSha256', 'evidence:parity.configId', 'evidence:parity.producedAt', 'evidence:parity.synthetic']);
});

test('stale, expired, early, overlong and simulator-stale manifests block', () => {
  const g = control().genesis;
  expect(codes(verify(g, '2026-03-01T00:00:00.000Z'))).toEqual(['expired']);
  expect(codes(verify(g, '2026-02-15T23:59:59.999Z'))).toEqual(['not-yet-valid']);
  expect(codes(verify(control(s => { s.header.validity = { issuedAt: '2026-02-22T00:00:00.000Z', expiresAt: '2026-03-05T00:00:00.000Z' }; }).genesis, '2026-02-23T00:00:00.000Z'))).toEqual(['stale']);
  expect(codes(verify(control(s => { s.header.validity.expiresAt = '2026-03-03T00:00:00.000Z'; }).genesis, FIXTURE_NOW.genesis))).toEqual(['validity']);
  expect(codes(verify(control(s => { s.header.candidate.simulatorVersion = 'replay-v3-old'; }).genesis, FIXTURE_NOW.genesis))).toEqual(['stale']);
  expect(codes(verify(control(s => { entry(s, 'review').facts.producedAt = '2026-02-17T00:00:00.000Z'; }).genesis, FIXTURE_NOW.genesis))).toEqual(['temporal']);
  expect(codes(verify(control(s => { s.header.candidate.configId = 'breakout-v1:00000000'; }).genesis, FIXTURE_NOW.genesis))).toContain('candidate');
});

test('cross-release substitution and broken release pointers block', () => {
  const chain = control(), { genesis, next } = chain, now = FIXTURE_NOW.next;
  const prev = { previousManifestBytes: genesis.manifestBytes };
  // Next release verified with the genesis forward bytes swapped in under its file name.
  expect(codes(verify(next, now, { ...prev, evidence: { ...next.evidence, 'forward-r2.json': genesis.evidence['forward-r1.json'] } }))).toEqual(['evidence-hash']);
  // Next manifest re-pointed at the genesis forward/review documents: stale reuse plus measured/stale mismatches.
  const reused = reseal(next, m => {
    const gm = genesis.manifest;
    m.evidence = m.evidence.map((e: any) => e.kind === 'forward' ? gm.evidence.find(x => x.kind === 'forward') : e.kind === 'review' ? gm.evidence.find(x => x.kind === 'review') : e);
    m.bindings.forwardSha256 = gm.bindings.forwardSha256; m.bindings.reviewSha256s = gm.bindings.reviewSha256s; m.measured = gm.measured;
  });
  const reuse = verify(reused, now, { ...prev, evidence: { ...next.evidence, ...genesis.evidence } });
  expect(codes(reuse)).toEqual(expect.arrayContaining(['reuse', 'stale', 'costs', 'review-scope']));
  // Evidence from another candidate cannot be relabeled into this release.
  const otherCandidate = control(s => { for (const e of s.entries) if ('candidateArtifactSha256' in e.facts) e.facts.candidateArtifactSha256 = 'b'.repeat(64); });
  expect(codes(verify(otherCandidate.genesis, FIXTURE_NOW.genesis))).toEqual(['identity']);
  // Pointer checks.
  expect(codes(verify(next, now))).toEqual(['previous-missing']);
  expect(codes(verify(next, now, { previousManifestBytes: next.manifestBytes }))).toEqual(['previous-hash']);
  expect(codes(verify(genesis, FIXTURE_NOW.genesis, prev))).toEqual(['previous']);
  const gap = reseal(next, m => { m.sequence = 3; });
  expect(codes(verify(gap, now, prev))).toEqual(['previous']);
  const raised = control(s => { if (s.header.sequence === 2) s.header.limits.maxDailyLossMicros = '150000000'; });
  expect(codes(verify(raised.next, now, { previousManifestBytes: raised.genesis.manifestBytes }))).toEqual(['limit-increase']);
  // A fixture genesis cannot anchor a candidate chain.
  const fixtureGenesis = syntheticReleaseChain().genesis;
  const mixed = assembleReleaseCandidate((() => { const s = fixtureReleaseSpecs().next(fixtureGenesis.manifestSha256); (s.header as any).purpose = 'candidate'; for (const e of s.entries) e.facts.synthetic = false; return s; })(), testEncoder);
  expect(codes(verify(mixed, now, { previousManifestBytes: fixtureGenesis.manifestBytes }))).toEqual(['previous']);
});

test('release fee facts are bound to the selected Standard regular IOC schedule', () => {
  const now = FIXTURE_NOW.genesis;
  const original = control().genesis;
  const review = verify(original, now);
  expect(review.facts?.costs).toMatchObject({ fee: {
    feeTier: 'standard', orderPath: 'regular-ioc', makerBps: 0, takerBps: 0, venueTakerDelayMs: 300,
  } });
  const changedTier = reseal(original, m => { m.costs.fee.feeTier = 'plus'; m.costs.fee.takerBps = 0.5; });
  expect(verify(changedTier, now).blocked.map(b => b.path)).toEqual(['manifest.costs.fee.feeTier', 'manifest.costs.fee.takerBps']);
  const changedProtocol = control(s => { entry(s, 'protocol').facts.feeScheduleVersion = 'lighter-public-fees-stale'; });
  expect(verify(changedProtocol.genesis, now).blocked).toContainEqual(expect.objectContaining({ code: 'costs', path: 'evidence:protocol.feeScheduleVersion' }));
});

test('verifier module stays pure and offline', () => {
  const source = readFileSync(new URL('../src/paper-release-manifest.ts', import.meta.url), 'utf8');
  expect([...source.matchAll(/^import .* from '([^']+)'/gm)].map(m => m[1])).toEqual(['node:crypto', './promotion', './btc-execution-evaluator', './operations', './lighter-fee-schedule']);
  for (const forbidden of ['fetch(', 'Date.now', 'new Date()', 'bun:sqlite', 'readFile', 'writeFile', 'process.', 'Math.random', 'crypto.randomUUID', 'sign(', 'privateKey']) expect(source).not.toContain(forbidden);
});

test('CLI: fixture and emitted fixture are blocked; control prequalifies with exit 3; usage is bounded', () => {
  expect(main(['fixture']).code).toBe(1);
  const text = main(['fixture', '--release', 'next', '--format', 'text']);
  expect(text.code).toBe(1); expect(text.stdout).toContain('fixture-never-eligible'); expect(text.stdout).toContain('releaseApproved=false');
  const dir = join(mkdtempSync(join(realpathSync(tmpdir()), 'algory-release-cli-')), 'out');
  try {
    expect(main(['emit-fixture', dir]).code).toBe(0);
    expect(main(['emit-fixture', dir]).code).toBe(64);
    const info = JSON.parse(readFileSync(join(dir, 'fixture.json'), 'utf8'));
    const g = main(['verify', '--manifest', join(dir, 'genesis.manifest.json'), '--sha256', info.genesisSha256, '--chain-head', 'none', '--evidence-dir', join(dir, 'evidence'), '--now', info.now.genesis]);
    expect(g.code).toBe(1); expect(JSON.parse(g.stdout).blocked.map((b: any) => b.code)).toContain('fixture-never-eligible');
    const n = main(['verify', '--manifest', join(dir, 'next.manifest.json'), '--sha256', info.nextSha256, '--chain-head', info.chainHead.next, '--evidence-dir', join(dir, 'evidence'), '--previous', join(dir, 'genesis.manifest.json'), '--now', info.now.next]);
    expect(n.code).toBe(1);
    const c = control().genesis, cdir = join(dir, 'control');
    mkdirSync(cdir); writeFileSync(join(cdir, 'm.json'), c.manifestBytes);
    for (const [f, b] of Object.entries(c.evidence)) writeFileSync(join(cdir, f), b);
    const ok = main(['verify', '--manifest', join(cdir, 'm.json'), '--sha256', c.manifestSha256, '--chain-head', 'none', '--evidence-dir', cdir, '--now', FIXTURE_NOW.genesis]);
    expect(ok.code).toBe(3); expect(JSON.parse(ok.stdout)).toMatchObject({ status: 'prequalified-pending-external-prerequisites', authority: AUTHORITY });
    // A digest mismatch never reads evidence: even a nonexistent evidence directory is not touched.
    const wrong = main(['verify', '--manifest', join(cdir, 'm.json'), '--sha256', '0'.repeat(64), '--chain-head', 'none', '--evidence-dir', join(cdir, 'nope'), '--now', FIXTURE_NOW.genesis]);
    expect(wrong.code).toBe(1); expect(JSON.parse(wrong.stdout).blocked.map((b: any) => b.code)).toEqual(['manifest-hash']);
    const tooLarge = reseal(c, m => { for (const evidence of m.evidence) evidence.bytes = RELEASE_POLICY.maxEvidenceBytes; });
    writeFileSync(join(cdir, 'oversized.json'), tooLarge.manifestBytes);
    const oversized = main(['verify', '--manifest', join(cdir, 'oversized.json'), '--sha256', tooLarge.manifestSha256, '--chain-head', 'none', '--evidence-dir', join(cdir, 'nope'), '--now', FIXTURE_NOW.genesis]);
    expect(oversized.code).toBe(1);
    expect(JSON.parse(oversized.stdout).blocked).toContainEqual(expect.objectContaining({ code: 'shape', path: 'manifest.evidence', detail: expect.stringContaining('total byte length') }));
    expect(main(['verify', '--manifest', join(cdir, 'm.json'), '--sha256', c.manifestSha256, '--evidence-dir', cdir]).code).toBe(64);
    for (const argv of [[], ['approve'], ['verify'], ['verify', '--manifest', 'x'], ['fixture', '--release', 'live'], ['fixture', '--activate', 'yes'], ['verify', '--manifest', join(cdir, 'missing.json'), '--sha256', '0'.repeat(64), '--evidence-dir', cdir]])
      expect(main(argv).code).toBe(64);
  } finally { rmSync(join(dir, '..'), { recursive: true, force: true }); }
});

test('review regressions: unpinned synthetic markers, duplicate keys, prototype names and hostile depth', () => {
  const now = FIXTURE_NOW.genesis;
  // Renamed fixture schema carrying synthetic=true in its bytes (reviewer exploit) is caught.
  const renamed: Encoder = e => ({ schema: 'algory.release-evidence.v2', document: { schema: 'algory.release-evidence.v2', synthetic: true, facts: e.facts },
    locators: Object.fromEntries(Object.keys(e.facts).map(k => [k, `/facts/${k}`])) });
  const r1 = verify(control(() => {}, renamed).genesis, now);
  expect(r1.status).toBe('blocked'); expect(codes(r1)).toEqual(['synthetic']); expect(r1.blocked[0].detail).toContain('/synthetic');
  for (const [name, encode] of [
    ['schema name', (e => ({ ...testEncoder(e), schema: 'acme.fixture.v2', document: { ...testEncoder(e).document, schema: 'acme.fixture.v2' } })) as Encoder],
    ['notice text', (e => ({ ...testEncoder(e), document: { ...testEncoder(e).document, notice: 'SYNTHETIC STRUCTURAL FIXTURE' } })) as Encoder],
    ['nested demo flag', (e => ({ ...testEncoder(e), document: { ...testEncoder(e).document, meta: { demo: true } } })) as Encoder],
  ] as const) expect({ name, codes: codes(verify(control(() => {}, encode).genesis, now)) }).toEqual({ name, codes: ['synthetic'] });
  // Duplicate keys inside evidence bytes are refused instead of last-key-wins.
  const g = control().genesis, file = 'parity.json', text = new TextDecoder().decode(g.evidence[file]);
  const shadow = new TextEncoder().encode(text.replace(/^\{/, '{"schema":"algory.release-fixture.evidence.v1",'));
  const dup = reseal({ ...g, evidence: { ...g.evidence, [file]: shadow } }, m => { const e = m.evidence.find((x: any) => x.file === file); e.sha256 = sha256Hex(shadow); e.bytes = shadow.byteLength; m.bindings.paritySha256 = e.sha256; });
  const d = verify(dup, now);
  expect(codes(d)).toEqual(['evidence-unreadable', 'review-scope']); expect(d.blocked.find(b => b.code === 'evidence-unreadable')!.detail).toContain('duplicate key');
  expect(() => strictJsonParse(new TextEncoder().encode('{"a":1,"a":2}'))).toThrow('duplicate key');
  expect(strictJsonParse(new TextEncoder().encode('{"a":[1,-2.5e3,"x\\"y",true,null,{}]}'))).toEqual({ a: [1, -2500, 'x"y', true, null, {}] });
  for (const bad of ['{"a":1,}', '[1 2]', '01', '{"a":1} x', '"\u0001"', 'NaN']) expect(() => strictJsonParse(new TextEncoder().encode(bad))).toThrow();
  // Prototype-named schemas cannot crash or match the pinned table.
  const proto = control(() => {}, e => e.kind === 'protocol' ? { ...testEncoder(e), schema: 'constructor', document: { ...testEncoder(e).document, schema: 'constructor' } } : testEncoder(e));
  expect(verify(proto.genesis, now).status).toBe('prequalified-pending-external-prerequisites');
  const proto2 = reseal(g, m => { m.evidence[0].schema = 'constructor'; });
  expect(codes(verify(proto2, now))).toEqual(['evidence-schema']);
  // Hostile nesting is a bounded parse error, not a stack overflow.
  const deep = new TextEncoder().encode('{"schema":"acme.research-evidence.v1","facts":' + '['.repeat(200000) + ']'.repeat(200000) + '}');
  const dd = reseal({ ...g, evidence: { ...g.evidence, [file]: deep } }, m => { const e = m.evidence.find((x: any) => x.file === file); e.sha256 = sha256Hex(deep); e.bytes = deep.byteLength; m.bindings.paritySha256 = e.sha256; });
  expect(codes(verify(dd, now))).toEqual(['evidence-unreadable', 'review-scope']);
  // Any internal failure is reported as blocked, never thrown.
  const hostile = new Proxy({}, { get() { throw new Error('boom'); }, has() { throw new Error('boom'); }, getOwnPropertyDescriptor() { throw new Error('boom'); } });
  const internal = verifyPaperReleaseManifest({ manifestBytes: g.manifestBytes, expectedManifestSha256: g.manifestSha256, evidence: hostile, now, expectedChainHead: null });
  expect(internal.status).toBe('blocked'); expect(codes(internal)).toEqual(['internal']); expect(internal.authority).toEqual(AUTHORITY);
});

test('review regressions: pinned chain head, daily-loss cap, simulator and config binding, review scope, freshness', () => {
  const chain = control(), { genesis, next } = chain;
  // Chain head comes from the caller, never from the manifest: re-genesis, fork and forged predecessors block.
  expect(codes(verify(genesis, FIXTURE_NOW.genesis, { expectedChainHead: next.manifestSha256 }))).toEqual(['chain-head']);
  expect(codes(verify(next, FIXTURE_NOW.next, { previousManifestBytes: genesis.manifestBytes, expectedChainHead: null }))).toEqual(['chain-head']);
  const forgedPrev = reseal(genesis, m => { m.limits.maxDailyLossMicros = '1000000000'; m.limits.maxGrossNotionalMicros = '3000000000'; });
  const raisedNext = assembleReleaseCandidate((() => { const s = fixtureReleaseSpecs().next(forgedPrev.manifestSha256); (s.header as any).purpose = 'candidate'; for (const e of s.entries) e.facts.synthetic = false; s.header.limits.maxDailyLossMicros = '900000000'; return s; })(), testEncoder);
  const forged = verify(raisedNext, FIXTURE_NOW.next, { previousManifestBytes: forgedPrev.manifestBytes, expectedChainHead: genesis.manifestSha256 });
  expect(codes(forged)).toEqual(['chain-head']);
  expect(codes(verify(next, FIXTURE_NOW.next, { previousManifestBytes: genesis.manifestBytes, expectedChainHead: 'Z' }))).toEqual(['input']);
  const cases: [string, (s: ReleaseSpec) => void, string[]][] = [
    ['daily loss above app default', s => { s.header.limits.maxDailyLossMicros = '3000000000'; }, ['limits']],
    ['forward simulator differs', s => { entry(s, 'forward').facts.simulatorVersion = 'replay-v3-old'; }, ['stale']],
    ['parity for other params', s => { entry(s, 'parity').facts.configId = 'breakout-v1:00000000'; }, ['identity']],
    ['review for other release', s => { entry(s, 'review').facts.releaseId = 'btc-paper-other'; }, ['review-scope']],
    ['review for other limits', s => { entry(s, 'review').facts.limitsSha256 = 'd'.repeat(64); }, ['review-scope']],
    ['stale market metadata', s => { entry(s, 'market-metadata').facts.producedAt = '2026-01-01T00:00:00.000Z'; }, ['stale']],
    ['funding claimed after issue', s => { s.header.costs.funding.coverageTo = '2026-02-17T00:00:00.000Z'; }, ['temporal']],
  ];
  for (const [name, adjust, expected] of cases) expect({ name, codes: codes(verify(control(adjust).genesis, FIXTURE_NOW.genesis)) }).toEqual({ name, codes: expected });
  // A sibling manifest with 30x limits cannot borrow the original review.
  const sibling = reseal(genesis, m => { m.releaseId = 'btc-paper-sibling'; m.limits.maxOrdersPerHour = 1; });
  expect(codes(verify(sibling, FIXTURE_NOW.genesis))).toEqual(['review-scope']);
  // Forward evidence also ages out at use time (defense in depth beside issue-time staleness and expiry).
  expect(codes(verify(genesis, '2026-02-28T12:00:00.000Z'))).toEqual([]);
  const late = control(s => { s.header.validity = { issuedAt: '2026-02-20T00:00:00.000Z', expiresAt: '2026-03-06T00:00:00.000Z' }; entry(s, 'market-metadata').facts.producedAt = '2026-02-19T00:00:00.000Z'; entry(s, 'review').facts.producedAt = '2026-02-19T00:00:00.000Z'; });
  expect(codes(verify(late.genesis, '2026-03-08T00:00:00.000Z'))).toEqual(['expired', 'stale']);
  // Overlapping forward windows across releases are reuse.
  const overlap = control(s => { if (s.header.sequence === 2) { entry(s, 'forward').facts.from = '2026-02-10T00:00:00.000Z'; s.header.measured.from = '2026-02-10T00:00:00.000Z'; } });
  expect(codes(verify(overlap.next, FIXTURE_NOW.next, { previousManifestBytes: overlap.genesis.manifestBytes }))).toEqual(['reuse']);
});
