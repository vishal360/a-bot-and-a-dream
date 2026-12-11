import { mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { writeFlushedFile } from '../src/backup-verification';
import { lighterHosts } from '../src/lighter';
import { fundingPayment } from '../src/paper-ledger';
import { units } from '../src/paper-math';
import { sha256Hex, strictJsonParse } from '../src/paper-release-manifest';
import { assertSafePath } from '../src/path-safety';
import { FUNDING_HOUR_SECONDS as HOUR } from '../src/replay-funding';
import { compareFundingEvidence, positionFundingRows, publicFundingRows, type PositionFundingRow } from './lighter-funding-evidence';
import { readFundingArtifact, readPublicFundingBundle } from './read-lighter-funding-bundle';

const SCHEMA = 'algory-lighter-btc-account-funding-v1';
const MARKET = { marketId: 1, symbol: 'BTC' } as const;
const LIMIT = 50;
const MAX_PAGES = 16;
const PAGE_BYTES = 128 * 1024;
const MANIFEST_BYTES = 16 * 1024;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DIGEST = /^[a-f0-9]{64}$/;
const seconds = (iso: string) => typeof iso === 'string' && ISO.test(iso) &&
  Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString() === iso ? Date.parse(iso) / 1000 : NaN;
const noQualification = {
  accountSettlementVerified: false, boundaryOrderingVerified: false, roundingVerified: false,
  finalityVerified: false, ordersAuthorized: false,
} as const;

export type BtcAccountFundingRequest = { accountIndex: number; from: number; to: number };

function scope(request: BtcAccountFundingRequest, startedAt: string): BtcAccountFundingRequest {
  const { accountIndex, from, to } = request ?? {};
  const start = seconds(startedAt);
  if (!Number.isFinite(start) || !Number.isSafeInteger(accountIndex) || accountIndex < 0 ||
      !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < HOUR ||
      from % HOUR || to % HOUR || to < from || to - from > 30 * 86400 || to > start - HOUR) {
    throw new Error('Expected a bounded BTC account funding window of mature UTC hours');
  }
  return { accountIndex, from, to };
}

function pageName(index: number) {
  return `position-funding-${String(index + 1).padStart(2, '0')}.json`;
}

/** Reconstructs the requested cursor chain and the sealed inventory during capture and offline review. */
class FundingPages {
  readonly pages: { file: string; sha256: string; bytes: number; cursorSha256: string | null; nextCursorSha256: string | null }[] = [];
  readonly rows = new Map<number, PositionFundingRow>();
  private readonly ids = new Set<number>();
  private readonly cursors = new Set<string>();
  cursor = '';

  constructor(readonly request: BtcAccountFundingRequest, readonly startedAt: string) {}

  add(bytes: Buffer, token?: string) {
    if (this.pages.length >= MAX_PAGES || (this.pages.length && !this.cursor)) throw new Error('Unexpected account funding page');
    if (!bytes.length || bytes.length > PAGE_BYTES) throw new Error('Account funding page exceeds its byte bound');
    let body: { next_cursor?: string | null } | null;
    try {
      body = strictJsonParse(bytes) as typeof body;
    } catch {
      throw new Error('Invalid JSON in account funding response');
    }
    if (token && (bytes.includes(token) || JSON.stringify(body).includes(token))) {
      throw new Error('Account funding response echoed its authorization token');
    }
    // Some SDK representations allow a null terminal cursor. Keep the raw capture
    // unchanged, and adapt the in-memory response only for diagnostic analysis.
    const rows = positionFundingRows(body?.next_cursor === null ? { ...body, next_cursor: undefined } : body, [MARKET.marketId]);
    const next = body?.next_cursor ?? '';
    if (rows.length > LIMIT || (next && (!rows.length || !/^[\x21-\x7e]{1,2048}$/.test(next) || this.cursors.has(next)))) {
      throw new Error('Invalid or repeated account funding cursor');
    }
    for (const row of rows) {
      if (row.timestamp < this.request.from - HOUR || row.timestamp > this.request.to + HOUR ||
          this.rows.has(row.timestamp) || this.ids.has(row.funding_id)) throw new Error('Account funding pages overlap or escape their requested hours');
      this.rows.set(row.timestamp, row);
      this.ids.add(row.funding_id);
    }
    const file = pageName(this.pages.length);
    this.pages.push({
      file, sha256: sha256Hex(bytes), bytes: bytes.length,
      cursorSha256: this.cursor ? sha256Hex(this.cursor) : null, nextCursorSha256: next ? sha256Hex(next) : null,
    });
    if (next) this.cursors.add(next);
    this.cursor = next;
    return file;
  }

  finish(observedAt: string) {
    const duration = seconds(observedAt) - seconds(this.startedAt);
    if (!this.pages.length || this.cursor) throw new Error('Account funding cursor chain is incomplete');
    if (!Number.isFinite(duration) || duration < 0 || duration > 600) throw new Error('Invalid account funding observation interval');
    const { from, to } = this.request;
    const rows = [...this.rows.values()].filter(row => row.timestamp >= from && row.timestamp <= to)
      .sort((a, b) => a.timestamp - b.timestamp);
    const manifest = {
      schema: SCHEMA, market: MARKET, request: this.request, startedAt: this.startedAt, observedAt,
      requestAuthorization: 'authorization-header', pages: this.pages, accountRows: rows.length,
      ...noQualification,
    };
    const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    return { manifest, manifestBytes, manifestSha256: sha256Hex(manifestBytes), rows };
  }
}

async function fetchPage(request: BtcAccountFundingRequest, cursor: string, token: string, transport: typeof fetch) {
  const url = new URL('/api/v1/positionFunding', lighterHosts.mainnet);
  url.search = new URLSearchParams({
    account_index: String(request.accountIndex), limit: String(LIMIT), side: 'all', market_ids: String(MARKET.marketId),
    start_timestamp: String(request.from - HOUR), end_timestamp: String(request.to + HOUR),
  }).toString();
  if (cursor) url.searchParams.set('cursor', cursor);
  let response: Response;
  try {
    response = await transport(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: { accept: 'application/json', authorization: token } });
  } catch {
    throw new Error('Account funding HTTPS request failed');
  }
  if (response.status !== 200 || response.redirected) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`Account funding endpoint returned an unsuccessful response (HTTP ${response.status})`);
  }
  if (!response.body || Number(response.headers.get('content-length')) > PAGE_BYTES) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('Account funding response is absent or too large');
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > PAGE_BYTES) throw new Error('Account funding response exceeded its byte bound');
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    throw new Error('Account funding response stream failed or exceeded its byte bound');
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, length);
}

