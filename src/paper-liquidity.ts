/** Cumulative consumption stays intact. A release is a separately replayable watermark. */
import type { Store } from './store';
import { units } from './paper-math';
import { clearedByOppositeQuote } from './book-liquidity';

type Side = 'buy' | 'sell';
type Release = { key: string; through_fill: number; consumed: string; observation_id: string; observation_sha256: string };
type Contribution = { rowid: number; through: bigint; newerThanMs: number; symbol: string; priceDecimals: number };
type DepthEvidence = { id?: string; time?: string; receivedAt?: string | null; publicationTimeMs?: number | null; source?: string; epoch?: string; nonce?: number | null;
  market?: { market_id: number; symbol: string; supported_price_decimals: number };
  bids?: { price: number }[]; asks?: { price: number }[] };
const sha = (payload: string) => new Bun.CryptoHasher('sha256').update(payload).digest('hex');
const rowKeys = /^(\d+):(buy|sell):(\d+(?:\.\d+)?(?:e-\d+)?)$/;

export function initPaperLiquidityReleases(store: Store) {
  store.db.exec(`CREATE TABLE IF NOT EXISTS paper_liquidity_releases (
    id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, through_fill INTEGER NOT NULL,
    consumed TEXT NOT NULL, observation_id TEXT NOT NULL, observation_sha256 TEXT NOT NULL, UNIQUE(key,through_fill)
  ); CREATE INDEX IF NOT EXISTS paper_liquidity_release_key ON paper_liquidity_releases(key,id);
  CREATE TRIGGER IF NOT EXISTS paper_liquidity_release_no_update BEFORE UPDATE ON paper_liquidity_releases
    BEGIN SELECT RAISE(ABORT, 'Paper liquidity release evidence is immutable'); END;
  CREATE TRIGGER IF NOT EXISTS paper_liquidity_release_no_delete BEFORE DELETE ON paper_liquidity_releases
    BEGIN SELECT RAISE(ABORT, 'Paper liquidity release evidence is immutable'); END`);
}

export function paperBookPublication(observation: DepthEvidence) {
  const received = Date.parse(observation.receivedAt ?? '');
  const published = observation.publicationTimeMs;
  if (observation.source !== 'lighter-mainnet-ws' || !observation.epoch ||
      !Number.isSafeInteger(observation.nonce) || observation.nonce! < 0 || !Number.isSafeInteger(published) ||
      !Number.isFinite(received) || published! <= 0 || published! > received || received - published! > 5000) return null;
  return published!;
}

function parsedKey(key: string) {
  const parts = rowKeys.exec(key);
  if (!parts) throw new Error('Invalid paper liquidity key');
  return { marketId: Number(parts[1]), side: parts[2] as Side, price: parts[3] };
}

function provesClearance(key: string, observation: DepthEvidence) {
  const { marketId, side, price } = parsedKey(key), market = observation.market;
  if (market?.market_id !== marketId || paperBookPublication(observation) === null || !observation.bids?.length || !observation.asks?.length) return false;
  const precision = market.supported_price_decimals;
  return clearedByOppositeQuote(side, units(price, precision), units(observation.bids[0].price, precision), units(observation.asks[0].price, precision));
}

function deriveContributions(store: Store, keys: Set<string>) {
  const rows = store.db.query(`
    SELECT f.rowid, o.payload AS orderPayload, q.payload AS quotePayload
    FROM fills f JOIN paper_orders o ON o.id=f.id
    JOIN paper_observations q ON q.id=json_extract(o.payload,'$.observationId')
    WHERE f.account='paper-mainnet' ORDER BY f.rowid
  `).all() as { rowid: number; orderPayload: string; quotePayload: string }[];
  const timeline = new Map<string, Contribution[]>();
  for (const row of rows) {
    const order = JSON.parse(row.orderPayload), observation = JSON.parse(row.quotePayload) as DepthEvidence, market = observation.market;
    if (!market || !Array.isArray(order.executions)) continue;
    for (const leg of order.executions) {
      const key = `${market.market_id}:${order.side}:${leg.price}`;
      if (!keys.has(key)) continue;
      const history = timeline.get(key) ?? [];
      const last = history.at(-1), atoms = units(leg.quantity, 8);
      const time = Date.parse(observation.receivedAt ?? observation.time ?? '');
      history.push({ rowid: row.rowid, through: (last?.through ?? 0n) + atoms,
        newerThanMs: Math.max(last?.newerThanMs ?? 0, time), symbol: market.symbol, priceDecimals: market.supported_price_decimals });
      timeline.set(key, history);
    }
  }
  return timeline;
}

function latestRelease(store: Store, key: string) {
  return store.db.query('SELECT * FROM paper_liquidity_releases WHERE key=? ORDER BY id DESC LIMIT 1').get(key) as Release | null;
}

function releasePublication(store: Store, release: Release) {
  const witness = store.db.query('SELECT payload FROM paper_observations WHERE id=?').get(release.observation_id) as { payload: string } | null;
  return witness && sha(witness.payload) === release.observation_sha256 ? paperBookPublication(JSON.parse(witness.payload)) : null;
}

