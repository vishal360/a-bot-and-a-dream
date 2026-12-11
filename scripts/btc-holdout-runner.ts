/** Read-only review, explicitly confirmed one-use scoring, and independent result inspection. */
import { closeSync, fstatSync, mkdirSync, openSync, readSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { BtcDepthRequest } from '../src/archive-audit';
import { writeFlushedFile } from '../src/backup-verification';
import { draftBtcHoldoutReview, inspectBtcHoldoutResult, prepareBtcHoldout } from '../src/btc-holdout-runner';
import { BTC_PREFLIGHT_INPUT_LIMITS } from '../src/btc-preflight-binding';
import { MAX_BODY_BYTES, MAX_REQUESTS } from '../src/lighter-candles';
import { strictJsonParse } from '../src/paper-release-manifest';
import { assertSafePath } from '../src/path-safety';
import { sha256Hex } from '../src/research-trials';

const root = resolve(import.meta.dir, '..');
const SHA = /^[a-f0-9]{64}$/;
const MiB = 1024 * 1024;
const usage = 'Usage: bun scripts/btc-holdout-runner.ts draft <registry.sqlite> <new-draft-dir> <bundle-dir> <request-sha256> <review-key-sha256> <expires-utc>\n       bun scripts/btc-holdout-runner.ts check|score <registry.sqlite> <output-dir> <bundle-dir> <request-sha256> <review-key-sha256> [SCORE-ONCE]\n       bun scripts/btc-holdout-runner.ts inspect <registry.sqlite> <output-dir> <registration-uuid>';

function read(directory: string, relative: string, limit: number) {
  const fd = openSync(assertSafePath(join(directory, relative), directory), 'r');
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.size < 1 || info.size > limit) throw new Error(`Expected bounded ordinary bundle file ${relative}`);
    const buffer = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== info.size) throw new Error(`Holdout bundle file changed length: ${relative}`);
    return buffer.subarray(0, length);
  } finally { closeSync(fd); }
}

function loadBundle(bundle: string, pin: string, keySha256: string) {
  const directory = assertSafePath(resolve(bundle));
  const get = (file: string, cap = MiB) => read(directory, file, cap);
  const requestBytes = get('request.json', 16 * 1024);
  if (!SHA.test(pin) || !SHA.test(keySha256) || sha256Hex(requestBytes) !== pin) throw new Error('Independent holdout bundle and review-key pins required');
  const params = strictJsonParse(requestBytes) as { schema: string; registrationId: string; snapshotSha256?: string; lineageSha256?: string;
    candleManifestSha256: string; depthRequest: BtcDepthRequest; depthSha256: string; indexSha256: string;
    venueMarksSha256: string; venueMarksMaxAgeMs: number; fundingManifestSha256: string; marketMetadataSha256: string };
  if (params?.schema !== 'algory-btc-holdout-request-v1' ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(params.registrationId) ||
      ![params.candleManifestSha256, params.depthSha256, params.indexSha256,
        params.venueMarksSha256, params.fundingManifestSha256, params.marketMetadataSha256].every(value => typeof value === 'string' && SHA.test(value))) {
    throw new Error('Malformed BTC holdout request');
  }
  const manifestBytes = get('candles/manifest.json', MAX_BODY_BYTES);
  if (sha256Hex(manifestBytes) !== params.candleManifestSha256) throw new Error('Pinned candle manifest differs');
  const manifest = strictJsonParse(manifestBytes) as { pages?: unknown[] };
  if (!Array.isArray(manifest?.pages) || manifest.pages.length < 1 || manifest.pages.length > MAX_REQUESTS) throw new Error('Invalid candle page list');
  const settlement = get('settlement/manifest.json', 256 * 1024);
  const info = strictJsonParse(settlement, 16) as { pageSha256?: string[] };
  if (!Array.isArray(info?.pageSha256) || info.pageSha256.length < 1 || info.pageSha256.length > 16) throw new Error('Invalid private settlement page list');
  const pagePath = (folder: string, index: number) => `${folder}/page-${String(index + 1).padStart(4, '0')}.json`;
  const input = {
    registrationId: params.registrationId,
    sources: [
      { protocolBytes: get('protocol.json', BTC_PREFLIGHT_INPUT_LIMITS.protocol), bindingBytes: get('binding.json', BTC_PREFLIGHT_INPUT_LIMITS.binding),
        feeArtifactBytes: get('fee.json', BTC_PREFLIGHT_INPUT_LIMITS['fee-artifact']), fundingBytes: get('funding/history.json', BTC_PREFLIGHT_INPUT_LIMITS['funding-history']) },
      { manifestBytes, expectedManifestSha256: params.candleManifestSha256, candleBytes: get('candles/klines.json', 8 * MAX_BODY_BYTES),
        pages: manifest.pages.map((_, i) => get(pagePath('candles/pages', i), MAX_BODY_BYTES)) },
      { archiveRoot: assertSafePath(join(directory, 'archive'), directory), request: params.depthRequest,
        expectedProjectionSha256: params.depthSha256, expectedIndexSha256: params.indexSha256,
        venueMarks: { maxAgeMs: params.venueMarksMaxAgeMs, expectedProjectionSha256: params.venueMarksSha256 } },
      { bytes: get('market.json', 4 * MiB), expectedSha256: params.marketMetadataSha256 },
      { manifestBytes: get('funding/manifest.json', 16 * 1024), expectedManifestSha256: params.fundingManifestSha256, responseBytes: get('funding/response.json', 4 * MiB) },
    ] satisfies Parameters<typeof prepareBtcHoldout>[0]['sources'],
    settlement: { manifest: settlement, pages: info.pageSha256.map((_, i) => get(pagePath('settlement/pages', i), 4 * MiB)),
      orderingWitness: get('settlement/ordering-witness', 4 * MiB), publicHistory: get('settlement/public-history.json', 4 * MiB) },
    candidate: { bytes: get('candidate/qualification.json', 64 * 1024), stageADirectory: assertSafePath(join(directory, 'candidate/stage-a'), directory) },
  };
  return { input, params, signed() {
    if (!params.snapshotSha256 || !params.lineageSha256 || !SHA.test(params.snapshotSha256) || !SHA.test(params.lineageSha256)) {
      throw new Error('Signed holdout bundle requires the drafted snapshot and lineage pins');
    }
    return { retained: { snapshotBytes: get('snapshot.json', 16 * 1024), snapshotSha256: params.snapshotSha256,
      lineageBytes: get('lineage.json', 16 * 1024), lineageSha256: params.lineageSha256 },
    review: { bytes: get('review.json', 12 * 1024), keyDer: get('review-key.der', 44), signature: get('review.sig', 64), keySha256 } };
  } };
}

