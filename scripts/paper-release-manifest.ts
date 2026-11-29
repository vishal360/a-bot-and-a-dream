// Offline BTC paper release qualification manifest verifier. No network, secrets, database,
// order control or activation. A result is review facts or blocked reasons, never an approval.
//
//   bun run scripts/paper-release-manifest.ts verify --manifest <file> --sha256 <hex> --chain-head <hex|none> --evidence-dir <dir> [--previous <file>] [--now <iso>] [--format json|text]
//   bun run scripts/paper-release-manifest.ts fixture [--release genesis|next] [--now <iso>] [--format json|text]
//   bun run scripts/paper-release-manifest.ts emit-fixture <new-directory>
//
// Exit codes: 1 blocked, 3 prequalified pending external prerequisites (NOT approval),
// 0 only for a successful emit-fixture, 64 usage or unreadable input. No exit code means approval.
import { lstatSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { assertSafePath } from '../src/path-safety';
import { parseManifestBytes, verifyPaperReleaseManifest, RELEASE_POLICY, type ReleaseReview } from '../src/paper-release-manifest';
import { syntheticReleaseChain } from '../src/paper-release-manifest-fixture';

const USAGE = 'Usage: bun run scripts/paper-release-manifest.ts verify --manifest <file> --sha256 <hex> --chain-head <hex|none> --evidence-dir <dir> [--previous <file>] [--now <iso>] [--format json|text]\n'
  + '       bun run scripts/paper-release-manifest.ts fixture [--release genesis|next] [--now <iso>] [--format json|text]\n'
  + '       bun run scripts/paper-release-manifest.ts emit-fixture <new-directory>';
export const exitCode = (review: ReleaseReview) => review.status === 'blocked' ? 1 : 3;

function readBounded(path: string, limit: number) {
  const full = assertSafePath(resolve(path)), stat = lstatSync(full);
  if (!stat.isFile() || stat.size > limit) throw new Error(`${path}: bounded regular file required`);
  return new Uint8Array(readFileSync(full));
}
export function summarize(r: ReleaseReview) {
  const lines = [`status: ${r.status} (structurallyQualified=${r.structurallyQualified}; releaseApproved=false; paperActivation=false; liveExecution=false)`,
    `manifest sha256: ${r.manifestSha256 ?? 'unreadable'}`];
  for (const b of r.blocked) lines.push(`  blocked [${b.code}] ${b.path}: ${b.detail}`);
  lines.push('external prerequisites (not verifiable offline, never satisfied by this tool):', ...r.externalPrerequisites.map(p => `  - ${p}`), r.scope);
  return lines.join('\n');
}

export function main(argv: string[]): { code: number; stdout: string; stderr: string } {
  const [command, ...rest] = argv, flags = new Map<string, string>(), positional: string[] = [];
  const allowed: Record<string, string[]> = { verify: ['--manifest', '--sha256', '--chain-head', '--evidence-dir', '--previous', '--now', '--format'], fixture: ['--release', '--now', '--format'], 'emit-fixture': [] };
  if (!command || !Object.hasOwn(allowed, command)) return { code: 64, stdout: '', stderr: USAGE };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i].startsWith('--')) {
      if (!allowed[command].includes(rest[i]) || rest[i + 1] === undefined || flags.has(rest[i])) return { code: 64, stdout: '', stderr: USAGE };
      flags.set(rest[i], rest[++i]);
    } else positional.push(rest[i]);
  }
  const format = flags.get('--format') ?? 'json';
  if (!['json', 'text'].includes(format)) return { code: 64, stdout: '', stderr: USAGE };
  const print = (review: ReleaseReview) => ({ code: exitCode(review), stdout: format === 'json' ? JSON.stringify(review, null, 2) : summarize(review), stderr: '' });
  try {
    if (command === 'fixture') {
      const release = flags.get('--release') ?? 'genesis';
      if (positional.length || !['genesis', 'next'].includes(release)) return { code: 64, stdout: '', stderr: USAGE };
      const chain = syntheticReleaseChain(), r = release === 'genesis' ? chain.genesis : chain.next;
      return print(verifyPaperReleaseManifest({ manifestBytes: r.manifestBytes, expectedManifestSha256: r.manifestSha256, evidence: r.evidence,
        previousManifestBytes: release === 'next' ? chain.genesis.manifestBytes : null, expectedChainHead: release === 'next' ? chain.genesis.manifestSha256 : null,
        now: flags.get('--now') ?? chain.now[release as 'genesis' | 'next'] }));
    }
    if (command === 'emit-fixture') {
      if (positional.length !== 1) return { code: 64, stdout: '', stderr: USAGE };
      const dir = assertSafePath(resolve(positional[0]));
      if (existsSync(dir) || !existsSync(dirname(dir))) return { code: 64, stdout: '', stderr: 'emit-fixture requires a new directory inside an existing parent' };
      mkdirSync(dir);
      const chain = syntheticReleaseChain();
      const write = (name: string, bytes: Uint8Array | string) => writeFileSync(join(dir, name), bytes, { flag: 'wx' });
      write('genesis.manifest.json', chain.genesis.manifestBytes); write('next.manifest.json', chain.next.manifestBytes);
      mkdirSync(join(dir, 'evidence'));
      for (const [file, bytes] of Object.entries({ ...chain.genesis.evidence, ...chain.next.evidence })) writeFileSync(join(dir, 'evidence', file), bytes, { flag: 'wx' });
      write('fixture.json', JSON.stringify({ notice: 'SYNTHETIC STRUCTURAL FIXTURE - never release-eligible', genesisSha256: chain.genesis.manifestSha256, nextSha256: chain.next.manifestSha256, chainHead: { genesis: 'none', next: chain.genesis.manifestSha256 }, now: chain.now }, null, 2) + '\n');
      return { code: 0, stdout: `wrote synthetic fixture to ${dir}\ngenesis sha256 ${chain.genesis.manifestSha256}\nnext sha256 ${chain.next.manifestSha256}`, stderr: '' };
    }
    const manifestPath = flags.get('--manifest'), sha = flags.get('--sha256'), evidenceDir = flags.get('--evidence-dir'), head = flags.get('--chain-head');
    if (positional.length || !manifestPath || !sha || !evidenceDir || !head || !(head === 'none' || /^[a-f0-9]{64}$/.test(head))) return { code: 64, stdout: '', stderr: USAGE };
    const manifestBytes = readBounded(manifestPath, RELEASE_POLICY.maxManifestBytes + 1);
    const now = flags.get('--now') ?? new Date().toISOString(), expectedChainHead = head === 'none' ? null : head;
    // Only a pinned, strictly validated manifest may select files and allocate evidence buffers.
    const { manifest, sha256 } = parseManifestBytes(manifestBytes);
    if (sha256 !== sha || !manifest) {
      return print(verifyPaperReleaseManifest({ manifestBytes, expectedManifestSha256: sha, evidence: {}, expectedChainHead, now }));
    }
    const root = assertSafePath(resolve(evidenceDir)), evidence: Record<string, Uint8Array> = {};
    if (!lstatSync(root).isDirectory()) return { code: 64, stdout: '', stderr: `${evidenceDir}: directory required` };
    for (const { file, bytes } of manifest.evidence) {
      if (Object.hasOwn(evidence, file)) continue;
      const path = assertSafePath(join(root, file), root);
      if (existsSync(path)) evidence[file] = readBounded(path, bytes + 1);
    }
    const previous = flags.get('--previous');
    return print(verifyPaperReleaseManifest({ manifestBytes, expectedManifestSha256: sha, evidence,
      previousManifestBytes: previous ? readBounded(previous, RELEASE_POLICY.maxManifestBytes + 1) : null, expectedChainHead, now }));
  } catch (error) {
    return { code: 64, stdout: '', stderr: `Error: ${(error as Error).message}` };
  }
}

if (import.meta.main) {
  const r = main(process.argv.slice(2));
  if (r.stdout) console.log(r.stdout);
  if (r.stderr) console.error(r.stderr);
  process.exitCode = r.code;
}