/** Called in the transaction that persists the exact sampled WebSocket observation. */
export function recordPaperLiquidityReleases(store: Store, observation: DepthEvidence, payload: string, retainObservation?: () => void) {
  const published = paperBookPublication(observation);
  if (published === null || !observation.market || !observation.id || store.get('paperRecoveryHalt') || store.get('paperLiquidityUnreconciled')) return;
  const rows = store.db.query('SELECT key,consumed FROM paper_liquidity WHERE key GLOB ?').all(`${observation.market.market_id}:*`) as { key: string; consumed: string }[];
  const eligible = rows.filter(row => {
    if (!provesClearance(row.key, observation)) return false;
    const prior = latestRelease(store, row.key);
    if (!prior) return true;
    const after = releasePublication(store, prior);
    return after !== null && published > after && BigInt(row.consumed) > BigInt(prior.consumed);
  });
  if (!eligible.length) return;
  const timeline = deriveContributions(store, new Set(eligible.map(row => row.key)));
  const insert = store.db.query('INSERT INTO paper_liquidity_releases(key,through_fill,consumed,observation_id,observation_sha256) VALUES (?,?,?,?,?)');
  const digest = sha(payload);
  let kept = false;
  for (const row of eligible) {
    const last = timeline.get(row.key)?.at(-1);
    // Exact recorded legs only. Legacy excess, mismatched metadata and older quotes never release.
    if (last && last.through === BigInt(row.consumed) && published > last.newerThanMs &&
        last.symbol === observation.market.symbol && last.priceDecimals === observation.market.supported_price_decimals) {
      if (!kept) { retainObservation?.(); kept = true; }
      insert.run(row.key, last.rowid, row.consumed, observation.id, digest);
    }
  }
}

/** Restart and parity readback use the same persisted execution legs and independent witness bytes. */
export function verifyPaperLiquidityReleases(store: Store) {
  if (!store.db.query("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='paper_liquidity_releases'").get()) return [];
  const rows = store.db.query('SELECT * FROM paper_liquidity_releases ORDER BY id').all() as Release[];
  if (!rows.length) return [];
  const timeline = deriveContributions(store, new Set(rows.map(row => row.key)));
  const offsets = new Map<string, { through: number; published: number; atoms: bigint }>();
  return rows.map(row => {
    const chosen = timeline.get(row.key)?.find(item => item.rowid === row.through_fill);
    const copy = store.db.query('SELECT payload FROM paper_observations WHERE id=?').get(row.observation_id) as { payload: string } | null;
    if (!copy || sha(copy.payload) !== row.observation_sha256) throw new Error(`${row.key}: missing or changed liquidity release witness`);
    const observation = JSON.parse(copy.payload) as DepthEvidence, published = paperBookPublication(observation);
    const old = offsets.get(row.key), amount = BigInt(row.consumed);
    if (!chosen || chosen.through !== amount || amount <= (old?.atoms ?? 0n) || published === null ||
        published <= chosen.newerThanMs || (old && (row.through_fill <= old.through || published <= old.published)) ||
        observation.id !== row.observation_id || chosen.symbol !== observation.market?.symbol ||
        chosen.priceDecimals !== observation.market?.supported_price_decimals || !provesClearance(row.key, observation)) {
      throw new Error(`${row.key}: invalid liquidity release ordering or depth evidence`);
    }
    offsets.set(row.key, { through: row.through_fill, published, atoms: amount });
    return { ...row, published };
  });
}

export function paperLiquidityWitnessKey(key: string, throughFill: number) { return `${key}@${throughFill}`; }

export function paperConsumption(store: Store, key: string, observation: DepthEvidence) {
  const row = store.db.query('SELECT consumed FROM paper_liquidity WHERE key=?').get(key) as { consumed: string } | null;
  const total = BigInt(row?.consumed ?? '0');
  const conservative = { atoms: total, witness: null };
  if (!total || store.get('paperRecoveryHalt') || store.get('paperLiquidityUnreconciled')) return conservative;
  const matchingAt = paperBookPublication(observation);
  if (matchingAt === null) return conservative;
  // A later frame can release additional liquidity while Paper holds an earlier selected book.
  const release = store.db.query<Release, [string, number]>(`SELECT release.* FROM paper_liquidity_releases AS release
    JOIN paper_observations AS witness ON witness.id=release.observation_id
    WHERE release.key=? AND json_extract(witness.payload,'$.publicationTimeMs') < ? ORDER BY release.id DESC LIMIT 1`).get(key, matchingAt);
  if (!release) return conservative;
  const releasedAt = releasePublication(store, release);
  const count = BigInt(release.consumed);
  return releasedAt !== null && matchingAt > releasedAt && count > 0n && count <= total
    ? { atoms: total - count, witness: { key, throughFill: release.through_fill, observationId: release.observation_id } }
    : conservative;
}
