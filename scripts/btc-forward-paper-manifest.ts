/** Read-only fixture staging. This command has no production startup integration. */
import { join, resolve } from 'node:path';
import { inspectBtcForwardPaperManifest, FORWARD_MANIFEST_MAX_BYTES } from '../src/btc-forward-paper-manifest';
import { BTC_PREFLIGHT_INPUT_LIMITS } from '../src/btc-preflight-binding';
import { MAX_OPERATOR_KEYS_BYTES } from '../src/paper-release-operator-keys';
import { ED25519_PUBLIC_KEY_BYTES, ED25519_SIGNATURE_BYTES } from '../src/paper-release-approval';
import { readBoundedCandleFile } from './verify-btc-candle-bundle';

const usage = 'Usage: bun scripts/btc-forward-paper-manifest.ts <registry.sqlite> <results-dir> <registration-id> <protocol-sha256> <result-sha256> <bundle-dir> <manifest-sha256> <operator-roster-sha256>';
if (import.meta.main) {
  const args = Bun.argv.slice(2);
  try {
    if (args.length === 1 && args[0] === '--help') console.log(usage);
    else {
      if (args.length !== 8) throw new Error(usage);
      const [registryPath, resultsDirectory, registrationId, protocolSha256, resultSha256, bundle, manifestPin, rosterPin] = args;
      const read = (name: string, limit: number) => readBoundedCandleFile(join(resolve(bundle), name), limit);
      const report = await inspectBtcForwardPaperManifest({ repositoryRoot: resolve(import.meta.dir, '..'), registryPath, resultsDirectory,
        registrationId, protocolSha256, resultSha256, now: new Date().toISOString(),
        bindingBytes: read('binding.json', BTC_PREFLIGHT_INPUT_LIMITS.binding), lineageBytes: read('lineage.json', 16 * 1024),
        snapshotBytes: read('snapshot.json', 16 * 1024), metadataBytes: read('market.json', 4 * 1024 * 1024),
        proof: { bytes: read('forward-manifest.json', FORWARD_MANIFEST_MAX_BYTES), expectedSha256: manifestPin,
          keyDer: read('operator-key.der', ED25519_PUBLIC_KEY_BYTES), signature: read('forward-manifest.sig', ED25519_SIGNATURE_BYTES),
          keys: { bytes: read('operator-keys.json', MAX_OPERATOR_KEYS_BYTES), expectedSha256: rosterPin } } });
      console.log(JSON.stringify(report, null, 2));
      if (report.status === 'blocked') process.exitCode = 1;
    }
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
