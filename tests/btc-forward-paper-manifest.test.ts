import { expect, test } from 'bun:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { authenticateForwardFixtureIntent, checkForwardFixtureBindings, checkForwardFixtureFeed, checkForwardFixtureLimits, checkForwardFixtureSources } from '../src/btc-forward-paper-manifest';
import { canonicalBytes, sha256Hex } from '../src/paper-release-manifest';
import { ResearchTrials } from '../src/research-trials';

const limits = { maxOrderNotionalMicros: '1500000000', maxGrossNotionalMicros: '1500000000',
  maxDailyLossMicros: '100000000', maxLeverage: 1, maxOrdersPerHour: 2 };
const config = { capital: 10000, notionalPerOrderUsd: 1500, leverage: 1 };
const now = '2026-12-09T00:00:00.000Z';
function operatorFixture(at = now, bindings: Record<string, unknown> = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const keyDer = publicKey.export({ type: 'spki', format: 'der' });
  const offset = (ms: number) => new Date(Date.parse(at) + ms).toISOString();
  const identity = { operatorId: 'test-operator', publicKeySha256: sha256Hex(keyDer) };
  const roster = { schema: 'algory-btc-paper-operator-keys-v1', scope: 'lighter-btc-paper-candidate',
    issuedAt: offset(-86400000), expiresAt: offset(86400000), keys: [
      { ...identity, enrolledAt: offset(-86400000), expiresAt: offset(86400000), revokedAt: null },
    ] };
  // Only the signature/control is under test. No passed holdout receipt or strategy returns.
  const manifest = { schema: 'algory-btc-forward-paper-manifest-v1', intent: 'review-single-candidate-forward-paper-fixture',
    ...identity, issuedAt: offset(-60000), expiresAt: offset(60000), bindings, limits } as const;
  function proof(bytes = canonicalBytes(manifest), rosterBytes = canonicalBytes(roster)) {
    return { bytes, expectedSha256: sha256Hex(bytes), keyDer, signature: sign(null, bytes, privateKey),
      keys: { bytes: rosterBytes, expectedSha256: sha256Hex(rosterBytes) } };
  }
  return { manifest, roster, proof };
}

test('fixture signature binds exact canonical bytes, domain, key enrollment and current validity', () => {
  const f = operatorFixture(), p = f.proof();
  expect(authenticateForwardFixtureIntent(p, now)).toEqual(f.manifest);
  expect(() => authenticateForwardFixtureIntent(p, f.manifest.expiresAt)).toThrow('window');
  expect(() => authenticateForwardFixtureIntent(p, f.roster.issuedAt)).toThrow('window');
  expect(() => authenticateForwardFixtureIntent({ ...p, expectedSha256: 'f'.repeat(64) }, now)).toThrow('pin');
  expect(() => authenticateForwardFixtureIntent({ ...p, keys: { ...p.keys, expectedSha256: 'f'.repeat(64) } }, now)).toThrow('pin');
  const revoked = { ...f.roster, keys: [{ ...f.roster.keys[0], revokedAt: f.roster.issuedAt }] };
  expect(() => authenticateForwardFixtureIntent(f.proof(p.bytes, canonicalBytes(revoked)), now)).toThrow('revoked');
  const changed = f.proof(canonicalBytes({ ...f.manifest, limits: { ...limits, maxLeverage: 2 } }));
  expect(() => authenticateForwardFixtureIntent({ ...changed, signature: p.signature }, now)).toThrow('signature');
  for (const change of [{ intent: 'approve-paper-candidate-version' }, { ordersAuthorized: true }]) {
    expect(() => authenticateForwardFixtureIntent(f.proof(canonicalBytes({ ...f.manifest, ...change })), now)).toThrow('fixture intent');
  }
  expect(() => authenticateForwardFixtureIntent(f.proof(Buffer.from(JSON.stringify(f.manifest))), now)).toThrow('canonical');
  expect(() => authenticateForwardFixtureIntent(f.proof(Buffer.from('{"limits":1,"limits":2}')), now)).toThrow('duplicate');
});

test('risk bounds are exact positive quote micros, capped at both frozen and Paper ceilings', () => {
  expect(() => checkForwardFixtureLimits(limits, config, 2)).not.toThrow();
  for (const change of [{ maxLeverage: 2 }, { maxOrdersPerHour: 0 }, { maxOrdersPerHour: 3 },
    { maxDailyLossMicros: '1000000001' }, { maxOrderNotionalMicros: '1500000001' }, { maxGrossNotionalMicros: '10000000001' },
    { maxOrderNotionalMicros: 20 }, { maxGrossNotionalMicros: '0' }, { maxDailyLossMicros: '0001' },
    { maxGrossNotionalMicros: '1499999999' }, { maxOrderNotionalMicros: '1', maxGrossNotionalMicros: '500' }, { orderOverride: true }]) {
    expect(() => checkForwardFixtureLimits({ ...limits, ...change } as typeof limits, config, 2)).toThrow();
  }
  expect(() => checkForwardFixtureLimits(limits, { ...config, leverage: 2 }, 2)).toThrow();
});

