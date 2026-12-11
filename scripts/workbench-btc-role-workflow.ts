/** Operator commands for a pinned, restartable Stage A provider review. */
import { dirname, join, resolve } from 'node:path';
import { strictJsonParse } from '../src/paper-release-manifest';
import { assertSafePath } from '../src/path-safety';
import { ResearchTrials, trialsPath } from '../src/research-trials';
import { cancelBtcRoleWorkflow, inspectBtcRoleWorkflow, runBtcRoleWorkflow } from '../research/workbench/src/btc-role-workflow';
import { readPinnedReviewerBytes } from './workbench-reviewer-dispatch';

const usage = 'Usage: bun scripts/workbench-btc-role-workflow.ts <run|status|cancel> <workflow.json> <workflow-file-sha256> [--authorize-provider for run]';
const pin = /^[a-f0-9]{64}$/;
const localName = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}\.json$/;

function object(raw: unknown, keys: string[]) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).length !== keys.length || keys.some(key => !Object.hasOwn(raw, key))) {
    throw new Error('Unexpected workflow input fields');
  }
  return raw as Record<string, unknown>;
}

function inputFromFile(file: string, digest: string, registry: ResearchTrials) {
  const manifest = assertSafePath(resolve(file)), root = dirname(manifest);
  const raw = object(strictJsonParse(readPinnedReviewerBytes(manifest, digest)),
    ['schema', 'trialId', 'reportSha256', 'asOf', 'maximumCostMicros', 'researcher', 'reviewer']);
  if (raw.schema !== 'algory-btc-provider-workflow-request-v1' || typeof raw.trialId !== 'string' || typeof raw.asOf !== 'string' ||
      typeof raw.reportSha256 !== 'string' || !pin.test(raw.reportSha256) || typeof raw.maximumCostMicros !== 'string') throw new Error('Invalid workflow request');
  function role(value: unknown) {
    const item = object(value, ['planFile', 'planSha256', 'rateFile', 'rateSha256']);
    function artifact(name: unknown, hash: unknown) {
      if (typeof name !== 'string' || !localName.test(name) || typeof hash !== 'string' || !pin.test(hash)) throw new Error('Workflow role requires an adjacent pinned JSON artifact');
      return { bytes: readPinnedReviewerBytes(assertSafePath(join(root, name), root), hash), sha256: hash };
    }
    return { root: resolve('data/btc-workbench-role-dispatch'), costPlan: artifact(item.planFile, item.planSha256), rateCard: artifact(item.rateFile, item.rateSha256) };
  }
  return {
    root: resolve('data/btc-workbench-role-workflows'), maximumCostMicros: raw.maximumCostMicros,
    source: { evidenceRoot: resolve('data/btc-workbench-evidence'), registry, trialId: raw.trialId, reportSha256: raw.reportSha256, asOf: raw.asOf },
    roles: { researcher: role(raw.researcher), reviewer: role(raw.reviewer) },
  };
}

if (import.meta.main) {
  const [command, file, digest, authorization, ...extra] = Bun.argv.slice(2);
  try {
    if (command === '--help' && !file) console.log(usage);
    else {
      if (!file || !digest || extra.length || !['run', 'status', 'cancel'].includes(command) ||
          (authorization !== undefined && (command !== 'run' || authorization !== '--authorize-provider'))) throw new Error(usage);
      const registry = new ResearchTrials(assertSafePath(trialsPath(process.cwd())), { readonly: true });
      try {
        const input = inputFromFile(file, digest, registry);
        if (command === 'run') {
          const result = await runBtcRoleWorkflow(input, {
            authorized: authorization === '--authorize-provider',
            apiKey: authorization === '--authorize-provider' ? process.env.ALGORY_BTC_ROLE_GEMINI_API_KEY : undefined,
          });
          console.log(JSON.stringify(result, null, 2));
          if (result.status !== 'completed') process.exitCode = 1;
        } else {
          const result = command === 'status' ? inspectBtcRoleWorkflow(input) : cancelBtcRoleWorkflow(input);
          console.log(JSON.stringify(result, null, 2));
        }
      } finally { registry.close(); }
    }
  } catch (error) { console.error((error as Error).message); process.exitCode = 2; }
}
