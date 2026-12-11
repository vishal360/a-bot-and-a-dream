/** Freeze and register one local mechanical comparison before matching any orders. */
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { writeFlushedFile } from '../src/backup-verification';
import { btcIocMechanicsPolicy, compareBtcIocMechanics, nautilusBtcIocRequests, prepareBtcIocMechanics } from '../src/btc-ioc-mechanics';
import type { ReplayCapture } from '../src/lighter-evidence';
import { strictJsonParse } from '../src/paper-release-manifest';
import { assertSafePath } from '../src/path-safety';
import { researchHash, researchJson } from '../src/research-lab';
import { engineIdentity, ResearchTrials, sha256Hex, startCliTrial, trialsPath } from '../src/research-trials';

const repo = resolve(import.meta.dir, '..');
const entry = 'scripts/btc-nautilus-ioc-mechanics.ts', worker = 'research/nautilus_btc_ioc_mechanics.py';
const feeEntry = 'research/lighter-btc-standard-fee.json';
const receipt = {
  runId: 'f49d4456-b08d-480b-9e12-1694b420fa7c',
  file: 'a22d28eb-8698-4b50-b960-c1c20ba9bbd1.json',
  captureSha256: '73563a0b6626144ddf8aabd915787df8446b01d590962a7109c4dfec33320b54',
  observerReportSha256: '121ac18b7c31e9fef7c6ea402a94ba859fc91d982663da6bbf7a76a2b2d148fb',
  captureStateSha256: '1e7ab128fba634ef52f8372c348b0eef673b1b0ea8da3dfaf5fd2aff2173dbdf',
  frameCount: 1087,
};
const feeSha256 = '09d0abb373584d89817900efebad83f7e5a22341cb58ae1e3049e9c52566e3b7';
const packagePins = {
  'python-3.13.17-embed-amd64.zip': '9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38',
  'nautilus_trader-2.0.0rc9-cp313-cp313-win_amd64.whl': 'f921e8b7bdd5613207b0021c84f234d47d597b385e21fbd4ec8f6d3bb2135f9d',
  'python/python.exe': '7c2fc2b303a4ee3cc14cc17b47bc6e8bca98c78792edd123b846a560da44b203',
  'python/python313.dll': '26026530507a7389e7892ce130e7c1753b32a2df03ec3721d45ad8c1705d40eb',
  'python/python313.zip': '58af5bf33dcfdedf72f60b0926fdb619cc2960c9d4200677531d35f626c8ee24',
  'python/python313._pth': 'cea4a8825ee98550754a0eb7d67976ef7d6ae482a3a92c9dd2be073d2daaade0',
  'python/site-packages/nautilus_trader/_libnautilus.cp313-win_amd64.pyd': 'f0eb19e9f9fc6f8ecf02083a0da2126b16ce15511f2dc6a6e9e6b5b24df0151f',
  'python/site-packages/nautilus_trader/__init__.py': '9ec76c422952b6df09f9c9bc2c25b9ba4484ae854ca45f3c78f9a917186818e5',
  'python/site-packages/nautilus_trader/backtest/__init__.py': 'fcc081ed2947e1ac8d7959280f4c391d3d0c58e2d6db74253640363ac6cbf5f1',
  'python/site-packages/nautilus_trader/common/__init__.py': '91db03d3cbd0d0909b3f416d4e296643d00a7e7a3dec247b1d8da3049caa4e8f',
  'python/site-packages/nautilus_trader/execution/__init__.py': '10dee81e60449afa9855ffbdf81f021ae02718a66b2c5927c67f1fe447081337',
  'python/site-packages/nautilus_trader/model/__init__.py': '5dc2dfa2e806dd8abdf0fc19d66942b72f3fc0ec295a168f1bf0aa694d2255f3',
  'python/site-packages/nautilus_trader/trading/__init__.py': '1e8b2d386fc83a565adfc90950d4c3e7e88256e6d9f6d0d3b79fae21ec43e564',
};
const authority = { mechanicsOnly: true, strategyScored: false, executionQualified: false, ordersAuthorized: false, accountSettlementVerified: false };
const frozenPlan = { schema: 'algory-btc-ioc-mechanics-plan-v1', marketId: 1, symbol: 'BTC', venue: 'Lighter',
  capture: receipt, feeSha256, policy: btcIocMechanicsPolicy, runtime: { python: '3.13.17', nautilus: '2.0.0rc9', platform: 'win32-x64', files: packagePins },
  acceptance: { unexplainedDifferences: 0, requiredDecisionSlots: btcIocMechanicsPolicy.decisionOffsetsMs.length }, authority };
