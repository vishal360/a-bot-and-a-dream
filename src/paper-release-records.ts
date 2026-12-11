/** Durable, read-only-to-execution paper release selection and parking journal. */
import { Database } from 'bun:sqlite';
import { closeSync, lstatSync, openSync } from 'node:fs';
import { canonicalBytes, canonicalJson, isIso, limitsDigest, parseManifestBytes, RELEASE_POLICY, sha256Hex,
  strictJsonParse, type VerifyInput } from './paper-release-manifest';
import { ED25519_PUBLIC_KEY_BYTES, ED25519_SIGNATURE_BYTES, MAX_APPROVAL_BYTES,
  verifyPaperOperatorApproval, verifyRecordedPaperOperatorApproval } from './paper-release-approval';
import { MAX_OPERATOR_KEYS_BYTES, type PaperOperatorIdentity, type PaperOperatorKeys } from './paper-release-operator-keys';
import { assertSafePath } from './path-safety';

const applicationId = 0x414c4750;
const layout = 'SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name';
const schema = `CREATE TABLE paper_release_decisions (
  sequence INTEGER PRIMARY KEY CHECK(sequence > 0), sha TEXT NOT NULL UNIQUE, request_sha TEXT NOT NULL UNIQUE,
  parent_sha TEXT REFERENCES paper_release_decisions(sha), action_id TEXT NOT NULL UNIQUE, body TEXT NOT NULL,
  manifest BLOB, approval BLOB, operator_key BLOB, signature BLOB
) STRICT;
CREATE TRIGGER release_decisions_no_change BEFORE UPDATE ON paper_release_decisions BEGIN SELECT RAISE(ABORT, 'release journal is append-only'); END;
CREATE TRIGGER release_decisions_no_delete BEFORE DELETE ON paper_release_decisions BEGIN SELECT RAISE(ABORT, 'release journal is append-only'); END;`;
const SHA = /^[a-f0-9]{64}$/;
const ID = /^[a-z0-9][a-z0-9-]{1,63}$/;
const MAX_RECORDS = 2048;
const MAX_RECEIPT_BYTES = 8192;
const noAuthority = { releaseApproved: false, paperActivation: false, liveExecution: false, orderControl: false } as const;
type Proof = Parameters<typeof verifyPaperOperatorApproval>[2];
type Evidence = VerifyInput['evidence'];
type Pin = string | null;
type Stage = { kind: 'stage'; releaseId: string; manifestSha256: string; limitsSha256: string; approvalSha256: string;
  signatureSha256: string; enrollmentSha256: string; identity: PaperOperatorIdentity; expiresAt: string };
type Park = { kind: 'park'; previousSelection: string; reason: 'operator-park' };
type Action = Stage | Park;
type Receipt = { schema: 'algory-paper-release-record-v1'; actionId: string; recordedAt: string; sequence: number; previousReceiptSha256: Pin;
  chainHead: Pin; selectedManifestSha256: Pin; action: Action; authority: typeof noAuthority };
type Row = { sequence: number; sha: string; request_sha: string; parent_sha: Pin; action_id: string; body: string | null; has_material: number };
type Stored = { manifest: Uint8Array; approval: Uint8Array; operator_key: Uint8Array; signature: Uint8Array };
type Selected = { sha256: string; receipt: Receipt };
type Request = { actionId: string; expectedReceiptSha256: Pin };
type StageRequest = Request & PaperOperatorIdentity & Proof & { manifestBytes: Uint8Array; manifestSha256: string; evidence: Evidence; keys: PaperOperatorKeys };

let knownLayout: string | undefined;
const requestDigest = (action: Pick<Stage, 'kind' | 'manifestSha256' | 'identity' | 'approvalSha256' | 'signatureSha256' | 'enrollmentSha256'> | Pick<Park, 'kind'>,
  previousReceiptSha256: Pin) => sha256Hex(canonicalBytes({ ...action, previousReceiptSha256 }));
function identify(db: Database) {
  if (!knownLayout) {
    const reference = new Database(':memory:');
    try { reference.exec(schema); knownLayout = JSON.stringify(reference.query(layout).all()); }
    finally { reference.close(); }
  }
  if (db.query('PRAGMA application_id').values()[0]?.[0] !== applicationId ||
      db.query('PRAGMA user_version').values()[0]?.[0] !== 1 || JSON.stringify(db.query(layout).all()) !== knownLayout) {
    throw new Error('Not an intact paper release journal');
  }
}

export class PaperReleaseRecords {
  private constructor(private db: Database, private clock: () => string) {}

