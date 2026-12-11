/** Exact-byte recording and replay for validated synthetic Workbench role responses. */
import { closeSync, existsSync, fstatSync, linkSync, lstatSync, openSync, readSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { writeFlushedFile } from '../../../src/backup-verification';
import { assertSafePath } from '../../../src/path-safety';
import { HEX64, canonicalHash, canonicalJson, sha256 } from './ids';
import { FIXTURE_ROLE_RESPONSE_SCHEMA, type FixtureRoleProvider, type rehearseFixtureRole } from './role-rehearsal';

const schema = 'algory-workbench-fixture-role-transcript-v1';
const maxBytes = 32 * 1024;
type Validated = Extract<ReturnType<typeof rehearseFixtureRole>, { status: 'validated-fixture' }>;

export function writeFixtureRoleTranscript(path: string, result: Validated) {
  const file = assertSafePath(resolve(path));
  const response = { schema: FIXTURE_ROLE_RESPONSE_SCHEMA, role: result.packet.role, claims: result.claims };
  const bytes = `${canonicalJson({ schema, packetSha256: result.packetSha256, responseSha256: result.responseSha256, response })}\n`;
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFlushedFile(temp, bytes);
    linkSync(temp, file);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
  return { sha256: sha256(bytes), bytes: Buffer.byteLength(bytes) };
}

export function readFixtureRoleTranscript(path: string, expectedSha256: string): FixtureRoleProvider {
  if (!HEX64.test(expectedSha256)) throw new Error('Transcript requires a pinned SHA-256');
  const file = assertSafePath(resolve(path));
  if (!lstatSync(file).isFile()) throw new Error('Transcript must be a bounded regular file');
  const descriptor = openSync(file, 'r');
  let bytes: Buffer;
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.size > maxBytes) throw new Error('Transcript must be a bounded regular file');
    const buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const consumed = readSync(descriptor, buffer, length, buffer.length - length, null);
      if (!consumed) break;
      length += consumed;
    }
    if (length !== stat.size) throw new Error('Transcript changed while reading');
    bytes = buffer.subarray(0, length);
  } finally { closeSync(descriptor); }
  if (sha256(bytes) !== expectedSha256) throw new Error('Transcript bytes do not match the pinned digest');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const record = JSON.parse(text);
  if (!record || typeof record !== 'object' || Object.keys(record).length !== 4 || record.schema !== schema ||
      typeof record.packetSha256 !== 'string' || !HEX64.test(record.packetSha256) ||
      typeof record.responseSha256 !== 'string' || !HEX64.test(record.responseSha256) ||
      !record.response || canonicalHash(record.response) !== record.responseSha256 || `${canonicalJson(record)}\n` !== text) {
    throw new Error('Invalid canonical fixture transcript');
  }
  return packet => {
    if (canonicalHash(packet) !== record.packetSha256) throw new Error('Transcript belongs to a different role packet');
    return structuredClone(record.response);
  };
}
