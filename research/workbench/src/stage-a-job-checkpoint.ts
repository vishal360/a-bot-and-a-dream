/** Read back the frozen Stage A development job without invoking its graph or saver setup. */
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from './ids';
import { assertSafePath } from '../../../src/path-safety';
import { readBoundedBtcReviewFile } from '../../../src/workbench-btc-review';
import { checkSqliteCompanions } from './workspace';

const planSha256 = '2a22a22d556bcfe49a6932ca66c7f860bdefc733af988773c4490b42eb75ae9e';
const reportSha256 = '79d58620ab2513ae047871fbf88760bfc1f780f5fff6f98935e8cb6cea8714af';
type CheckpointRow = {
  checkpoint_id: string; parent_checkpoint_id: string | null; type: string; checkpoint: Uint8Array; metadata: Uint8Array;
};

function decode(row: CheckpointRow) {
  assert.equal(row.type, 'json', 'Expected the retained SqliteSaver JSON encoding');
  const state = JSON.parse(Buffer.from(row.checkpoint).toString('utf8'));
  assert.equal(state.v, 4);
  assert.equal(state.id, row.checkpoint_id);
  return state;
}

export async function verifyStageAJobCheckpoint(
  dir: string, jobId: string, checkpointId: string, evaluationSha256: string, expectedPreScoreId?: string, expectedScoredId?: string,
): Promise<void> {
  const plan = readBoundedBtcReviewFile(join(dir, 'development', 'plan.json'));
  assert.equal(sha256(plan), planSha256, 'Retained plan changed');
  const name = 'checkpoints.sqlite', path = assertSafePath(join(dir, name), dir);
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.nlink === 1, 'Expected an ordinary checkpoint database');
  checkSqliteCompanions(dir, [name]);
  const db = new Database(path, { readonly: true });
  try {
    // One SQLite snapshot, including committed WAL frames. Match SqliteSaver.getTuple's
    // ordering with no checkpoint_id: looking up the supplied ID directly would admit stale rows.
    db.exec('BEGIN');
    const latest = db.query<CheckpointRow, [string]>(`
      SELECT * FROM checkpoints WHERE thread_id = ? AND checkpoint_ns = ''
      ORDER BY checkpoint_id DESC LIMIT 1`).get(jobId);
    assert(latest, 'No checkpoint for the Stage A job');
    assert.equal(latest.checkpoint_id, checkpointId, 'Expected the latest job checkpoint');
    const terminal = decode(latest);
    const metadata = JSON.parse(Buffer.from(latest.metadata).toString('utf8'));
    assert.equal(metadata.source, 'loop');
    assert.equal(metadata.step, 3);
    assert.equal(terminal.channel_values.resultSha256, evaluationSha256, 'Evaluation digest differs from completed checkpoint');
    const values = { planSha256, resultSha256: evaluationSha256, outcome: 'parked', __pregel_tasks: [] };
    assert.deepEqual(terminal.channel_values, { ...values, verifiedReportSha256: reportSha256 },
      'Expected the sealed terminal state with no scheduled branches or tasks');

    assert(latest.parent_checkpoint_id, 'Missing compareSeal input checkpoint');
    if (expectedScoredId) assert.equal(latest.parent_checkpoint_id, expectedScoredId, 'Terminal parent differs from recovered scored checkpoint');
    const parent = db.query<CheckpointRow, [string, string]>(`
      SELECT * FROM checkpoints WHERE thread_id = ? AND checkpoint_ns = '' AND checkpoint_id = ?
    `).get(jobId, latest.parent_checkpoint_id);
    assert(parent, 'Missing compareSeal input checkpoint');
    if (expectedPreScoreId !== undefined) {
      assert.equal(parent.parent_checkpoint_id, expectedPreScoreId, 'Terminal history differs from the pre-score handoff');
      const preScore = db.query<CheckpointRow, [string, string]>(`
        SELECT * FROM checkpoints WHERE thread_id = ? AND checkpoint_ns = '' AND checkpoint_id = ?
      `).get(jobId, expectedPreScoreId);
      assert(preScore, 'Missing pre-score checkpoint');
      assert.deepEqual(decode(preScore).channel_values, { planSha256, __pregel_tasks: [], 'branch:to:develop': null });
    }
    const input = decode(parent);
    const branch = 'branch:to:compareSeal';
    assert.deepEqual(input.channel_values, { ...values, [branch]: null });
    const triggerVersion = input.channel_versions[branch];
    assert(Number.isSafeInteger(triggerVersion) && triggerVersion > 0, 'Missing compareSeal trigger version');
    assert.equal(terminal.versions_seen.compareSeal[branch], triggerVersion);
    assert.deepEqual(terminal.channel_versions, {
      ...input.channel_versions, [branch]: triggerVersion + 1, verifiedReportSha256: triggerVersion + 1,
    }, 'Seal comparison did not consume its trigger and publish the report');

    // LangGraph stores a node's writes against the checkpoint that scheduled it.
    const writes = db.query<{ channel: string; type: string; value: Uint8Array }, [string, string]>(`
      SELECT channel, type, value FROM writes WHERE thread_id = ? AND checkpoint_ns = '' AND checkpoint_id = ?
    `);
    const sealWrites = writes.all(jobId, parent.checkpoint_id);
    assert.equal(sealWrites.length, 1, 'Expected one compareSeal write');
    assert.equal(sealWrites[0].channel, 'verifiedReportSha256');
    assert.equal(sealWrites[0].type, 'json');
    assert.equal(JSON.parse(Buffer.from(sealWrites[0].value).toString('utf8')), reportSha256);
    assert.equal(writes.all(jobId, checkpointId).length, 0, 'Terminal checkpoint has pending writes');
  } finally {
    db.close();
  }
}
