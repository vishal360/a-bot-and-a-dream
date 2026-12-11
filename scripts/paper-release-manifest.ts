// Offline BTC paper release qualification manifest verifier. No network, secrets, database,
// order control or activation. A result is review facts or blocked reasons, never an approval.
//
//   bun run scripts/paper-release-manifest.ts verify --manifest <file> --sha256 <hex> --chain-head <hex|none> --evidence-dir <dir> [--previous <file>] [--now <iso>] [--format json|text]
//   bun run scripts/paper-release-manifest.ts fixture [--release genesis|next] [--now <iso>] [--format json|text]
//   bun run scripts/paper-release-manifest.ts emit-fixture <new-directory>
//   bun run scripts/paper-release-manifest.ts rollback-plan <current-file> <current-sha256> <previous-file> <previous-sha256> <utc-now>
//   bun run scripts/paper-release-manifest.ts rehearse-rollback
//   bun run scripts/paper-release-manifest.ts approval-payload --help
//   bun run scripts/paper-release-manifest.ts approval-check --help
//
// Exit codes: 1 blocked or park, 3 pending further review, 0 fixture success,
// 64 usage or unreadable input. No exit code means approval.
import { lstatSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { assertSafePath } from '../src/path-safety';
import { parseManifestBytes, verifyPaperReleaseManifest, RELEASE_POLICY, type ReleaseReview } from '../src/paper-release-manifest';
import { syntheticReleaseChain } from '../src/paper-release-manifest-fixture';
import { assessPaperReleaseRollback } from '../src/paper-release-rollback';
import { rehearsePaperReleaseRollback } from '../src/paper-release-rollback-fixture';
import { ED25519_PUBLIC_KEY_BYTES, ED25519_SIGNATURE_BYTES, MAX_APPROVAL_BYTES, paperApprovalPayload, verifyPaperOperatorApproval } from '../src/paper-release-approval';
import { MAX_OPERATOR_KEYS_BYTES } from '../src/paper-release-operator-keys';
import { PaperReleaseRecords } from '../src/paper-release-records';

const USAGE = 'Usage: bun run scripts/paper-release-manifest.ts verify --manifest <file> --sha256 <hex> --chain-head <hex|none> --evidence-dir <dir> [--previous <file>] [--now <iso>] [--format json|text]\n'
  + '       bun run scripts/paper-release-manifest.ts fixture [--release genesis|next] [--now <iso>] [--format json|text]\n'
  + '       bun run scripts/paper-release-manifest.ts emit-fixture <new-directory>\n'
  + '       bun run scripts/paper-release-manifest.ts rollback-plan <current-file> <current-sha256> <previous-file> <previous-sha256> <utc-now>\n'
  + '       bun run scripts/paper-release-manifest.ts rehearse-rollback\n'
  + '       bun run scripts/paper-release-manifest.ts init-records <new-journal.sqlite>\n'
  + '       bun run scripts/paper-release-manifest.ts snapshot-records <journal.sqlite>\n'
  + '       bun run scripts/paper-release-manifest.ts history-records <journal.sqlite>\n'
  + '       bun run scripts/paper-release-manifest.ts park-records <journal.sqlite> <action-id> <expected-receipt-sha256>\n'
  + '       bun run scripts/paper-release-manifest.ts stage-record --help\n'
  + '       bun run scripts/paper-release-manifest.ts review-record --help';
const releaseFlags = ['--manifest', '--sha256', '--chain-head', '--evidence-dir', '--previous', '--now'];
const authorFlags = ['--operator-id', '--operator-key-sha256', '--operator-keys', '--operator-keys-sha256'];
const approvalUsage = (command: string) => `Usage: bun scripts/paper-release-manifest.ts ${command} --manifest <file> --sha256 <hex> --chain-head <hex|none> --evidence-dir <dir> [--previous <file>] --now <iso> --operator-id <id> --operator-key-sha256 <hex> ` +
  (command === 'approval-payload' ? '--approval-expires <iso> --out <new-file>' : '--approval <file> --operator-key <spki.der> --signature <file>') +
  ' [--operator-keys <current-enrollment.json> --operator-keys-sha256 <trusted-pin>]';
const recordUsage = (command: string) => `Usage: bun scripts/paper-release-manifest.ts ${command} --records <journal.sqlite> --manifest <file> --sha256 <hex> --evidence-dir <dir> --operator-keys <current-enrollment.json> --operator-keys-sha256 <trusted-pin>` +
  (command === 'stage-record' ? ' --expected-receipt <sha256|none> --action-id <id> --operator-id <id> --operator-key-sha256 <hex> --approval <file> --operator-key <spki.der> --signature <file>' : ' --expected-receipt <sha256>');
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
  const recordFlags = ['--records', '--manifest', '--sha256', '--evidence-dir', '--operator-keys', '--operator-keys-sha256', '--expected-receipt'];
  const allowed: Record<string, string[]> = { verify: [...releaseFlags, '--format'], fixture: ['--release', '--now', '--format'], 'emit-fixture': [], 'rollback-plan': [], 'rehearse-rollback': [],
    'approval-payload': [...releaseFlags, ...authorFlags, '--approval-expires', '--out'],
    'approval-check': [...releaseFlags, ...authorFlags, '--approval', '--operator-key', '--signature'],
    'init-records': [], 'snapshot-records': [], 'history-records': [], 'park-records': [],
    'stage-record': [...recordFlags, '--action-id', '--operator-id', '--operator-key-sha256', '--approval', '--operator-key', '--signature'],
    'review-record': recordFlags };
  if (!command || !Object.hasOwn(allowed, command)) return { code: 64, stdout: '', stderr: `${USAGE}\n${approvalUsage('approval-payload')}\n${approvalUsage('approval-check')}` };
  const approvalCommand = command === 'approval-payload' || command === 'approval-check';
  const recordCommand = command === 'stage-record' || command === 'review-record';
  if (approvalCommand && rest.length === 1 && rest[0] === '--help') return { code: 0, stdout: approvalUsage(command), stderr: '' };
  if (recordCommand && rest.length === 1 && rest[0] === '--help') return { code: 0, stdout: recordUsage(command), stderr: '' };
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
    if (command === 'init-records' || command === 'snapshot-records' || command === 'history-records' || command === 'park-records') {
      if (positional.length !== (command === 'park-records' ? 3 : 1)) return { code: 64, stdout: '', stderr: USAGE };
      if (command === 'init-records') PaperReleaseRecords.initialize(positional[0]);
      const store = PaperReleaseRecords.open(positional[0], { readonly: command !== 'park-records' });
      try {
        const result = command === 'park-records' ? store.park({ actionId: positional[1], expectedReceiptSha256: positional[2] }) :
          command === 'history-records' ? store.history() : store.snapshot();
        return { code: 0, stdout: JSON.stringify(result, null, 2), stderr: '' };
      } finally { store.close(); }
    }
    if (command === 'rehearse-rollback') {
      if (positional.length) return { code: 64, stdout: '', stderr: USAGE };
      return { code: 0, stdout: JSON.stringify(rehearsePaperReleaseRollback(), null, 2), stderr: '' };
    }
    if (command === 'rollback-plan') {
      if (positional.length !== 5) return { code: 64, stdout: '', stderr: USAGE };
      const [current, currentSha, previous, previousSha, now] = positional;
      const limit = RELEASE_POLICY.maxManifestBytes;
      const plan = assessPaperReleaseRollback({ bytes: readBounded(current, limit), sha256: currentSha },
        { bytes: readBounded(previous, limit), sha256: previousSha }, now);
      return { code: plan.disposition === 'park' ? 1 : 3, stdout: JSON.stringify(plan, null, 2), stderr: '' };
    }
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
    const manifestPath = flags.get('--manifest'), sha = flags.get('--sha256'), evidenceDir = flags.get('--evidence-dir');
    const head = recordCommand ? 'none' : flags.get('--chain-head');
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
    if (recordCommand) {
      if (allowed[command].some(flag => !flags.get(flag))) return { code: 64, stdout: '', stderr: recordUsage(command) };
      const required = (flag: string) => flags.get(flag)!;
      const keys = { bytes: readBounded(required('--operator-keys'), MAX_OPERATOR_KEYS_BYTES), expectedSha256: required('--operator-keys-sha256') };
      const store = PaperReleaseRecords.open(required('--records'), { readonly: command === 'review-record' });
      try {
        const expected = flags.get('--expected-receipt');
        const result = command === 'review-record' ? store.reviewSelected(required('--expected-receipt'), sha, evidence, keys) : store.stage({ manifestBytes, manifestSha256: sha, evidence, keys,
          actionId: required('--action-id'), expectedReceiptSha256: expected === 'none' ? null : required('--expected-receipt'),
          operatorId: required('--operator-id'), publicKeySha256: required('--operator-key-sha256'),
          approvalBytes: readBounded(required('--approval'), MAX_APPROVAL_BYTES), publicKeyDer: readBounded(required('--operator-key'), ED25519_PUBLIC_KEY_BYTES),
          signature: readBounded(required('--signature'), ED25519_SIGNATURE_BYTES) });
        return { code: 3, stdout: JSON.stringify(result, null, 2), stderr: '' };
      } finally { store.close(); }
    }
    const previous = flags.get('--previous');
    const input = { manifestBytes, expectedManifestSha256: sha, evidence,
      previousManifestBytes: previous ? readBounded(previous, RELEASE_POLICY.maxManifestBytes + 1) : null, expectedChainHead, now };
    if (approvalCommand) {
      const operatorId = flags.get('--operator-id'), publicKeySha256 = flags.get('--operator-key-sha256');
      if (!flags.get('--now') || !operatorId || !publicKeySha256) return { code: 64, stdout: '', stderr: approvalUsage(command) };
      const identity = { operatorId, publicKeySha256 };
      const keys = flags.get('--operator-keys'), keysPin = flags.get('--operator-keys-sha256');
      if (!!keys !== !!keysPin) return { code: 64, stdout: '', stderr: approvalUsage(command) };
      const enrollment = keys && keysPin ? { bytes: readBounded(keys, MAX_OPERATOR_KEYS_BYTES), expectedSha256: keysPin } : undefined;
      if (command === 'approval-payload') {
        const out = flags.get('--out'), expiry = flags.get('--approval-expires');
        if (!out || !expiry) return { code: 64, stdout: '', stderr: approvalUsage(command) };
        const payload = paperApprovalPayload(input, identity, expiry, enrollment);
        writeFileSync(assertSafePath(resolve(out)), payload.bytes, { flag: 'wx' });
        return { code: 0, stdout: JSON.stringify({ approvalSha256: payload.sha256, bytes: payload.bytes.byteLength, signed: false }), stderr: '' };
      }
      const approval = flags.get('--approval'), key = flags.get('--operator-key'), signature = flags.get('--signature');
      if (!approval || !key || !signature) return { code: 64, stdout: '', stderr: approvalUsage(command) };
      const receipt = verifyPaperOperatorApproval(input, identity, { approvalBytes: readBounded(approval, MAX_APPROVAL_BYTES),
        publicKeyDer: readBounded(key, ED25519_PUBLIC_KEY_BYTES), signature: readBounded(signature, ED25519_SIGNATURE_BYTES) }, enrollment);
      return { code: 3, stdout: JSON.stringify(receipt, null, 2), stderr: '' };
    }
    return print(verifyPaperReleaseManifest(input));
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
