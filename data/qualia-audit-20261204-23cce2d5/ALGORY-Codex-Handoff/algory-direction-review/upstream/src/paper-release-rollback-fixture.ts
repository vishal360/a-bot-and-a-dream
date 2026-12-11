import { Database } from 'bun:sqlite';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalBytes, sha256Hex, verifyPaperReleaseManifest } from './paper-release-manifest';
import { syntheticReleaseChain } from './paper-release-manifest-fixture';
import { assessPaperReleaseRollback } from './paper-release-rollback';

const interrupted = new Error('Interrupted fixture after writing the proposed slot');
type Plan = ReturnType<typeof assessPaperReleaseRollback>;
type Receipt = {
  id: string;
  outcome: 'parked';
  decisionAt: string;
  previousActiveSha256: string;
  activeSha256: null;
  predecessorReviewSha256: string;
  currentReviewSha256: string;
  plan: Plan;
};

/** Exercise a release decision in an isolated fixture database. The production slot is not opened. */
export function rehearsePaperReleaseRollback() {
  const chain = syntheticReleaseChain();
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-release-rollback-'));
  const filename = join(root, 'fixture.sqlite');
  let db = new Database(filename, { create: true, strict: true });
  try {
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
      CREATE TABLE fixture_releases (sha TEXT PRIMARY KEY, manifest BLOB NOT NULL, review_sha TEXT NOT NULL);
      CREATE TABLE fixture_slot (id INTEGER PRIMARY KEY CHECK(id=1), sha TEXT REFERENCES fixture_releases(sha));
      CREATE TABLE fixture_actions (id TEXT PRIMARY KEY, plan_sha TEXT NOT NULL, receipt TEXT NOT NULL);
      INSERT INTO fixture_slot VALUES (1, NULL);`);
    db.transaction(() => {
      for (const [fixture, now, previous] of [[chain.genesis, chain.now.genesis, null], [chain.next, chain.now.next, chain.genesis]] as const) {
        const review = verifyPaperReleaseManifest({ manifestBytes: fixture.manifestBytes, expectedManifestSha256: fixture.manifestSha256,
          previousManifestBytes: previous?.manifestBytes, expectedChainHead: previous?.manifestSha256 ?? null, evidence: fixture.evidence, now });
        if (review.status !== 'blocked' || !review.blocked.some(issue => issue.code === 'fixture-never-eligible') ||
            review.blocked.some(issue => !['fixture-never-eligible', 'synthetic'].includes(issue.code))) throw new Error('Unexpected release fixture review');
        db.query('INSERT INTO fixture_releases VALUES (?,?,?)').run(fixture.manifestSha256, fixture.manifestBytes, sha256Hex(canonicalBytes(review)));
        db.query('UPDATE fixture_slot SET sha=? WHERE id=1').run(fixture.manifestSha256);
      }
    }).immediate();
    const active = () => db.query<{ sha: string | null }, []>('SELECT sha FROM fixture_slot WHERE id=1').get()!.sha;
    const pin = (sha256: string) => {
      const artifact = db.query<{ manifest: Uint8Array; review_sha: string }, [string]>('SELECT manifest, review_sha FROM fixture_releases WHERE sha=?').get(sha256);
      if (!artifact) throw new Error('Unknown fixture release pin');
      return { sha256, bytes: artifact.manifest, reviewSha256: artifact.review_sha };
    };
    const makePlan = (now: string) => assessPaperReleaseRollback(pin(chain.next.manifestSha256), pin(chain.genesis.manifestSha256), now);
    const apply = (id: string, plan: Plan, interrupt: boolean) => db.transaction((): Receipt => {
      const prior = db.query<{ plan_sha: string; receipt: string }, [string]>('SELECT plan_sha, receipt FROM fixture_actions WHERE id=?').get(id);
      if (prior) {
        if (prior.plan_sha !== plan.sha256) throw new Error('Conflicting fixture rollback action');
        return JSON.parse(prior.receipt);
      }
      if (makePlan(plan.checkedAt).sha256 !== plan.sha256 || active() !== plan.currentManifestSha256 || plan.disposition !== 'park') {
        throw new Error('Fixture rollback plan or active slot changed');
      }
      db.query('UPDATE fixture_slot SET sha=NULL WHERE id=1').run();
      if (interrupt) throw interrupted;
      const result: Receipt = { id, outcome: 'parked', decisionAt: plan.checkedAt, previousActiveSha256: plan.currentManifestSha256, activeSha256: null,
        predecessorReviewSha256: pin(plan.predecessorManifestSha256).reviewSha256, currentReviewSha256: pin(plan.currentManifestSha256).reviewSha256, plan };
      db.query('INSERT INTO fixture_actions VALUES (?,?,?)').run(id, plan.sha256, JSON.stringify(result));
      return result;
    }).immediate();

    const plan = makePlan(chain.now.next), id = 'fixture-rollback-1';
    try { apply(id, plan, true); throw new Error('Fixture interrupt was not reached'); }
    catch (error) { if (error !== interrupted) throw error; }
    db.close();
    db = new Database(filename, { strict: true });
    db.exec('PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON');
    const recoveredActiveSha256 = active();
    const count = () => db.query<{ count: number }, []>('SELECT count(*) count FROM fixture_actions').get()!.count;
    if (recoveredActiveSha256 !== chain.next.manifestSha256 || count() !== 0) throw new Error('Interrupted fixture rollback changed the slot or left a partial audit');
    const applied = apply(id, plan, false);
    const replay = apply(id, plan, false);
    if (active() !== null || count() !== 1 || JSON.stringify(applied) !== JSON.stringify(replay)) throw new Error('Fixture rollback did not reconcile');
    return { schema: 'algory-btc-paper-rollback-rehearsal-v1', fixtureOnly: true, recoveredActiveSha256, activeSha256: active(),
      auditRows: count(), retryIdempotent: true, receipt: applied,
      authority: { paperActivation: false, liveExecution: false, approvalGranted: false } } as const;
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
}
