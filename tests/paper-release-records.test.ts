import { expect, setSystemTime, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { main } from '../scripts/paper-release-manifest';
import { FIXTURE_NOW } from '../src/paper-release-manifest-fixture';
import { canonicalJson, sha256Hex } from '../src/paper-release-manifest';
import { PaperReleaseRecords } from '../src/paper-release-records';
import { inspectPaperReleaseSnapshot, rehearsePaperReleaseRestore, rehearseRemotePaperReleaseRestore, sealPaperReleaseSnapshot } from '../scripts/verify-paper-release-restore';
import type { RcloneCommand } from '../src/rclone-verification';
import { makePaperReleaseRecordFixture as makeFixture, offsetTime as date } from './fixtures/paper-release-records';

const policy = { paperActivation: false, liveExecution: false, orderControl: false, releaseApproved: false };
const HOUR = 3600_000;

function temp() { return mkdtempSync(join(realpathSync.native(tmpdir()), 'algory-paper-release-records-')); }
function simulateDamagedJournal(path: string, edit: (db: Database) => void) {
  const db = new Database(path);
  try {
    const trigger = db.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE name='release_decisions_no_change'").get()!;
    db.transaction(() => {
      db.exec('DROP TRIGGER release_decisions_no_change');
      edit(db);
      db.exec(trigger.sql);
    }).immediate();
  } finally { db.close(); }
}

test('journal maintains one selection across reopen, rejects stale concurrent writers, and parks without erasing the release chain', () => {
  const dir = temp(), path = join(dir, 'releases.sqlite'), fixture = makeFixture(), { chain } = fixture;
  let now: string = chain.now.genesis;
  PaperReleaseRecords.initialize(path);
  const a = PaperReleaseRecords.open(path, { clock: () => now }), b = PaperReleaseRecords.open(path, { clock: () => now });
  try {
    const first = fixture.stage(chain.genesis, now, 'stage-genesis', null);
    const receipt = a.stage(first);
    expect(receipt.receipt).toMatchObject({ selectedManifestSha256: first.manifestSha256, previousReceiptSha256: null, authority: policy });
    expect(b.stage(first)).toEqual(receipt);
    expect(() => b.stage({ ...first, actionId: 'parallel-stage' })).toThrow('head changed');
    expect(() => b.park({ actionId: first.actionId, expectedReceiptSha256: receipt.sha256 })).toThrow('already used');
    expect(b.reviewSelected(receipt.sha256, first.manifestSha256, first.evidence, first.keys)).toMatchObject({ status: 'signed-record-current', authority: policy });
    const oldCopy = join(dir, 'old-copy.sqlite');
    copyFileSync(path, oldCopy);
    const parked = b.park({ actionId: 'park-genesis', expectedReceiptSha256: receipt.sha256 });
    expect(a.park({ actionId: 'park-genesis', expectedReceiptSha256: receipt.sha256 })).toEqual(parked);
    expect(a.snapshot()).toMatchObject({ status: 'parked', actionCount: 2, last: { receipt: { chainHead: chain.genesis.manifestSha256 } } });
    expect(() => a.reviewSelected(receipt.sha256, first.manifestSha256, first.evidence, first.keys)).toThrow('independent receipt');
    expect(() => a.reviewSelected(parked.sha256, first.manifestSha256, first.evidence, first.keys)).toThrow('parked');
    const rollback = PaperReleaseRecords.open(oldCopy, { readonly: true, clock: () => now });
    try {
      expect(rollback.snapshot().status).toBe('staged');
      expect(() => rollback.reviewSelected(parked.sha256, first.manifestSha256, first.evidence, first.keys)).toThrow('independent receipt');
    } finally { rollback.close(); }
    now = chain.now.next;
    const next = fixture.stage(chain.next, now, 'stage-successor', parked.sha256, chain.genesis);
    const successor = a.stage(next);
    expect(successor.receipt).toMatchObject({ selectedManifestSha256: chain.next.manifestSha256, previousReceiptSha256: parked.sha256 });
    const reopen = PaperReleaseRecords.open(path, { readonly: true, clock: () => now });
    try {
      expect(reopen.snapshot()).toMatchObject({ status: 'staged', actionCount: 3, last: { receipt: { chainHead: next.manifestSha256 } } });
      expect(reopen.reviewSelected(successor.sha256, next.manifestSha256, next.evidence, next.keys).check.signatureVerified).toBe(true);
    } finally { reopen.close(); }
  } finally { a.close(); b.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('failed staging leaves no record and current review refuses revocation, expiry, stale enrollment and substituted evidence', () => {
  const dir = temp(), path = join(dir, 'releases.sqlite'), fixture = makeFixture();
  const start = fixture.chain.now.genesis;
  let now: string = start;
  PaperReleaseRecords.initialize(path);
  const store = PaperReleaseRecords.open(path, { clock: () => now });
  try {
    const valid = fixture.stage(fixture.chain.genesis, now, 'stage-genesis', null);
    const invalidProof = Buffer.from(valid.signature);
    invalidProof[0] ^= 1;
    expect(() => store.stage({ ...valid, signature: invalidProof })).toThrow('signature verification');
    expect(store.snapshot().actionCount).toBe(0);
    const admitted = store.stage(valid);
    expect(() => store.reviewSelected(admitted.sha256, 'b'.repeat(64), valid.evidence, valid.keys)).toThrow('requested evidence');
    expect(() => store.reviewSelected(admitted.sha256, valid.manifestSha256, {}, valid.keys)).toThrow('Blocked release');
    now = date(start, HOUR);
    expect(() => store.reviewSelected(admitted.sha256, valid.manifestSha256, valid.evidence, fixture.buildKeys(now, now))).toThrow('revoked');
    expect(() => store.reviewSelected(admitted.sha256, valid.manifestSha256, valid.evidence, fixture.buildKeys(date(start, -48 * HOUR)))).toThrow('valid window');
    now = date(start, 6 * HOUR);
    expect(() => store.reviewSelected(admitted.sha256, valid.manifestSha256, valid.evidence, valid.keys)).toThrow('expired');
    expect(store.stage(valid)).toEqual(admitted);
    now = date(start, -1);
    expect(() => store.park({ actionId: 'park-regressed', expectedReceiptSha256: admitted.sha256 })).toThrow('clock regressed');
    expect(store.snapshot().actionCount).toBe(1);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('journal refuses foreign files, forbids receipt mutation and detects altered retained bytes on readback', () => {
  const dir = temp(), foreign = join(dir, 'terminal.sqlite'), path = join(dir, 'release.sqlite');
  try {
    const other = new Database(foreign, { create: true });
    other.exec('CREATE TABLE terminal(k TEXT)');
    other.close();
    const bytes = readFileSync(foreign);
    expect(() => PaperReleaseRecords.initialize(foreign)).toThrow('EEXIST');
    expect(() => PaperReleaseRecords.open(foreign)).toThrow('Not an intact');
    expect(readFileSync(foreign).equals(bytes)).toBe(true);

    PaperReleaseRecords.initialize(path);
    const release = makeFixture(), moment = release.chain.now.genesis;
    const records = PaperReleaseRecords.open(path, { clock: () => moment });
    try { records.stage(release.stage(release.chain.genesis, moment, 'stage-genesis', null)); }
    finally { records.close(); }
    const attack = new Database(path);
    try {
      expect(() => attack.exec('DELETE FROM paper_release_decisions')).toThrow('append-only');
      expect(() => attack.exec("UPDATE paper_release_decisions SET approval = X'00' WHERE sequence=1")).toThrow('append-only');
      const row = attack.query<{ sql: string }, []>("SELECT sql FROM sqlite_master WHERE name='release_decisions_no_change'").get()!;
      attack.transaction(() => attack.exec(`DROP TRIGGER release_decisions_no_change;
        UPDATE paper_release_decisions SET approval = X'00' WHERE sequence=1; ${row.sql};`)).immediate();
    } finally { attack.close(); }
    const reopened = PaperReleaseRecords.open(path, { readonly: true });
    try { expect(() => reopened.snapshot()).toThrow('material differs'); }
    finally { reopened.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('history refuses a modified Ed25519 proof even with rebuilt receipt and request hashes', () => {
  const dir = temp(), path = join(dir, 'release.sqlite'), fixture = makeFixture();
  const now = fixture.chain.now.genesis;
  PaperReleaseRecords.initialize(path);
  try {
    const store = PaperReleaseRecords.open(path, { clock: () => now });
    const valid = fixture.stage(fixture.chain.genesis, now, 'stage-genesis', null);
    let original: ReturnType<typeof store.stage>;
    try { original = store.stage(valid); }
    finally { store.close(); }
    const action = original.receipt.action;
    if (action.kind !== 'stage') throw new Error('Expected staged fixture receipt');
    const changedSignature = Buffer.from(valid.signature);
    changedSignature[0] ^= 1;
    const replace = (signature: Uint8Array, recordedAt: string) => {
      const { kind, manifestSha256, identity, approvalSha256, enrollmentSha256 } = action;
      const signatureSha256 = sha256Hex(signature);
      const request = canonicalJson({ kind, manifestSha256, identity, approvalSha256, signatureSha256, enrollmentSha256, previousReceiptSha256: null });
      const body = canonicalJson({ ...original.receipt, recordedAt, action: { ...action, signatureSha256 } });
      simulateDamagedJournal(path, db => {
        db.query('UPDATE paper_release_decisions SET signature=?, body=?, sha=?, request_sha=? WHERE sequence=1')
          .run(signature, body, sha256Hex(body), sha256Hex(request));
      });
      const reopened = PaperReleaseRecords.open(path, { readonly: true });
      try { reopened.history(); }
      finally { reopened.close(); }
    };
    expect(() => replace(changedSignature, now)).toThrow('Operator signature verification failed');
    expect(() => replace(valid.signature, date(now, -1))).toThrow('Recorded approval contents or validity differ');
    expect(() => replace(valid.signature, now)).not.toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a parking receipt cannot hide release approval material', () => {
  const dir = temp(), path = join(dir, 'release.sqlite'), fixture = makeFixture();
  const now = fixture.chain.now.genesis;
  PaperReleaseRecords.initialize(path);
  try {
    const store = PaperReleaseRecords.open(path, { clock: () => now });
    try {
      const staged = store.stage(fixture.stage(fixture.chain.genesis, now, 'stage-genesis', null));
      store.park({ actionId: 'park-genesis', expectedReceiptSha256: staged.sha256 });
    } finally { store.close(); }
    simulateDamagedJournal(path, db => db.exec("UPDATE paper_release_decisions SET approval=X'00' WHERE sequence=2"));
    const reopened = PaperReleaseRecords.open(path, { readonly: true });
    try { expect(() => reopened.snapshot()).toThrow('invalid parking transition'); }
    finally { reopened.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('release commands stage and review exact retained material, then park against the printed receipt', () => {
  const dir = temp();
  try {
    const time = FIXTURE_NOW.genesis, fixture = makeFixture(), release = fixture.chain.genesis;
    const file = (name: string, bytes: Uint8Array) => {
      const path = join(dir, name);
      writeFileSync(path, bytes, { flag: 'wx' });
      return path;
    };
    const material = fixture.stage(release, time, 'cli-stage', null);
    const evidence = join(dir, 'evidence');
    mkdirSync(evidence);
    for (const [name, bytes] of Object.entries(release.evidence)) writeFileSync(join(evidence, name), bytes);
    const journal = join(dir, 'records.sqlite');
    const common = ['--records', journal, '--manifest', file('manifest.json', material.manifestBytes), '--sha256', material.manifestSha256,
      '--evidence-dir', evidence, '--operator-keys', file('keys.json', material.keys.bytes), '--operator-keys-sha256', material.keys.expectedSha256];
    const argumentsForStage = ['stage-record', ...common, '--action-id', material.actionId, '--expected-receipt', 'none', '--operator-id', material.operatorId,
      '--operator-key-sha256', material.publicKeySha256, '--approval', file('approval.json', material.approvalBytes),
      '--operator-key', file('operator-key.der', material.publicKeyDer), '--signature', file('signature.bin', material.signature)];
    setSystemTime(new Date(time));
    expect(main(['init-records', journal]).code).toBe(0);
    const stage = main(argumentsForStage);
    expect(stage.code, stage.stderr).toBe(3);
    expect(main(argumentsForStage)).toEqual(stage);
    const stagePin = JSON.parse(stage.stdout).sha256;
    expect(main(['review-record', ...common, '--expected-receipt', stagePin]).code).toBe(3);
    const parked = main(['park-records', journal, 'cli-park', stagePin]);
    expect(parked.code).toBe(0);
    expect(main(['review-record', ...common, '--expected-receipt', JSON.parse(parked.stdout).sha256]).stderr).toContain('parked');
    expect(JSON.parse(main(['snapshot-records', journal]).stdout)).toMatchObject({ status: 'parked', actionCount: 2, authority: policy });
    const history = JSON.parse(main(['history-records', journal]).stdout);
    expect(history.receipts.map((row: { receipt: { action: { kind: string } } }) => row.receipt.action.kind)).toEqual(['stage', 'park']);
    expect(history.receipts[1].receipt.previousReceiptSha256).toBe(history.receipts[0].sha256);
  } finally { setSystemTime(); rmSync(dir, { recursive: true, force: true }); }
});

function prepareReleaseWriter(inputFile: string, journal: string, now: string, stage: ReturnType<ReturnType<typeof makeFixture>['stage']>) {
  const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
  writeFileSync(inputFile, JSON.stringify({ ...stage,
    manifestBytes: base64(stage.manifestBytes), approvalBytes: base64(stage.approvalBytes), publicKeyDer: base64(stage.publicKeyDer),
    signature: base64(stage.signature), keys: { ...stage.keys, bytes: base64(stage.keys.bytes) },
    evidence: Object.fromEntries(Object.entries(stage.evidence).map(([name, bytes]) => [name, base64(bytes)])) }), { flag: 'wx' });
  const childCode = `
    import { readFileSync } from 'node:fs';
    import { PaperReleaseRecords } from ${JSON.stringify(resolve('src/paper-release-records.ts').replaceAll('\\', '/'))};
    const [file, journal, now, actionId, mode] = process.argv.slice(1);
    const request = JSON.parse(readFileSync(file, 'utf8'));
    const bytes = text => Buffer.from(text, 'base64');
    for (const key of ['manifestBytes','approvalBytes','publicKeyDer','signature']) request[key] = bytes(request[key]);
    request.keys.bytes = bytes(request.keys.bytes);
    request.evidence = Object.fromEntries(Object.entries(request.evidence).map(([key,value]) => [key,bytes(value)]));
    const store = PaperReleaseRecords.open(journal, { clock: () => now });
    try {
      if (mode === 'interrupt') {
        store.db.transaction(() => {
          store.stage({ ...request, actionId });
          process.exit(17);
        }).immediate();
      }
      const result = mode === 'park' ? store.park({ actionId, expectedReceiptSha256: request.expectedReceiptSha256 }) : store.stage({ ...request, actionId });
      console.log(JSON.stringify(result));
    } catch (error) { console.error(error.message); process.exitCode = 2; }
    finally { store.close(); }
  `;
  return async (actionId: string, mode: 'stage' | 'interrupt' | 'park') => {
    const proc = Bun.spawn([process.execPath, '-e', childCode, inputFile, journal, now, actionId, mode], { stdout: 'pipe', stderr: 'pipe' });
    const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { code, stdout, stderr };
  };
}

test('a new process rolls back an interrupted append and two competing processes leave one receipt', async () => {
  const dir = temp(), journal = join(dir, 'releases.sqlite'), inputFile = join(dir, 'input.json');
  const start = FIXTURE_NOW.genesis;
  PaperReleaseRecords.initialize(journal);
  const fixture = makeFixture(), stage = fixture.stage(fixture.chain.genesis, start, 'concurrent-release', null);
  const child = prepareReleaseWriter(inputFile, journal, start, stage);
  try {
    const interrupted = await child('interrupted-stage', 'interrupt');
    expect(interrupted.code, interrupted.stderr).toBe(17);
    const readEmpty = PaperReleaseRecords.open(journal, { readonly: true });
    try { expect(readEmpty.snapshot()).toMatchObject({ status: 'parked', actionCount: 0 }); }
    finally { readEmpty.close(); }

    const contenders = await Promise.all([child('first-stage', 'stage'), child('second-stage', 'stage')]);
    const won = contenders.find(result => result.code === 0), lost = contenders.find(result => result.code === 2);
    expect(won?.stdout).toContain(stage.manifestSha256);
    expect(lost?.stderr).toContain('journal head changed');
    const reopen = PaperReleaseRecords.open(journal, { readonly: true });
    try { expect(reopen.snapshot()).toMatchObject({ status: 'staged', actionCount: 1, last: JSON.parse(won!.stdout) }); }
    finally { reopen.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test.each(['concurrent', 'stage-first', 'park-first'] as const)('successor stage and park against one receipt: %s', async order => {
  const dir = temp(), journal = join(dir, 'releases.sqlite'), fixture = makeFixture();
  const { genesis, next, now } = fixture.chain;
  try {
    PaperReleaseRecords.initialize(journal);
    const initial = PaperReleaseRecords.open(journal, { clock: () => now.genesis });
    let parent;
    try { parent = initial.stage(fixture.stage(genesis, now.genesis, 'stage-genesis', null)); }
    finally { initial.close(); }
    const successor = fixture.stage(next, now.next, 'stage-successor', parent.sha256, genesis);
    const child = prepareReleaseWriter(join(dir, 'successor.json'), journal, now.next, successor);
    const stage = () => child(successor.actionId, 'stage');
    const park = () => child('park-genesis', 'park');
    const [first, second] = order === 'park-first' ? [park, stage] : [stage, park];
    const results = order === 'concurrent' ? await Promise.all([first(), second()]) : [await first(), await second()];
    const winner = results.find(result => result.code === 0);
    expect(winner, JSON.stringify(results)).toBeDefined();
    expect(results.find(result => result.code === 2)?.stderr).toContain('journal head changed');
    if (order !== 'concurrent') expect(results[0].code).toBe(0);

    const receipt = JSON.parse(winner!.stdout);
    const staged = receipt.receipt.actionId === successor.actionId;
    if (order !== 'concurrent') expect(staged).toBe(order === 'stage-first');
    expect(receipt.receipt).toMatchObject({ sequence: 2, previousReceiptSha256: parent.sha256, authority: policy,
      actionId: staged ? successor.actionId : 'park-genesis', action: staged ? { kind: 'stage', manifestSha256: next.manifestSha256 }
        : { kind: 'park', previousSelection: genesis.manifestSha256 },
      chainHead: staged ? next.manifestSha256 : genesis.manifestSha256, selectedManifestSha256: staged ? next.manifestSha256 : null });
    const retry = await (staged ? stage() : park());
    expect(retry.code, retry.stderr).toBe(0);
    expect(JSON.parse(retry.stdout)).toEqual(receipt);
    const reopened = PaperReleaseRecords.open(journal, { readonly: true });
    try {
      expect(reopened.history().receipts).toEqual([parent, receipt]);
      expect(reopened.snapshot()).toMatchObject({ status: staged ? 'staged' : 'parked', actionCount: 2, last: receipt,
        historicalSignaturesVerified: staged ? 2 : 1, authority: policy });
    } finally { reopened.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('lost parking acknowledgement recovers the committed receipt without parking a later successor', () => {
  const dir = temp(), journal = join(dir, 'release.sqlite'), fixture = makeFixture();
  const { genesis, next, now } = fixture.chain;
  try {
    PaperReleaseRecords.initialize(journal);
    const initial = PaperReleaseRecords.open(journal, { clock: () => now.genesis });
    let staged;
    try { staged = initial.stage(fixture.stage(genesis, now.genesis, 'stage-genesis', null)); }
    finally { initial.close(); }
    const actionId = 'park-genesis';
    const args = ['park-records', journal, actionId, staged.sha256];
    const recordsModule = new URL('../src/paper-release-records.ts', import.meta.url).href;
    const writer = Bun.spawnSync([process.execPath, '-e', `
      import { PaperReleaseRecords } from ${JSON.stringify(recordsModule)};
      const [journal, actionId, expectedReceiptSha256, now] = process.argv.slice(1);
      const store = PaperReleaseRecords.open(journal, { clock: () => now });
      store.park({ actionId, expectedReceiptSha256 });
      process.exit(17);
    `, journal, actionId, staged.sha256, now.genesis]);
    expect(writer.exitCode, writer.stderr.toString()).toBe(17);
    expect(writer.stdout.toString()).toBe('');

    const recovered = PaperReleaseRecords.open(journal, { clock: () => now.next });
    try {
      // Inspect before retry: the receipt must already exist after the writer exited.
      const parked = recovered.snapshot();
      expect(parked).toMatchObject({ status: 'parked', actionCount: 2, authority: policy,
        last: { receipt: { actionId, previousReceiptSha256: staged.sha256, chainHead: genesis.manifestSha256,
          selectedManifestSha256: null, action: { kind: 'park', previousSelection: genesis.manifestSha256 } } } });
      const retry = main(args);
      expect(retry.code, retry.stderr).toBe(0);
      expect(JSON.parse(retry.stdout)).toEqual(parked.last);
      expect(recovered.snapshot()).toEqual(parked);

      const successor = recovered.stage(fixture.stage(next, now.next, 'stage-successor', parked.last!.sha256, genesis));
      expect(main(args)).toEqual(retry);
      expect(recovered.snapshot()).toMatchObject({ status: 'staged', actionCount: 3, authority: policy, last: successor });
      expect(successor.receipt.selectedManifestSha256).toBe(next.manifestSha256);
    } finally { recovered.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('standalone restore preserves parking and rejects a valid older snapshot under the new independent receipt pin', () => {
  const dir = temp(), journal = join(dir, 'live-journal.sqlite'), fixture = makeFixture();
  const now = fixture.chain.now.genesis;
  PaperReleaseRecords.initialize(journal);
  const store = PaperReleaseRecords.open(journal, { clock: () => now });
  try {
    const candidate = fixture.stage(fixture.chain.genesis, now, 'stage-genesis', null);
    const staged = store.stage(candidate);
    const early = sealPaperReleaseSnapshot(journal, join(dir, 'staged-snapshot'), staged.sha256);
    expect(early).toMatchObject({ state: 'staged', actionCount: 1, selectedManifestSha256: candidate.manifestSha256 });
    const parked = store.park({ actionId: 'park-genesis', expectedReceiptSha256: staged.sha256 });
    const later = sealPaperReleaseSnapshot(journal, join(dir, 'parked-snapshot'), parked.sha256);
    expect(later).toMatchObject({ state: 'parked', actionCount: 2, selectedManifestSha256: null, chainHead: candidate.manifestSha256 });
    expect(inspectPaperReleaseSnapshot(early.snapshot, early.snapshotSha256, staged.sha256).state).toBe('staged');
    const reject = join(dir, 'refused');
    expect(() => rehearsePaperReleaseRestore(early.snapshot, reject, early.snapshotSha256, parked.sha256)).toThrow('journal head differs');
    expect(() => rehearsePaperReleaseRestore(later.snapshot, reject, early.snapshotSha256, parked.sha256)).toThrow('independently retained digest');
    expect(() => sealPaperReleaseSnapshot(journal, reject, staged.sha256)).toThrow('journal head differs');
    expect(existsSync(reject)).toBe(false);
    expect(() => sealPaperReleaseSnapshot(journal, join(dir, 'parked-snapshot'), parked.sha256)).toThrow('EEXIST');
    const restored = rehearsePaperReleaseRestore(later.snapshot, join(dir, 'restored'), later.snapshotSha256, parked.sha256);
    expect(restored).toMatchObject({ state: 'parked', actionCount: 2, selectedManifestSha256: null, restoredJournalVerified: true,
      latestReceiptSha256: parked.sha256, authority: policy, independentHostVerified: false });
    const independent = PaperReleaseRecords.open(restored.restored, { readonly: true, clock: () => now });
    try { expect(() => independent.reviewSelected(parked.sha256, candidate.manifestSha256, candidate.evidence, candidate.keys)).toThrow('parked'); }
    finally { independent.close(); }
    writeFileSync(`${later.snapshot}-wal`, 'unsealed writer state', { flag: 'wx' });
    expect(() => inspectPaperReleaseSnapshot(later.snapshot, later.snapshotSha256, parked.sha256)).toThrow('journal sidecars');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('remote journal recovery rejects an authentic earlier snapshot under the latest receipt and preserves the parked slot', () => {
  const dir = temp(), journal = join(dir, 'release.sqlite'), fixture = makeFixture();
  const now = fixture.chain.now.genesis, remote = 'operator:protected/releases';
  PaperReleaseRecords.initialize(journal);
  const store = PaperReleaseRecords.open(journal, { clock: () => now });
  try {
    const staged = store.stage(fixture.stage(fixture.chain.genesis, now, 'stage-release', null));
    const older = sealPaperReleaseSnapshot(journal, join(dir, 'early'), staged.sha256);
    const parked = store.park({ actionId: 'park-release', expectedReceiptSha256: staged.sha256 });
    const latest = sealPaperReleaseSnapshot(journal, join(dir, 'latest'), parked.sha256);
    let requested = older, pulled = '';
    const transfer: RcloneCommand = (_command, args) => {
      if (args[0] === 'listremotes') return JSON.stringify([{ name: 'operator', type: 'azureblob' }]);
      expect(args[1]).toBe(`${remote}/${requested.snapshotSha256}`);
      if (args[0] === 'lsjson') return JSON.stringify({ IsDir: false, Size: requested.snapshotBytes });
      pulled = args[2];
      copyFileSync(requested.snapshot, pulled);
      return '';
    };
    const target = join(dir, 'recovery');
    const recover = () => rehearseRemotePaperReleaseRestore(remote, target, requested.snapshotSha256, requested.snapshotBytes, parked.sha256, transfer);
    expect(recover).toThrow('journal head differs');
    expect(existsSync(target)).toBe(false);
    expect(existsSync(pulled)).toBe(false);
    requested = latest;
    const result = recover();
    expect(result).toMatchObject({ state: 'parked', latestReceiptSha256: parked.sha256, historicalSignaturesVerified: 1,
      restoredJournalVerified: true, remoteReadback: { readbackVerified: true }, authority: policy });
    expect(result.restored).toBe(join(target, 'paper-release-records.sqlite'));
    expect(existsSync(pulled)).toBe(false);
    expect(recover).toThrow('new unique directory');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