export async function collectAccountFunding(
  directory: string, request: BtcAccountFundingRequest, authority: { authorizeAccountRead: boolean; token?: string },
  transport: typeof fetch = fetch, now = () => new Date().toISOString(),
) {
  const { authorizeAccountRead, token } = authority;
  if (authorizeAccountRead !== true || typeof token !== 'string' || !/^[\x21-\x7e]{16,4096}$/.test(token)) {
    throw new Error('Explicit account-read authorization and a read-only token in the environment are required');
  }
  const startedAt = now();
  const capture = new FundingPages(scope(request, startedAt), startedAt);
  const root = assertSafePath(directory);
  mkdirSync(root, { mode: 0o700 });
  do {
    const bytes = await fetchPage(capture.request, capture.cursor, token, transport);
    const file = capture.add(bytes, token);
    writeFlushedFile(assertSafePath(join(root, file), root), bytes);
  } while (capture.cursor && capture.pages.length < MAX_PAGES);
  const result = capture.finish(now());
  const pending = join(root, 'manifest.pending');
  writeFlushedFile(assertSafePath(pending, root), result.manifestBytes);
  renameSync(pending, join(root, 'manifest.json'));
  return result;
}

type Pin = { directory: string; sha256: string };

export function readAccountFunding({ directory, sha256 }: Pin) {
  if (!DIGEST.test(sha256)) throw new Error('A pinned account funding manifest SHA-256 is required');
  const root = assertSafePath(directory);
  const raw = readFundingArtifact(root, 'manifest.json', MANIFEST_BYTES);
  if (sha256Hex(raw) !== sha256) throw new Error('Account funding manifest differs from the pinned digest');
  const m = strictJsonParse(raw) as {
    schema?: string; request: BtcAccountFundingRequest; startedAt: string; observedAt: string; pages?: unknown[];
  } | null;
  if (m?.schema !== SCHEMA || !Array.isArray(m.pages) || !m.pages.length || m.pages.length > MAX_PAGES) {
    throw new Error('Invalid account funding manifest');
  }
  const capture = new FundingPages(scope(m.request, m.startedAt), m.startedAt);
  for (let i = 0; i < m.pages.length; i++) capture.add(readFundingArtifact(root, pageName(i), PAGE_BYTES));
  const result = capture.finish(m.observedAt);
  if (!result.manifestBytes.equals(raw)) throw new Error('Account funding pages do not reproduce their pinned manifest');
  return result;
}