const json = (value: unknown) => Buffer.from(researchJson(value) + '\n');
const sha = /^[a-f0-9]{64}$/;

function checkedFile(path: string, bound: number) {
  const file = assertSafePath(path), stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > bound) throw new Error('An ordinary bounded mechanics input file is required');
  return { file, size: stat.size };
}
function pinned(path: string, pin: string, limit = 8 * 1024 * 1024) {
  const { file, size } = checkedFile(path, limit), bytes = readFileSync(file);
  if (!sha.test(pin) || bytes.byteLength !== size || sha256Hex(bytes) !== pin) throw new Error(`Mechanics input differs from its retained pin: ${file}`);
  return bytes;
}
function runtimeFile(path: string, expected: string) {
  const { file, size } = checkedFile(path, 256 * 1024 * 1024), fd = openSync(file, 'r');
  try {
    const hash = createHash('sha256'), buffer = Buffer.alloc(1024 * 1024);
    let length = 0;
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (!n) break;
      length += n;
      if (length > size) throw new Error('Runtime grew during pin verification');
      hash.update(buffer.subarray(0, n));
    }
    if (length !== size || fstatSync(fd).size !== size || hash.digest('hex') !== expected) throw new Error(`Runtime file differs from the pin: ${file}`);
  } finally { closeSync(fd); }
}
function verifyRuntime(directory: string) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('This fixed comparison pins Windows x64 runtime files');
  const root = assertSafePath(directory);
  for (const [name, digest] of Object.entries(packagePins)) runtimeFile(assertSafePath(join(root, name), root), digest);
  return join(root, 'python', 'python.exe');
}
function loadCapture(directory: string) {
  const root = assertSafePath(directory);
  const source = pinned(join(root, 'report.json'), receipt.observerReportSha256);
  const bytes = pinned(join(root, receipt.file), receipt.captureSha256);
  pinned(join(repo, feeEntry), feeSha256, 32_768);
  const report = strictJsonParse(source) as { samplePassed?: unknown; recordingFailures?: unknown; acceptedFrames?: unknown;
    artifacts?: { file: string; sha256: string; bytes: number }[]; captures?: { id: string; stateSha256: string; frames: number }[] } | null;
  const id = receipt.file.slice(0, -5);
  if (report?.samplePassed !== true || report.recordingFailures !== 0 || report.acceptedFrames !== receipt.frameCount ||
      !report.artifacts?.some(row => row.file === receipt.file && row.sha256 === receipt.captureSha256 && row.bytes === bytes.byteLength) ||
      !report.captures?.some(row => row.id === id && row.stateSha256 === receipt.captureStateSha256 && row.frames === receipt.frameCount)) {
    throw new Error('Independent observer report does not bind the fixed capture');
  }
  const capture = strictJsonParse(bytes) as ReplayCapture;
  if (capture.manifest.id !== id || capture.frames.length !== receipt.frameCount) throw new Error('Unexpected fixed capture identity');
  return capture;
}
function loadPlan(file: string, pin: string) {
  const bytes = pinned(file, pin, 32_768);
  if (!bytes.equals(json(frozenPlan))) throw new Error('Plan differs from the fixed registered mechanics protocol');
}
function prepare(capture: ReplayCapture) {
  const prepared = prepareBtcIocMechanics(capture);
  if (prepared.captureStateSha256 !== receipt.captureStateSha256) throw new Error('Capture replay state differs from the observer report');
  return prepared;
}
function resultReport(body: { trialId: string; evaluationHash: string; planSha256: string; workerInputSha256: string; workerResultSha256: string },
  prepared: ReturnType<typeof prepare>, workerResult: unknown) {
  return { schema: 'algory-btc-ioc-mechanics-report-v1', ...body, capture: receipt, feeSha256,
    missingOffsetsMs: prepared.missingOffsetsMs, comparison: compareBtcIocMechanics(prepared, workerResult), authority };
}

