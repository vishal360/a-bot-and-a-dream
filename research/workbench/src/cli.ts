/** Agent Workbench CLI (docs/AGENT_WORKBENCH.md). Synthetic fixture only.
 *
 *    bun run src/cli.ts catalog
 *    bun run src/cli.ts doctor
 *    bun run src/cli.ts init    (--workspace <name> | --lab-dir <new-path>) [--approval-key <ed25519-spki-hex>]
 *    bun run src/cli.ts run     (--workspace <name> | --lab-dir <path>) --run <name> --hypothesis <catalog-name> [--seed N] [--bars N] [--ref id=sha256]...
 *    bun run src/cli.ts resume  (--workspace <name> | --lab-dir <path>) --run <name>
 *    bun run src/cli.ts inspect (--workspace <name> | --lab-dir <path>) [--run <name>]
 *    bun run src/cli.ts evidence (--workspace <name> | --lab-dir <path>) --run <name> --as-of <UTC> --expect <kind=sha256>...
 *    bun run src/cli.ts design-strategy (--workspace <name> | --lab-dir <path>) --run <name> --as-of <UTC> --expect research-proposal=<sha256> [--expect-response <sha256>]
 *    bun run src/cli.ts approved-handoff (--workspace <name> | --lab-dir <path>) --job <id> --approval <json> --hypothesis-sha256 <hex> --plan-sha256 <hex> --decision-sha256 <hex>
 *    bun run src/cli.ts role-receipt (--workspace <name> | --lab-dir <path>) --run <name> --role <researcher|reviewer>
 *    bun run src/cli.ts rehearse-role (--workspace <name> | --lab-dir <path>) --run <name> --role <researcher|reviewer> --as-of <UTC> --expect <kind=sha256>...
 *      [--transcript-out <new-file> | --transcript-in <file> --transcript-sha256 <sha256>]
 *
 *  Every command prints one JSON document. Exit 0 = success, 1 = refused/failed/incomplete, 2 = usage.
 *  Workspaces live under data/lab/<name> or a new --lab-dir; the operator registry
 *  (data/research-trials.sqlite, ALGORY_RESEARCH_TRIALS_DB) is never opened. */
import { HYPOTHESIS_CATALOG, HYPOTHESIS_LIMITS, buildHypothesis, parseReference } from './hypothesis';
import { NAME, Workspace, initWorkspace, workspaceDir } from './workspace';
import { betterSqliteNative, disableTracing, versionReport } from './checkpointer';
import { reportFor, runWorkbench } from './workflow';
import { EvidenceRequestError, projectEvidence, validateRequest } from './evidence-reader';
import { verifyPreviewDigest } from './advisory-preview';
import { designStrategyPreview } from './strategy-designer';
import { rehearseFixtureRole } from './role-rehearsal';
import { readFixtureRoleTranscript, writeFixtureRoleTranscript } from './role-transcript';
import { verifiedFixtureSeal, verifyRoleEvidence } from './role-workflow';

disableTracing();
const USAGE = 'Usage: bun run src/cli.ts catalog | doctor | init | run | resume | inspect | evidence | design-strategy | rehearse-role | role-receipt | approved-handoff (see docs/AGENT_WORKBENCH.md)';
class Usage extends Error {}
const print = (value: unknown) => console.log(JSON.stringify(value, null, 1));

export function parseArgs(argv: string[]) {
  const [command, ...rest] = argv;
  const flags = new Map<string, string>(), refs: string[] = [], expected: string[] = [];
  const allowed = new Set(['workspace', 'lab-dir', 'run', 'hypothesis', 'seed', 'bars', 'ref', 'as-of', 'expect', 'role',
    'job', 'approval', 'hypothesis-sha256', 'plan-sha256', 'decision-sha256',
    'transcript-out', 'transcript-in', 'transcript-sha256', 'expect-response', 'approval-key']);
  if (rest.length > 40) throw new Usage('Too many arguments');
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i]?.startsWith('--') ? rest[i].slice(2) : '', value = rest[i + 1];
    if (!allowed.has(key) || value === undefined || value.startsWith('--')) throw new Usage(`Unknown or incomplete argument ${JSON.stringify(rest[i]).slice(0, 40)}`);
    if (key === 'ref') { refs.push(value); continue; }
    if (key === 'expect') { expected.push(value); continue; }
    if (flags.has(key)) throw new Usage(`Duplicate --${key}`);
    flags.set(key, value);
  }
  const integer = (key: string) => {
    const v = flags.get(key);
    if (v === undefined) return undefined;
    if (!/^\d{1,10}$/.test(v)) throw new Usage(`--${key} must be a non-negative integer`);
    return Number(v);
  };
  return { command, flags, refs, expected, integer };
}