function sameFundingRow(first: PositionFundingRow, second: PositionFundingRow) {
  if (first.funding_id !== second.funding_id || first.position_side !== second.position_side) return false;
  return (['change', 'discount', 'rate', 'position_size'] as const).every(field => {
    // Both strings have already passed the shared bounded decimal parser.
    const normalize = (value: string) => {
      const [whole, fraction = ''] = value.split('.');
      return BigInt(whole + fraction) * 10n ** BigInt(18 - fraction.length);
    };
    return normalize(first[field]) === normalize(second[field]);
  });
}

function exactCashFlow(row: PositionFundingRow, pub: ReturnType<typeof publicFundingRows>[number]) {
  try {
    const change = row.change.startsWith('-') ? -units(row.change.slice(1), 6) : units(row.change, 6);
    const quantity = (row.position_side === 'long' ? 1n : -1n) * units(row.position_size, 8);
    return fundingPayment(quantity, pub.value, pub.direction) === change ? 'exact' : 'mismatch';
  } catch {
    return 'unsupported-precision';
  }
}

export function assessAccountFunding(firstPin: Pin, secondPin: Pin, publicPin: Pin) {
  const first = readAccountFunding(firstPin);
  const second = readAccountFunding(secondPin);
  const { accountIndex, from, to } = first.manifest.request;
  const other = second.manifest.request;
  if (accountIndex !== other.accountIndex || from !== other.from || to !== other.to ||
      seconds(second.manifest.startedAt) - seconds(first.manifest.observedAt) < HOUR) {
    throw new Error('Repeat capture requires the same account and hours with at least one hour between observations');
  }
  const pub = readPublicFundingBundle(publicPin.directory, publicPin.sha256);
  const request = pub.manifest.request;
  if (request.marketId !== MARKET.marketId || request.symbol !== MARKET.symbol || request.from > from || request.to < to) {
    throw new Error('Pinned public funding does not cover the BTC comparison hours');
  }
  const publicRows = publicFundingRows(strictJsonParse(pub.responseBytes)).filter(row => row.timestamp >= from && row.timestamp <= to);
  const publicHours = new Map(publicRows.map(row => [row.timestamp, row]));
  const before = new Map(first.rows.map(row => [row.timestamp, row]));
  const after = new Map(second.rows.map(row => [row.timestamp, row]));
  const candidates = compareFundingEvidence(second.rows, new Map([[MARKET.marketId, publicRows]]));
  const byHour = new Map(candidates.map(candidate => [candidate.timestamp, candidate.status]));
  const coverage = { noAccountRow: 0, stable: 0, added: 0, removed: 0, changed: 0 };
  const arithmetic = { exact: 0, mismatch: 0, unsupportedPrecision: 0, discountUnmodeled: 0, inconsistent: 0 };
  for (let hour = from; hour <= to; hour += HOUR) {
    const pubRow = publicHours.get(hour);
    if (!pubRow) throw new Error('Missing hour in pinned public funding history');
    const old = before.get(hour);
    const current = after.get(hour);
    if (!old && !current) coverage.noAccountRow++;
    else if (!old) coverage.added++;
    else if (!current) coverage.removed++;
    else if (!sameFundingRow(old, current)) coverage.changed++;
    else {
      coverage.stable++;
      const status = byHour.get(hour);
      if (status === 'discount-unmodeled') arithmetic.discountUnmodeled++;
      else if (status !== 'candidate-consistent') arithmetic.inconsistent++;
      else {
        const exact = exactCashFlow(current, pubRow);
        if (exact === 'unsupported-precision') arithmetic.unsupportedPrecision++;
        else arithmetic[exact]++;
      }
    }
  }
  return {
    schema: 'algory-lighter-btc-account-funding-assessment-v1', market: MARKET, from, to,
    firstManifestSha256: first.manifestSha256, secondManifestSha256: second.manifestSha256,
    publicManifestSha256: pub.manifestSha256, coverage, arithmetic, ...noQualification,
  } as const;
}
