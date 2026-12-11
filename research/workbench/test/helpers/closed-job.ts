/** Offline readback of a closed, locally copied fixture. Never adopts or rebinds a workspace. */
import { Database } from 'bun:sqlite';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { JOBS_FILE } from '../../src/job-store';
import { SENTINEL_FILE, STORE_FILES } from '../../src/workspace';
import { sha256 } from '../../src/ids';

const files = [SENTINEL_FILE, JOBS_FILE, ...Object.values(STORE_FILES)].sort();

export function closedFilePins(dir: string) {
  // A WAL may contain committed rows absent from its main file. Never ignore sidecars.
  const names = readdirSync(dir).sort();
  if (names.length !== files.length || names.some((name, i) => name !== files[i]))
    throw new Error('Expected a closed five-file job workspace: ' + names.join(', '));
  return Object.fromEntries(files.map(name => {
    const path = join(dir, name), stat = lstatSync(path);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Expected ordinary unlinked file: ' + name);
    return [name, sha256(readFileSync(path))];
  }));
}

export function readClosedJob(dir: string, sourcePins: Record<string, string>, jobId: string) {
  const verify = () => {
    const pins = closedFilePins(dir);
    for (const name of files) if (pins[name] !== sourcePins[name]) throw new Error('Closed workspace pin mismatch: ' + name);
  };
  verify(); // Source pins are captured independently, before copying, not from the destination.
  const open = (name: string) => new Database(join(dir, name), { readonly: true });
  const read = <T>(name: string, query: (db: Database) => T) => {
    const db = open(name);
    try { return query(db); } finally { db.close(); }
  };
  const job = read(JOBS_FILE, db => db.query<{ request: string; request_sha256: string; run_name: string; state: string }, [string]>(
    `SELECT request,request_sha256,run_name,(SELECT state FROM job_events WHERE job_id=j.job_id ORDER BY seq DESC LIMIT 1) state
     FROM job_requests j WHERE job_id=?`).get(jobId));
  if (!job || sha256(job.request) !== job.request_sha256 || job.state !== 'succeeded') throw new Error('Missing verified completed job');
  const evidence = read(STORE_FILES.store, db => {
    const run = db.query<{ run_id: string; trial_id: string }, [string]>('SELECT run_id,trial_id FROM runs WHERE name=?').get(job.run_name);
    if (!run) throw new Error('Missing run');
    const artifacts = db.query<{ kind: string; body: string; sha256: string }, [string]>(
      'SELECT kind,body,sha256 FROM artifacts WHERE run_id=?').all(run.run_id);
    const pins = Object.fromEntries(artifacts.map(row => {
      if (sha256(row.body) !== row.sha256) throw new Error('Artifact digest mismatch: ' + row.kind);
      return [row.kind, row.sha256];
    }));
    if (!pins['backtest-result'] || !pins.review || !pins['research-proposal']) throw new Error('Missing reviewed artifact');
    const reviewer = db.query<{ body: string; sha256: string }, [string]>(
      "SELECT body,sha256 FROM evidence_role_receipts WHERE run_id=? AND role='reviewer'").get(run.run_id);
    if (!reviewer || sha256(reviewer.body) !== reviewer.sha256) throw new Error('Missing verified Reviewer receipt');
    return { runId: run.run_id, trialId: run.trial_id, resultSha256: pins['backtest-result'], reviewSha256: pins.review,
      reviewerReceiptSha256: reviewer.sha256 };
  });
  const trial = read(STORE_FILES.registry, db => db.query<{ evaluation_hash: string; terminal: string }, [string]>(
    "SELECT evaluation_hash,terminal FROM trial_groups WHERE id=? AND status='completed'").get(evidence.trialId));
  if (!trial || JSON.parse(trial.terminal).resultSha256 !== evidence.resultSha256) throw new Error('Missing matching sealed result');
  const checkpoint = read(STORE_FILES.checkpoints, db => db.query<{ checkpoint_id: string }, [string]>(
    'SELECT checkpoint_id FROM checkpoints WHERE thread_id=? ORDER BY checkpoint_id DESC LIMIT 1').get(evidence.runId));
  if (!checkpoint) throw new Error('Missing run checkpoint');
  verify();
  return { jobId, checkpointId: checkpoint.checkpoint_id, requestSha256: job.request_sha256, trialSha256: trial.evaluation_hash, ...evidence };
}
