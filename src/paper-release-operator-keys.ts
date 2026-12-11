/** Resolve a paper operator against the current, independently pinned enrollment record. */
import { canonicalBytes, isIso, sha256Hex, strictJsonParse } from './paper-release-manifest';

const KEY_SCHEMA = 'algory-btc-paper-operator-keys-v1';
const MAX_POLICY_AGE_MS = 7 * 86_400_000;
const sha = /^[a-f0-9]{64}$/;
export const paperOperatorIdPattern = /^[a-z0-9][a-z0-9-]{1,63}$/;
export const MAX_OPERATOR_KEYS_BYTES = 24 * 1024;
export type PaperOperatorIdentity = { operatorId: string; publicKeySha256: string };
export type PaperOperatorKeys = { bytes: Uint8Array; expectedSha256: string };
type Key = PaperOperatorIdentity & { enrolledAt: string; expiresAt: string; revokedAt: string | null };

const exact = (raw: unknown, keys: string[]): raw is Record<string, unknown> =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length === keys.length && keys.every(key => Object.hasOwn(raw, key));

export function inspectPaperOperatorKey(input: PaperOperatorKeys, identity: PaperOperatorIdentity, at: {
  checkAt: string; approvedAt: string; approvalExpiresAt: string;
}) {
  const { bytes, expectedSha256 } = input;
  if (!bytes.byteLength || bytes.byteLength > MAX_OPERATOR_KEYS_BYTES || !sha.test(expectedSha256) || sha256Hex(bytes) !== expectedSha256) {
    throw new Error('Operator key enrollment bytes differ from their trusted pin');
  }
  const roster = strictJsonParse(bytes);
  if (!exact(roster, ['schema', 'scope', 'issuedAt', 'expiresAt', 'keys']) || roster.schema !== KEY_SCHEMA ||
      roster.scope !== 'lighter-btc-paper-candidate' || !isIso(roster.issuedAt) || !isIso(roster.expiresAt) || roster.issuedAt >= roster.expiresAt ||
      Date.parse(roster.expiresAt) - Date.parse(roster.issuedAt) > MAX_POLICY_AGE_MS || !Array.isArray(roster.keys) || roster.keys.length > 32 ||
      !Buffer.from(bytes).equals(Buffer.from(canonicalBytes(roster)))) throw new Error('Invalid or noncanonical operator key enrollment record');
  if (!isIso(at.checkAt) || !isIso(at.approvedAt) || !isIso(at.approvalExpiresAt) || at.approvedAt > at.checkAt || at.checkAt >= at.approvalExpiresAt ||
      at.checkAt < roster.issuedAt || at.checkAt >= roster.expiresAt) throw new Error('Operator key enrollment record or approval is outside its valid window');
  const seen = new Set<string>();
  let match: Key | undefined;
  for (const row of roster.keys as unknown[]) {
    if (!exact(row, ['operatorId', 'publicKeySha256', 'enrolledAt', 'expiresAt', 'revokedAt']) || typeof row.operatorId !== 'string' ||
        !paperOperatorIdPattern.test(row.operatorId) || typeof row.publicKeySha256 !== 'string' || !sha.test(row.publicKeySha256) ||
        seen.has(row.publicKeySha256) || !isIso(row.enrolledAt) || !isIso(row.expiresAt) || row.enrolledAt >= row.expiresAt ||
        row.enrolledAt > roster.issuedAt || !(row.revokedAt === null || (isIso(row.revokedAt) &&
          row.revokedAt >= row.enrolledAt && row.revokedAt <= roster.issuedAt))) throw new Error('Invalid or duplicate operator key entry');
    seen.add(row.publicKeySha256);
    if (row.operatorId === identity.operatorId && row.publicKeySha256 === identity.publicKeySha256) match = row as Key;
  }
  if (!match || match.enrolledAt > at.approvedAt || at.approvalExpiresAt > match.expiresAt) throw new Error('Operator key was not enrolled for the complete approval window');
  if (match.revokedAt !== null) throw new Error('Operator key is revoked');
  return { status: 'enrolled-key-verified', enrollmentSha256: expectedSha256, enrollmentIssuedAt: roster.issuedAt,
    enrollmentExpiresAt: roster.expiresAt, enrolledAt: match.enrolledAt, keyExpiresAt: match.expiresAt } as const;
}
