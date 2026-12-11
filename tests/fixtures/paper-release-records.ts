/** Signed synthetic record inputs for isolated cross-process and cross-platform drills. */
import { generateKeyPairSync, sign } from 'node:crypto';
import { paperApprovalPayload } from '../../src/paper-release-approval';
import { canonicalBytes, sha256Hex } from '../../src/paper-release-manifest';
import { syntheticReleaseChain, type AssembledRelease, type Encoder } from '../../src/paper-release-manifest-fixture';

const HOUR = 3600_000;
export const offsetTime = (time: string, delta: number) => new Date(Date.parse(time) + delta).toISOString();

export function makePaperReleaseRecordFixture() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyDer = publicKey.export({ type: 'spki', format: 'der' });
  const identity = { operatorId: 'release-operator', publicKeySha256: sha256Hex(publicKeyDer) };
  const encode: Encoder = e => ({ schema: 'acme.release.evidence.v1', document: { schema: 'acme.release.evidence.v1', facts: e.facts },
    locators: Object.fromEntries(Object.keys(e.facts).map(name => [name, `/facts/${name}`])) });
  const chain = syntheticReleaseChain(encode, spec => {
    spec.header.purpose = 'candidate';
    for (const row of spec.entries) row.facts.synthetic = false;
  });
  function buildKeys(now: string, revokedAt: string | null = null) {
    const bytes = canonicalBytes({ schema: 'algory-btc-paper-operator-keys-v1', scope: 'lighter-btc-paper-candidate', issuedAt: now,
      expiresAt: offsetTime(now, 24 * HOUR), keys: [{ ...identity, enrolledAt: '2025-12-01T00:00:00.000Z',
        expiresAt: '2027-01-01T00:00:00.000Z', revokedAt }] });
    return { bytes, expectedSha256: sha256Hex(bytes) };
  }
  function stage(release: AssembledRelease, now: string, actionId: string, expectedReceiptSha256: string | null, previous?: AssembledRelease) {
    const keys = buildKeys(now);
    const payload = paperApprovalPayload({ manifestBytes: release.manifestBytes, expectedManifestSha256: release.manifestSha256,
      evidence: release.evidence, expectedChainHead: previous?.manifestSha256 ?? null, previousManifestBytes: previous?.manifestBytes, now },
    identity, offsetTime(now, 6 * HOUR), keys);
    return { actionId, expectedReceiptSha256, ...identity, keys, publicKeyDer, approvalBytes: payload.bytes, signature: sign(null, payload.bytes, privateKey),
      manifestBytes: release.manifestBytes, manifestSha256: release.manifestSha256, evidence: release.evidence };
  }
  return { chain, buildKeys, stage };
}
