import { expect, test } from 'bun:test';
import { canonicalBytes, sha256Hex } from '../src/paper-release-manifest';
import { inspectPaperOperatorKey } from '../src/paper-release-operator-keys';

const identity = { operatorId: 'paper-operator', publicKeySha256: 'a'.repeat(64) };
const key = { ...identity, enrolledAt: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-14T00:00:00.000Z', revokedAt: null };
const roster = { schema: 'algory-btc-paper-operator-keys-v1', scope: 'lighter-btc-paper-candidate',
  issuedAt: '2026-12-05T00:00:00.000Z', expiresAt: '2026-12-12T00:00:00.000Z', keys: [key] };
const at = { approvedAt: '2026-12-04T00:00:00.000Z', checkAt: '2026-12-05T00:00:00.000Z', approvalExpiresAt: key.expiresAt };
const pin = (value: unknown) => {
  const bytes = canonicalBytes(value);
  return { bytes, expectedSha256: sha256Hex(bytes) };
};

test('a fresh enrollment snapshot can authenticate a prior signature through the exact key expiry', () => {
  const selected = pin(roster);
  expect(inspectPaperOperatorKey(selected, identity, at)).toMatchObject({ status: 'enrolled-key-verified', enrollmentSha256: selected.expectedSha256 });
  expect(() => inspectPaperOperatorKey(selected, identity, { ...at, checkAt: roster.expiresAt })).toThrow('valid window');
  expect(() => inspectPaperOperatorKey(selected, identity, { ...at, checkAt: '2026-12-04T23:59:59.999Z' })).toThrow('valid window');
  expect(() => inspectPaperOperatorKey(selected, identity, { ...at, approvalExpiresAt: '2026-12-14T00:00:00.001Z' })).toThrow('not enrolled');
  expect(() => inspectPaperOperatorKey(selected, identity, { ...at, approvedAt: '2026-11-30T23:59:59.999Z' })).toThrow('not enrolled');
  expect(() => inspectPaperOperatorKey(selected, { ...identity, operatorId: 'other-operator' }, at)).toThrow('not enrolled');
});

test('revocation blocks old approvals and a distinct enrolled rotation key remains usable', () => {
  const replacement = { ...key, publicKeySha256: 'b'.repeat(64), enrolledAt: roster.issuedAt };
  const selected = pin({ ...roster, keys: [{ ...key, revokedAt: roster.issuedAt }, replacement] });
  expect(() => inspectPaperOperatorKey(selected, identity, at)).toThrow('revoked');
  expect(inspectPaperOperatorKey(selected, replacement, { ...at, approvedAt: roster.issuedAt }).status).toBe('enrolled-key-verified');
  expect(() => inspectPaperOperatorKey(pin({ ...roster, keys: [key, { ...key, operatorId: 'other-operator' }] }), identity, at)).toThrow('duplicate');
  expect(() => inspectPaperOperatorKey(pin({ ...roster, keys: [] }), identity, at)).toThrow('not enrolled');
});

test('incorrect pins, extra authority, future-dated revocation and noncanonical bytes fail closed', () => {
  const selected = pin(roster);
  const pretty = Buffer.from(JSON.stringify(roster, null, 2));
  expect(() => inspectPaperOperatorKey({ ...selected, expectedSha256: 'b'.repeat(64) }, identity, at)).toThrow('trusted pin');
  expect(() => inspectPaperOperatorKey({ bytes: pretty, expectedSha256: sha256Hex(pretty) }, identity, at)).toThrow('noncanonical');
  expect(() => inspectPaperOperatorKey(pin({ ...roster, orderControl: true }), identity, at)).toThrow('enrollment record');
  expect(() => inspectPaperOperatorKey(pin({ ...roster, expiresAt: '2026-12-12T00:00:00.001Z' }), identity, at)).toThrow('enrollment record');
  expect(() => inspectPaperOperatorKey(pin({ ...roster, keys: [{ ...key, revokedAt: '2026-12-05T00:00:00.001Z' }] }), identity, at)).toThrow('operator key entry');
});
