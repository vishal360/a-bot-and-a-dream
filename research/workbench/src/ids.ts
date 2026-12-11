/** Canonical hashing and deterministic identifiers for the Agent Workbench. */
import { researchHash, researchJson } from '../../../src/research-lab';

export const sha256 = (data: string | Uint8Array) => new Bun.CryptoHasher('sha256').update(data).digest('hex');
/** Key-sorted JSON, the same canonical form the research trials registry hashes. */
export const canonicalJson = researchJson;
export const canonicalHash = researchHash;
export const NAME = /^[a-z0-9][a-z0-9-]{0,47}$/;
export const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const HEX64 = /^[a-f0-9]{64}$/;

/** RFC 4122-shaped (version 5 nibble, variant 10) UUID derived from SHA-256 of a namespace label
 *  and canonical parts. The same label and parts always give the same ID on every platform. */
export function deterministicUuid(label: string, parts: unknown): string {
  const hex = sha256(`${label}\n${canonicalJson(parts)}`).slice(0, 32).split('');
  hex[12] = '5';
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const s = hex.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
}