if (import.meta.main) {
  try {
    const args = Bun.argv.slice(2);
    const [action, registryPath, outputDirectory, bundle, pin, key, confirmation] = args;
    if (!args.length || (args.length === 1 && action === '--help')) console.log(usage);
    else if (action === 'inspect' && args.length === 4) console.log(JSON.stringify(inspectBtcHoldoutResult(registryPath, outputDirectory, bundle), null, 2));
    else if (action === 'draft' && args.length === 7) {
      const { input, params } = loadBundle(bundle, pin, key);
      const draft = await draftBtcHoldoutReview({ ...input, repositoryRoot: root, registryPath }, key, confirmation);
      const directory = assertSafePath(resolve(outputDirectory));
      mkdirSync(directory);
      const requestBytes = Buffer.from(`${JSON.stringify({ ...params, snapshotSha256: draft.snapshot.manifestSha256, lineageSha256: draft.lineageSha256 }, null, 2)}\n`);
      for (const [file, bytes] of [['snapshot.json', draft.snapshot.manifestBytes], ['lineage.json', draft.lineageBytes],
        ['review.json', draft.reviewBytes], ['request.json', requestBytes]] as const) {
        writeFlushedFile(assertSafePath(join(directory, file), directory), Buffer.from(bytes));
      }
      console.log(JSON.stringify({ state: 'unsigned-review-draft', directory, requestSha256: sha256Hex(requestBytes), facts: draft.facts }, null, 2));
    }
    else if ((action === 'check' && args.length === 6) || (action === 'score' && args.length === 7 && confirmation === 'SCORE-ONCE')) {
      const loaded = loadBundle(bundle, pin, key);
      const prepared = await prepareBtcHoldout({ repositoryRoot: root, registryPath, outputDirectory, ...loaded.input, ...loaded.signed() });
      const result = action === 'check' ? prepared.preview : prepared.scoreOnce(confirmation);
      console.log(JSON.stringify(result, null, 2));
    } else throw new Error(usage);
  } catch (error) { console.error((error as Error).message); process.exitCode = 2; }
}
