import { lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { inspectBtcForwardPaperEvidence } from '../src/btc-forward-paper-evidence';
import { BTC_PREFLIGHT_INPUT_LIMITS } from '../src/btc-preflight-binding';
import { assertSafePath } from '../src/path-safety';

const usage = 'Usage: bun scripts/btc-forward-paper-evidence.ts <registry.sqlite> <results-dir> <registration-id> <protocol-sha256> <result-sha256> <binding.json>';

if (import.meta.main) {
  const [registryPath, resultsDirectory, registrationId, protocolSha256, resultSha256, bindingFile, ...extra] = Bun.argv.slice(2);
  try {
    if (registryPath === '--help' && !resultsDirectory) console.log(usage);
    else {
      if (!registryPath || !resultsDirectory || !registrationId || !protocolSha256 || !resultSha256 || !bindingFile || extra.length) throw new Error(usage);
      const path = assertSafePath(resolve(bindingFile)), stat = lstatSync(path);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > BTC_PREFLIGHT_INPUT_LIMITS.binding) throw new Error('The frozen evaluator binding must be a bounded file');
      const bindingBytes = readFileSync(path);
      if (bindingBytes.length !== stat.size) throw new Error('The frozen evaluator binding changed while reading');
      const report = await inspectBtcForwardPaperEvidence({ repositoryRoot: process.cwd(), registryPath, resultsDirectory,
        registrationId, protocolSha256, resultSha256, bindingBytes });
      console.log(JSON.stringify(report, null, 2));
      if (report.status === 'blocked') process.exitCode = 1;
    }
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  }
}