async function main(argv: string[]): Promise<number> {
  const { command, flags, refs, expected, integer } = parseArgs(argv);
  const only = (...keys: string[]) => {
    for (const k of flags.keys()) if (!keys.includes(k)) throw new Usage(`--${k} is not valid for ${command}`);
    if (refs.length && !keys.includes('ref')) throw new Usage(`--ref is not valid for ${command}`);
    if (expected.length && !keys.includes('expect')) throw new Usage(`--expect is not valid for ${command}`);
  };
  const location = () => { try { return workspaceDir({ workspace: flags.get('workspace'), labDir: flags.get('lab-dir') }); } catch (e) { throw new Usage((e as Error).message); } };
  const runName = () => { const r = flags.get('run'); if (!r || !NAME.test(r)) throw new Usage('--run <name> matching ^[a-z0-9][a-z0-9-]{0,47}$ is required'); return r; };
  const evidenceRole = () => {
    const role = flags.get('role');
    if (role !== 'researcher' && role !== 'reviewer') throw new Usage('--role must be researcher or reviewer');
    return role;
  };
  if (!command || command === '--help' || command === 'help') { console.log(USAGE); return command ? 0 : 2; }
  if (command === 'catalog') {
    only();
    print({ synthetic: true, limits: HYPOTHESIS_LIMITS, hypotheses: Object.entries(HYPOTHESIS_CATALOG).map(([name, e]) => ({ name, statement: e.statement, rule: e.rule })) });
    return 0;
  }
  if (command === 'doctor') {
    only();
    const versions = versionReport();
    const ok = Object.values(versions).every(v => v.ok);
    print({ ok, bun: Bun.version, platform: process.platform, versions, betterSqlite3: { ...betterSqliteNative(), required: false, note: 'SqliteSaver runs on bun:sqlite; the native addon is never loaded or built.' } });
    return ok ? 0 : 1;
  }
  if (command === 'init') {
    only('workspace', 'lab-dir', 'approval-key');
    const dir = location();
    print({ initialized: true, dir, sentinel: initWorkspace(dir, flags.get('approval-key')) });
    return 0;
  }
  if (command === 'approved-handoff') {
    only('workspace', 'lab-dir', 'job', 'approval', 'hypothesis-sha256', 'plan-sha256', 'decision-sha256');
    const jobId = flags.get('job'), encoded = flags.get('approval');
    const hypothesisSha256 = flags.get('hypothesis-sha256'), planSha256 = flags.get('plan-sha256'), decisionSha256 = flags.get('decision-sha256');
    if (!jobId || !encoded || !hypothesisSha256 || !planSha256 || !decisionSha256 || Buffer.byteLength(encoded) > 4096)
      throw new Usage('Handoff requires a job ID, signed approval JSON (up to 4 KiB), and three expected hashes');
    let approval: unknown;
    try { approval = JSON.parse(encoded); } catch { throw new Usage('--approval requires a JSON object'); }
    const { inspectApprovedHandoff } = await import('./approved-handoff');
    print(inspectApprovedHandoff(location(), jobId, approval, { hypothesisSha256, planSha256, decisionSha256 }));
    return 0;
  }
  if (command === 'role-receipt') {
    only('workspace', 'lab-dir', 'run', 'role');
    const name = runName(), role = evidenceRole(), ws = Workspace.open(location(), { readonly: true });
    try {
      const run = ws.run(name);
      if (!run) throw new Error('No such Workbench run');
      const receipt = verifyRoleEvidence(ws, run, role);
      print({ runId: run.runId, role, status: receipt ? 'verified' : ws.evidenceRolesEnabled(run.runId) ? 'pending' : 'legacy-run',
        synthetic: true, approval: false, receipt });
      return receipt ? 0 : 1;
    } finally { ws.close(); }
  }
  if (command === 'evidence' || command === 'design-strategy' || command === 'rehearse-role') {
    only('workspace', 'lab-dir', 'run', 'as-of', 'expect', ...(command === 'design-strategy' ? ['expect-response'] : []), ...(command === 'rehearse-role' ? ['role', 'transcript-out', 'transcript-in', 'transcript-sha256'] : []));
    const name = runName(), ws = Workspace.open(location(), { readonly: true });
    try {
      const run = ws.run(name);
      if (!run) throw new Error('No such Workbench run');
      const request = validateRequest({ runId: run.runId, asOf: flags.get('as-of'), expected: expected.map(value => {
        const parts = value.split('=');
        if (parts.length !== 2) throw new Usage('--expect must be <kind=sha256>');
        return { kind: parts[0], sha256: parts[1] };
      }) });
      if (Date.parse(run.createdAt) > Date.parse(request.asOf)) throw new Error('No Workbench run at the requested cutoff');
      if (command === 'design-strategy') {
        const preview = designStrategyPreview(ws, request, run);
        verifyPreviewDigest(preview, flags.get('expect-response'));
        print(preview);
        return preview.response.proposal ? 0 : 1;
      }
      if (command === 'rehearse-role') {
        const role = evidenceRole();
        if (role === 'reviewer') {
          const expectedResult = request.expected.find(entry => entry.kind === 'backtest-result');
          if (!expectedResult) throw new Error('No matching sealed synthetic result at the requested cutoff');
          verifiedFixtureSeal(ws, run, expectedResult.sha256, request.asOf);
        }
        const transcriptIn = flags.get('transcript-in'), transcriptSha = flags.get('transcript-sha256'), transcriptOut = flags.get('transcript-out');
        if (!!transcriptIn !== !!transcriptSha || (transcriptIn && transcriptOut) || [transcriptIn, transcriptSha, transcriptOut].includes('')) {
          throw new Usage('Supply --transcript-out or both --transcript-in and --transcript-sha256');
        }
        const provider = transcriptIn && transcriptSha ? readFixtureRoleTranscript(transcriptIn, transcriptSha) : undefined;
        const rehearsal = rehearseFixtureRole(ws, request, run, role, provider);
        const transcript = rehearsal.status === 'validated-fixture' && transcriptOut ? writeFixtureRoleTranscript(transcriptOut, rehearsal) : null;
        print(transcript ? { ...rehearsal, transcript } : rehearsal);
        return rehearsal.status === 'validated-fixture' ? 0 : 1;
      }
      print(projectEvidence(ws, request));
      return 0;
    } finally { ws.close(); }
  }
  if (command === 'run' || command === 'resume' || command === 'inspect') {
    if (command === 'run') only('workspace', 'lab-dir', 'run', 'hypothesis', 'seed', 'bars', 'ref');
    else only('workspace', 'lab-dir', 'run');
    const ws = Workspace.open(location(), { readonly: command === 'inspect' });
    try {
      if (command === 'inspect') {
        const name = flags.get('run');
        if (name !== undefined) { print(reportFor(ws, runName())); return 0; }
        print({ workspace: { dir: ws.dir, id: ws.id }, synthetic: true, runs: ws.runs().map(r => reportFor(ws, r.name)) });
        return 0;
      }
      const name = runName();
      let hypothesis;
      if (command === 'run') {
        const h = flags.get('hypothesis');
        if (!h) throw new Usage('--hypothesis <catalog-name> is required; see `catalog`');
        hypothesis = buildHypothesis({ name: h, seed: integer('seed'), bars: integer('bars'), references: refs.map(parseReference) });
      }
      const report = await runWorkbench(ws, name, { hypothesis });
      print(report);
      return report.status === 'completed' ? 0 : 1;
    } finally { ws.close(); }
  }
  throw new Usage(`Unknown command ${JSON.stringify(command).slice(0, 40)}`);
}

if (import.meta.main) {
  try { process.exitCode = await main(process.argv.slice(2)); }
  catch (error) {
    const usage = error instanceof Usage || error instanceof EvidenceRequestError;
    print({ ok: false, refused: true, error: (error as Error).message.slice(0, 500), synthetic: true, approval: false });
    if (usage) console.error(USAGE);
    process.exitCode = usage ? 2 : 1;
  }
}
