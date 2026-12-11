import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { FUNDING_RESPONSE_MAX_BYTES, verifyPublicFundingBundle } from '../src/lighter-funding-bundle';
import { assertSafePath } from '../src/path-safety';

export function readFundingArtifact(root: string, name: string, limit: number) {
  const path = assertSafePath(join(root, name), root);
  const before = lstatSync(path);
  if (!before.isFile() || before.nlink !== 1 || before.size < 1 || before.size > limit) throw new Error(`Invalid or oversized ${name}`);
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== before.size || stat.ino !== before.ino || stat.dev !== before.dev) {
      throw new Error(`Funding bundle changed during open: ${name}`);
    }
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== stat.size) throw new Error(`Funding bundle changed during read: ${name}`);
    return bytes.subarray(0, length);
  } finally { closeSync(fd); }
}

export function readPublicFundingBundle(directory: string, manifestSha256: string) {
  if (!/^[a-f0-9]{64}$/.test(manifestSha256)) throw new Error('A pinned funding manifest SHA-256 is required');
  const root = assertSafePath(directory);
  const responseBytes = readFundingArtifact(root, 'response.json', FUNDING_RESPONSE_MAX_BYTES);
  return {
    ...verifyPublicFundingBundle(readFundingArtifact(root, 'manifest.json', 8192), manifestSha256,
      responseBytes, readFundingArtifact(root, 'history.json', 256 * 1024)),
    responseBytes,
  };
}
