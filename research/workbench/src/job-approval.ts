import { createPublicKey, verify } from 'node:crypto';
import { validateHypothesis, type SyntheticHypothesis, type SyntheticReference } from './hypothesis';
import { HEX64, NAME, UUID, canonicalHash, canonicalJson } from './ids';

function approvalPublicKey(key: unknown) {
  if (typeof key !== 'string' || !/^[a-f0-9]{88}$/.test(key))
    throw new Error('Approval key must be a lowercase Ed25519 SPKI DER hex string');
  const der = Buffer.from(key, 'hex');
  const publicKey = createPublicKey({ key: der, type: 'spki', format: 'der' });
  if (publicKey.asymmetricKeyType !== 'ed25519' || !publicKey.export({ type: 'spki', format: 'der' }).equals(der))
    throw new Error('Approval key must be canonical Ed25519 SPKI DER');
  return publicKey;
}

export function validateApprovalKey(key: unknown): string {
  return approvalPublicKey(key).export({ type: 'spki', format: 'der' }).toString('hex');
}

const envelopeFields = ['hypothesisSha256', 'planSha256', 'cutoff', 'signature'] as const;

export function approvalReferences(key: string, workspaceId: string, run: string, h: SyntheticHypothesis,
  maxAttempts: number, approval: unknown, submittedAt?: string): SyntheticReference[] {
  if (typeof workspaceId !== 'string' || !UUID.test(workspaceId) || typeof run !== 'string' || !NAME.test(run))
    throw new Error('Approval requires a valid workspace UUID and run name');
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1)
    throw new Error('Approval requires a positive integer maxAttempts');
  if (!approval || typeof approval !== 'object' || Array.isArray(approval) ||
      Reflect.ownKeys(approval).length !== envelopeFields.length || !envelopeFields.every(field => Object.hasOwn(approval, field)))
    throw new Error('Approval must contain exactly hypothesisSha256, planSha256, cutoff and signature');
  const { hypothesisSha256, planSha256, cutoff, signature } = approval as Record<typeof envelopeFields[number], unknown>;
  if (typeof hypothesisSha256 !== 'string' || !HEX64.test(hypothesisSha256) ||
      typeof planSha256 !== 'string' || !HEX64.test(planSha256))
    throw new Error('Approval requires lowercase SHA-256 hypothesis and plan digests');
  if (typeof signature !== 'string' || !/^[a-f0-9]{128}$/.test(signature))
    throw new Error('Approval requires a 64-byte lowercase hex signature');
  const expiresAt = typeof cutoff === 'string' ? Date.parse(cutoff) : NaN;
  if (!Number.isFinite(expiresAt) || new Date(expiresAt).toISOString() !== cutoff)
    throw new Error('Approval cutoff must be a canonical ISO timestamp');

  const hypothesis = validateHypothesis(h);
  if (canonicalHash({ ...hypothesis, references: [] }) !== hypothesisSha256)
    throw new Error('Approval hypothesis digest mismatch');
  const { seed, bars, references } = hypothesis;
  if (canonicalHash({ schema: 'synthetic-job-plan-v1', run, hypothesisSha256, seed, bars, maxAttempts, references }) !== planSha256)
    throw new Error('Approval plan digest mismatch');

  const body = { schema: 'synthetic-job-approval-v1', workspaceId, run, hypothesisSha256, planSha256, cutoff };
  if (!verify(null, Buffer.from(canonicalJson(body)), approvalPublicKey(key), Buffer.from(signature, 'hex')))
    throw new Error('Invalid job approval signature');
  const approved = validateHypothesis({ ...hypothesis, references: [
    ...references,
    { id: 'fixture:approved-hypothesis', sha256: hypothesisSha256 },
    { id: 'fixture:approved-plan', sha256: planSha256 },
    { id: 'fixture:approval-decision', sha256: canonicalHash({ ...body, signature }) },
  ] });
  // Only the append-only job store supplies submittedAt, never the CLI caller.
  const observed = submittedAt === undefined ? Date.now() : Date.parse(submittedAt);
  if (!Number.isFinite(observed) || (submittedAt !== undefined && new Date(observed).toISOString() !== submittedAt))
    throw new Error('Invalid stored submission time');
  if (observed >= expiresAt) throw new Error('Job approval cutoff has passed');
  return approved.references;
}