  static initialize(path: string) {
    const file = assertSafePath(path);
    closeSync(openSync(file, 'wx', 0o600));
    const db = new Database(file, { strict: true });
    try {
      db.exec('PRAGMA synchronous=FULL');
      db.transaction(() => db.exec(`${schema} PRAGMA application_id=${applicationId}; PRAGMA user_version=1;`)).immediate();
      identify(db);
    } finally { db.close(); }
  }

  static open(path: string, options: { readonly?: boolean; clock?: () => string } = {}) {
    const file = assertSafePath(path), info = lstatSync(file);
    if (!info.isFile() || info.nlink !== 1) throw new Error('An ordinary paper release journal file is required');
    const db = new Database(file, { strict: true, readonly: options.readonly ?? false });
    try {
      db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON');
      identify(db);
      if (!options.readonly) db.exec('PRAGMA synchronous=FULL');
      return new PaperReleaseRecords(db, options.clock ?? (() => new Date().toISOString()));
    } catch (error) { db.close(); throw error; }
  }

  close() { this.db.close(); }

  private verifyHistory() {
    const rows = this.db.query<Row, []>(`SELECT sequence,sha,request_sha,parent_sha,action_id,
      CASE WHEN length(CAST(body AS BLOB)) <= ${MAX_RECEIPT_BYTES} THEN body END AS body,
      (manifest IS NOT NULL OR approval IS NOT NULL OR operator_key IS NOT NULL OR signature IS NOT NULL) AS has_material
      FROM paper_release_decisions ORDER BY sequence LIMIT ${MAX_RECORDS + 1}`).all();
    if (rows.length > MAX_RECORDS) throw new Error('Paper release journal exceeds its record limit');
    const history: Selected[] = [];
    let previousReleaseId: string | null = null, previousSequence = 0;
    for (const row of rows) {
      const prior = history.at(-1), last = prior?.receipt;
      if (row.body === null) throw new Error('Paper release journal receipt exceeds its byte limit');
      const record = strictJsonParse(Buffer.from(row.body)) as Receipt;
      if (!record || record.schema !== 'algory-paper-release-record-v1' || canonicalJson(record) !== row.body || sha256Hex(row.body) !== row.sha ||
          record.sequence !== history.length + 1 || row.sequence !== record.sequence || row.action_id !== record.actionId || !ID.test(record.actionId) ||
          !isIso(record.recordedAt) || (last && record.recordedAt < last.recordedAt) || row.parent_sha !== record.previousReceiptSha256 ||
          record.previousReceiptSha256 !== (prior?.sha256 ?? null) || canonicalJson(record.authority) !== canonicalJson(noAuthority) ||
          Object.keys(record).length !== 9) throw new Error('Paper release journal receipt or chain differs');
      const { action } = record;
      if (action.kind === 'stage') {
        const bytes = this.material(row.action_id);
        const { manifest, sha256 } = parseManifestBytes(bytes.manifest);
        const expectedPrevious = last?.chainHead ?? null;
        const { kind, manifestSha256, identity, approvalSha256, signatureSha256, enrollmentSha256 } = action;
        if (!manifest || Object.keys(action).length !== 9 || Object.keys(identity ?? {}).length !== 2 ||
            manifest.purpose !== 'candidate' || sha256 !== record.chainHead || record.selectedManifestSha256 !== record.chainHead ||
            (manifest.previous?.manifestSha256 ?? null) !== expectedPrevious || manifestSha256 !== sha256 || action.releaseId !== manifest.releaseId ||
            limitsDigest(manifest.limits) !== action.limitsSha256 || !isIso(action.expiresAt) || action.expiresAt <= record.recordedAt ||
            action.expiresAt > manifest.validity.expiresAt || !SHA.test(enrollmentSha256) ||
            row.request_sha !== requestDigest({ kind, manifestSha256, identity, approvalSha256, signatureSha256, enrollmentSha256 }, row.parent_sha) ||
            bytes.approval.byteLength > MAX_APPROVAL_BYTES || bytes.signature.byteLength !== ED25519_SIGNATURE_BYTES || bytes.operator_key.byteLength !== ED25519_PUBLIC_KEY_BYTES ||
            sha256Hex(bytes.approval) !== action.approvalSha256 || sha256Hex(bytes.signature) !== action.signatureSha256 ||
            sha256Hex(bytes.operator_key) !== action.identity.publicKeySha256) throw new Error('Paper release journal material differs');
        if (manifest.sequence !== previousSequence + 1 ||
            (previousReleaseId !== null && (manifest.previous?.sequence !== previousSequence ||
              manifest.previous?.releaseId !== previousReleaseId || manifest.releaseId === previousReleaseId))) {
          throw new Error('Paper release journal manifest sequence or predecessor differs');
        }
        verifyRecordedPaperOperatorApproval(manifest, identity, { approvalBytes: bytes.approval, publicKeyDer: bytes.operator_key,
          signature: bytes.signature }, { manifestSha256, expectedChainHead: expectedPrevious, recordedAt: record.recordedAt, expiresAt: action.expiresAt });
        previousReleaseId = manifest.releaseId;
        previousSequence = manifest.sequence;
      } else if (action.kind !== 'park' || action.reason !== 'operator-park' || !last?.selectedManifestSha256 ||
          Object.keys(action).length !== 3 || row.has_material !== 0 ||
          action.previousSelection !== last.selectedManifestSha256 || record.chainHead !== last.chainHead || record.selectedManifestSha256 !== null ||
          row.request_sha !== requestDigest({ kind: 'park' }, row.parent_sha)) {
        throw new Error('Paper release journal has an invalid parking transition');
      }
      history.push({ sha256: row.sha, receipt: record });
    }
    return history;
  }