test('signed evidence fields cannot add another candidate, switch feeds or replace Standard settings', () => {
  const expected = { candidate: { strategyId: 'fixture', params: {}, artifactHash: 'a'.repeat(64) },
    feedAcceptance: { ref: 'fixture-only', sha256: 'b'.repeat(64) }, policy: { feeBps: 0, latencyMs: 300 } };
  expect(() => checkForwardFixtureBindings(structuredClone(expected), expected)).not.toThrow();
  for (const changed of [{ ...expected, candidates: [] }, { ...expected, candidate: [expected.candidate] },
    { ...expected, candidate: { ...expected.candidate, params: { period: 2 } } }, { ...expected, feedAcceptance: null },
    { ...expected, policy: { ...expected.policy, latencyMs: 299 } }]) {
    expect(() => checkForwardFixtureBindings(changed, expected)).toThrow();
  }
});

const market = { sizeDecimals: 5, priceDecimals: 1, minBaseAmount: '0.001', minQuoteAmount: '10' };
const metadataBytes = canonicalBytes({ code: 200, order_book_details: [{ symbol: 'BTC', market_id: 1, status: 'active', market_type: 'perp',
  size_decimals: 5, supported_size_decimals: 5, price_decimals: 1, supported_price_decimals: 1, supported_quote_decimals: 6,
  min_base_amount: '0.001', min_quote_amount: '10' }] });

test('acceptance report binds its own raw market bytes and agrees with the holdout market', async () => {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-forward-feed-'));
  try {
    const id = crypto.randomUUID(), dir = join(root, 'data/acceptance', id);
    mkdirSync(dir, { recursive: true });
    const metadataSha256 = sha256Hex(metadataBytes);
    const report = canonicalBytes({ artifacts: [{ file: 'metadata.json', sha256: metadataSha256, bytes: metadataBytes.length }] });
    writeFileSync(join(dir, 'report.json'), report);
    writeFileSync(join(dir, 'metadata.json'), metadataBytes);
    const feed = { ref: 'acceptance:' + id, sha256: sha256Hex(report) };
    expect(await checkForwardFixtureFeed(root, feed, market)).toEqual({ ...feed, metadataSha256 });
    await expect(checkForwardFixtureFeed(root, { ...feed, sha256: metadataSha256 }, market)).rejects.toThrow('report');
    await expect(checkForwardFixtureFeed(root, feed, { ...market, priceDecimals: 2 })).rejects.toThrow('market');
    writeFileSync(join(dir, 'metadata.json'), Buffer.concat([metadataBytes, Buffer.from(' ')]));
    await expect(checkForwardFixtureFeed(root, feed, market)).rejects.toThrow('metadata');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('retained snapshot and lineage bind the binding bytes and exact raw market response', () => {
  const registrationId = crypto.randomUUID(), protocolSha256 = 'a'.repeat(64);
  const bindingBytes = canonicalBytes({ market });
  const marketMetadata = { ...market, sha256: sha256Hex(metadataBytes), quoteDecimals: 6 };
  const snapshotBytes = canonicalBytes({ schema: 'algory-btc-input-snapshot-v1', registrationId, protocolSha256,
    inputs: [{ role: 'binding', bytes: bindingBytes.length, sha256: sha256Hex(bindingBytes) }] });
  const snapshotSha256 = sha256Hex(snapshotBytes);
  const lineageBytes = canonicalBytes({ schema: 'algory-btc-input-lineage-v1', registrationId, snapshotSha256, marketMetadata });
  const pins = { registrationId, protocolSha256, market, lineageSha256: sha256Hex(lineageBytes), snapshotSha256 };
  const input = { snapshotBytes, lineageBytes, bindingBytes, metadataBytes };
  expect(checkForwardFixtureSources(input, pins)).toMatchObject({ bindingSha256: sha256Hex(bindingBytes), marketMetadata });
  for (const field of Object.keys(input) as (keyof typeof input)[]) {
    expect(() => checkForwardFixtureSources({ ...input, [field]: Buffer.concat([input[field], Buffer.from('\n')]) }, pins)).toThrow();
  }
  expect(() => checkForwardFixtureSources(input, { ...pins, registrationId: crypto.randomUUID() })).toThrow('registration');
  expect(() => checkForwardFixtureSources(input, { ...pins, market: { ...market, minQuoteAmount: '1' } })).toThrow('market');
});

test('offline CLI requires a registered holdout even with a valid fixture signature; registry is unchanged', () => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-forward-fixture-'));
  try {
    const registry = join(dir, 'registry.sqlite');
    new ResearchTrials(registry).close();
    const before = sha256Hex(readFileSync(registry));
    const registrationId = crypto.randomUUID(), protocolSha256 = '1'.repeat(64), resultSha256 = '2'.repeat(64);
    const p = operatorFixture(new Date().toISOString(), { registrationId, protocolSha256, resultSha256 }).proof();
    const files = { 'forward-manifest.json': p.bytes, 'operator-key.der': p.keyDer, 'forward-manifest.sig': p.signature,
      'operator-keys.json': p.keys.bytes, 'binding.json': '{}', 'snapshot.json': '{}', 'lineage.json': '{}', 'market.json': '{}' };
    for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
    const run = (resultPin: string) => Bun.spawnSync([process.execPath, resolve('scripts/btc-forward-paper-manifest.ts'), registry, dir, registrationId,
      protocolSha256, resultPin, dir, p.expectedSha256, p.keys.expectedSha256], { cwd: dir });
    const other = run('3'.repeat(64));
    expect(other.exitCode).toBe(2);
    expect(other.stderr.toString()).toContain('Forward intent differs from the requested');
    const result = run(resultSha256);
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain('Unknown holdout registration');
    expect(result.stdout.length).toBe(0);
    expect(sha256Hex(readFileSync(registry))).toBe(before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