const usage = [
  'bun scripts/btc-nautilus-ioc-mechanics.ts freeze <capture-directory> <runtime-directory> <new-plan.json>',
  'bun scripts/btc-nautilus-ioc-mechanics.ts run <capture-directory> <runtime-directory> <plan.json> <plan-sha> <new-output-directory>',
  'bun scripts/btc-nautilus-ioc-mechanics.ts verify <capture-directory> <plan.json> <plan-sha> <output-directory> <report-sha>',
].join('\n');
const [command, captureDir, ...args] = Bun.argv.slice(2);
try {
  if (command === '--help' && !captureDir) console.log(usage);
  else if (command === 'freeze' && captureDir && args.length === 2) {
    loadCapture(captureDir);
    verifyRuntime(args[0]);
    const data = json(frozenPlan);
    writeFlushedFile(assertSafePath(args[1]), data);
    console.log(JSON.stringify({ planSha256: sha256Hex(data), plannedOrders: frozenPlan.policy.decisionOffsetsMs.length * frozenPlan.policy.sizeLots.length * 2, authority }));
  } else if (command === 'run' && captureDir && args.length === 4) {
    const [runtime, planPath, planSha256, out] = args;
    loadPlan(planPath, planSha256);
    const capture = loadCapture(captureDir), python = verifyRuntime(runtime), prepared = prepare(capture);
    const engine = engineIdentity(repo, [entry, worker], { nautilus: '2.0.0rc9', runtimeSha256: researchHash(packagePins) });
    const output = assertSafePath(out);
    mkdirSync(output);
    const requestFile = join(output, 'worker-input.json'), resultFile = join(output, 'nautilus-result.json');
    const request = json(nautilusBtcIocRequests(prepared)), workerInputSha256 = sha256Hex(request);
    writeFlushedFile(requestFile, request);
    const admission = startCliTrial(process.cwd(), {
      lane: 'fleet-capture-replay', entry, membership: { mode: 'enumerated' },
      candidates: ['algory-match-ioc', 'algory-capture-replay', 'nautilus-fixed-ioc'].map(strategyId =>
        ({ strategyId, params: { feeBps: 0, collarBps: 50 }, artifactHash: engine.hash })),
      inputs: [{ role: 'mechanics-plan', ref: 'btc-nautilus-ioc-mechanics', sha256: planSha256 },
        { role: 'sealed-capture', ref: receipt.file, sha256: receipt.captureSha256, count: receipt.frameCount },
        { role: 'observer-report', ref: receipt.runId, sha256: receipt.observerReportSha256 },
        { role: 'worker-input', ref: 'worker-input.json', sha256: workerInputSha256 }, { role: 'standard-fee', ref: feeEntry, sha256: feeSha256 }],
      config: { experiment: 'btc-nautilus-ioc-mechanics-v1', ...authority }, inputDigest: researchHash({ planSha256, workerInputSha256 }), engine,
    });
    try {
      let workerBytes: Buffer;
      if (prepared.replay.length === 0) {
        workerBytes = json({ schema: 'algory-btc-ioc-mechanics-nautilus-v1', engine: '2.0.0rc9', rows: [] });
        writeFlushedFile(resultFile, workerBytes);
      } else {
        const child = Bun.spawnSync([python, '-B', join(repo, worker), requestFile, resultFile], { cwd: output, stdout: 'ignore', stderr: 'pipe', timeout: 60_000 });
        if (child.exitCode !== 0) throw new Error(`Pinned Nautilus worker failed: ${child.stderr.toString().slice(-1200)}`);
        workerBytes = readFileSync(checkedFile(resultFile, 128 * 1024).file);
      }
      const trial = admission.trials.get(admission.id);
      const audit = resultReport({ trialId: trial.id, evaluationHash: trial.evaluationHash, planSha256, workerInputSha256,
        workerResultSha256: sha256Hex(workerBytes) }, prepared, strictJsonParse(workerBytes));
      const reportBytes = json(audit), resultSha256 = sha256Hex(reportBytes);
      writeFlushedFile(join(output, 'report.json'), reportBytes);
      const { verdict, comparedOrders, divergentOrders, partialOrders } = audit.comparison;
      admission.finish({ status: verdict === 'insufficient-coverage' ? 'inconclusive' : 'completed', outcome: verdict,
        resultSha256, resultRef: 'report.json', metrics: { comparedOrders, divergentOrders, partialOrders } });
      console.log(JSON.stringify({ trialId: trial.id, reportSha256: resultSha256, verdict, comparedOrders, divergentOrders, partialOrders, authority }));
      if (verdict !== 'mechanics-match') process.exitCode = 1;
    } catch (error) {
      admission.finish({ status: 'failed', error, errorKind: 'mechanics-worker-failed' });
      throw error;
    } finally { admission.trials.close(); }
  } else if (command === 'verify' && captureDir && args.length === 4) {
    const [planPath, planSha256, out, expected] = args;
    loadPlan(planPath, planSha256);
    const prepared = prepare(loadCapture(captureDir)), output = assertSafePath(out);
    const bytes = pinned(join(output, 'report.json'), expected);
    const row = strictJsonParse(bytes) as { trialId: string; evaluationHash: string; workerInputSha256: string; workerResultSha256: string };
    const request = pinned(join(output, 'worker-input.json'), row.workerInputSha256, 128 * 1024);
    const raw = pinned(join(output, 'nautilus-result.json'), row.workerResultSha256, 128 * 1024);
    if (!request.equals(json(nautilusBtcIocRequests(prepared)))) throw new Error('Worker requests differ from capture reconstruction');
    const audit = resultReport({ trialId: row.trialId, evaluationHash: row.evaluationHash, planSha256,
      workerInputSha256: row.workerInputSha256, workerResultSha256: row.workerResultSha256 }, prepared, strictJsonParse(raw));
    if (!bytes.equals(json(audit))) throw new Error('Reconstructed result differs from retained report');
    const db = new ResearchTrials(assertSafePath(trialsPath(process.cwd())), { readonly: true });
    try {
      const trial = db.get(row.trialId), terminal = trial.terminal;
      const status = audit.comparison.verdict === 'insufficient-coverage' ? 'inconclusive' : 'completed';
      if (trial.owner.entry !== entry || trial.status !== status || trial.evaluationHash !== row.evaluationHash ||
          terminal?.resultSha256 !== expected || terminal.resultRef !== 'report.json' || terminal.outcome !== audit.comparison.verdict ||
          !trial.inputs.some(input => input.role === 'mechanics-plan' && input.sha256 === planSha256) ||
          !trial.inputs.some(input => input.role === 'worker-input' && input.sha256 === row.workerInputSha256) || !db.verify(trial.id)) {
        throw new Error('Registry seal differs from the independently verified comparison');
      }
      const { verdict, comparedOrders, divergentOrders, partialOrders } = audit.comparison;
      console.log(JSON.stringify({ status: 'verified', trialId: trial.id, reportSha256: expected, verdict, comparedOrders, divergentOrders, partialOrders, authority }));
      if (verdict !== 'mechanics-match') process.exitCode = 1;
    } finally { db.close(); }
  } else throw new Error(usage);
} catch (error) { console.error((error as Error).message); process.exitCode = 2; }