  private material(actionId: string) {
    const bytes = this.db.query<Stored, [string]>(`SELECT manifest,approval,operator_key,signature
      FROM paper_release_decisions WHERE action_id=? AND length(manifest) BETWEEN 1 AND ${RELEASE_POLICY.maxManifestBytes}
      AND length(approval) BETWEEN 1 AND ${MAX_APPROVAL_BYTES} AND length(operator_key)=${ED25519_PUBLIC_KEY_BYTES}
      AND length(signature)=${ED25519_SIGNATURE_BYTES}`).get(actionId);
    if (!bytes?.manifest || !bytes.approval || !bytes.operator_key || !bytes.signature) throw new Error('Missing recorded operator approval material');
    return bytes;
  }

  private append(request: Request, requestSha: string, form: (history: Selected[], now: string) => {
    action: Action; chainHead: Pin; selectedManifestSha256: Pin; material?: Proof & { manifest: Uint8Array };
  }) {
    if (!ID.test(request.actionId) || (request.expectedReceiptSha256 !== null && !SHA.test(request.expectedReceiptSha256))) throw new Error('Invalid paper release action identity');
    return this.db.transaction(() => {
      identify(this.db);
      const history = this.verifyHistory();
      const old = this.db.query<{ request_sha: string }, [string]>('SELECT request_sha FROM paper_release_decisions WHERE action_id=?').get(request.actionId);
      if (old) {
        if (old.request_sha !== requestSha) throw new Error('Paper release action ID was already used for different material');
        return history.find(row => row.receipt.actionId === request.actionId)!;
      }
      if (history.length >= MAX_RECORDS) throw new Error('Paper release journal is full');
      const prior = history.at(-1), parent = prior?.sha256 ?? null, now = this.clock();
      if (parent !== request.expectedReceiptSha256) throw new Error('Paper release journal head changed');
      if (!isIso(now) || (prior && now < prior.receipt.recordedAt)) throw new Error('Paper release journal clock regressed');
      const { action, chainHead, selectedManifestSha256, material } = form(history, now);
      const receipt: Receipt = { schema: 'algory-paper-release-record-v1', sequence: history.length + 1, previousReceiptSha256: parent,
        actionId: request.actionId, recordedAt: now, chainHead, selectedManifestSha256, action, authority: noAuthority };
      const body = canonicalJson(receipt), sha256 = sha256Hex(body);
      this.db.query('INSERT INTO paper_release_decisions VALUES (?,?,?,?,?,?,?,?,?,?)').run(receipt.sequence, sha256, requestSha, parent,
        request.actionId, body, material?.manifest ?? null, material?.approvalBytes ?? null, material?.publicKeyDer ?? null, material?.signature ?? null);
      return { sha256, receipt: strictJsonParse(Buffer.from(body)) as Receipt };
    }).immediate();
  }

  stage(input: StageRequest) {
    const { manifestBytes, manifestSha256, operatorId, publicKeySha256, approvalBytes, publicKeyDer, signature, keys, evidence } = input;
    if (manifestBytes.byteLength > RELEASE_POLICY.maxManifestBytes || approvalBytes.byteLength > MAX_APPROVAL_BYTES ||
        signature.byteLength !== ED25519_SIGNATURE_BYTES || publicKeyDer.byteLength !== ED25519_PUBLIC_KEY_BYTES || keys.bytes.byteLength > MAX_OPERATOR_KEYS_BYTES ||
        !SHA.test(manifestSha256) || sha256Hex(manifestBytes) !== manifestSha256 || sha256Hex(publicKeyDer) !== publicKeySha256 ||
        sha256Hex(keys.bytes) !== keys.expectedSha256) throw new Error('Paper release staging input differs from its pin');
    const identity = { operatorId, publicKeySha256 }, requestSha = requestDigest({ kind: 'stage', manifestSha256, identity,
      approvalSha256: sha256Hex(approvalBytes), signatureSha256: sha256Hex(signature), enrollmentSha256: keys.expectedSha256 }, input.expectedReceiptSha256);
    return this.append(input, requestSha, (history, now) => {
      const head = history.at(-1)?.receipt.chainHead ?? null;
      const previous = history.find(row => row.receipt.action.kind === 'stage' && row.receipt.chainHead === head);
      const check = verifyPaperOperatorApproval({ manifestBytes, expectedManifestSha256: manifestSha256, now, evidence,
        expectedChainHead: head, previousManifestBytes: previous ? this.material(previous.receipt.actionId).manifest : null }, identity, input, keys);
      const { manifest } = parseManifestBytes(manifestBytes);
      if (!manifest || !check.enrollment) throw new Error('Paper release has no authenticated current enrollment');
      return { chainHead: manifestSha256, selectedManifestSha256: manifestSha256,
        material: { manifest: manifestBytes, approvalBytes, publicKeyDer, signature },
        action: { kind: 'stage', manifestSha256, releaseId: manifest.releaseId, limitsSha256: limitsDigest(manifest.limits),
          approvalSha256: check.approvalSha256, signatureSha256: sha256Hex(signature), enrollmentSha256: check.enrollment.enrollmentSha256,
          identity, expiresAt: check.expiresAt } };
    });
  }

  park(input: Request) {
    const requestSha = requestDigest({ kind: 'park' }, input.expectedReceiptSha256);
    return this.append(input, requestSha, history => {
      const prior = history.at(-1)?.receipt;
      if (!prior?.selectedManifestSha256) throw new Error('Paper release slot is already parked');
      return { action: { kind: 'park', previousSelection: prior.selectedManifestSha256, reason: 'operator-park' },
        chainHead: prior.chainHead, selectedManifestSha256: null };
    });
  }

  snapshot() {
    return this.db.transaction(() => {
      identify(this.db);
      const history = this.verifyHistory();
      return { status: history.at(-1)?.receipt.selectedManifestSha256 ? 'staged' : 'parked', last: history.at(-1) ?? null,
        actionCount: history.length, historicalSignaturesVerified: history.filter(({ receipt }) => receipt.action.kind === 'stage').length, authority: noAuthority } as const;
    })();
  }

  history() {
    return this.db.transaction(() => {
      identify(this.db);
      return { receipts: this.verifyHistory(), authority: noAuthority };
    })();
  }

  reviewSelected(expectedReceiptSha256: string, expectedManifestSha256: string, evidence: Evidence, keys: PaperOperatorKeys) {
    return this.db.transaction(() => {
      identify(this.db);
      const history = this.verifyHistory(), latest = history.at(-1);
      if (!SHA.test(expectedReceiptSha256) || latest?.sha256 !== expectedReceiptSha256) throw new Error('Paper release journal head differs from the independent receipt');
      const selected = latest?.receipt.action;
      if (!latest || !selected || selected.kind !== 'stage') throw new Error('Paper release slot is parked');
      if (selected.manifestSha256 !== expectedManifestSha256) throw new Error('Selected paper release differs from the requested evidence');
      const bytes = this.material(latest.receipt.actionId), { manifest } = parseManifestBytes(bytes.manifest);
      const head = manifest?.previous?.manifestSha256 ?? null;
      const previous = history.find(row => row.receipt.action.kind === 'stage' && row.receipt.chainHead === head);
      const now = this.clock();
      if (!isIso(now) || now < latest.receipt.recordedAt) throw new Error('Paper release review clock regressed');
      const check = verifyPaperOperatorApproval({ manifestBytes: bytes.manifest, expectedManifestSha256: selected.manifestSha256,
        expectedChainHead: head, previousManifestBytes: previous ? this.material(previous.receipt.actionId).manifest : null, now, evidence }, selected.identity,
        { approvalBytes: bytes.approval, publicKeyDer: bytes.operator_key, signature: bytes.signature }, keys);
      return { status: 'signed-record-current' as const, recordedReceiptSha256: latest.sha256, check, authority: noAuthority };
    })();
  }
}
