/** Only installed by the isolated scheduler fixture, on its own Paper database. */
import type { Store } from '../../src/store';
import type { Fill } from '../../src/ledger';

export const fixtureBot = 'fleet-btc-scheduler-fixture';

// Pin id, receipt time and payload in ledger order. Equality catches a close/reopen or
// offsetting changes that a net-quantity check alone would miss.
const historyRows = `SELECT id,time,payload FROM fills WHERE account='paper-mainnet'
  AND json_extract(payload,'$.symbol')='BTC-USD' ORDER BY julianday(time),time,rowid`;
const history = `SELECT json_group_array(json_array(id,time,payload)) FROM (${historyRows})`;

export function installReductionFixture(store: Store) {
  store.db.exec(`CREATE TABLE IF NOT EXISTS btc_fixture_reductions (
    id TEXT PRIMARY KEY, close_ms INTEGER NOT NULL UNIQUE, actor TEXT NOT NULL, quantity REAL NOT NULL,
    opening_fill TEXT NOT NULL, ledger TEXT NOT NULL, issued TEXT NOT NULL, expiry TEXT NOT NULL,
    generation TEXT NOT NULL, activation TEXT NOT NULL, fleet_token TEXT NOT NULL, audit_id INTEGER NOT NULL,
    attempt_key TEXT UNIQUE, consumed_fill TEXT UNIQUE, execution TEXT);
    CREATE VIEW IF NOT EXISTS btc_fixture_current_reductions AS
      SELECT g.* FROM btc_fixture_reductions g WHERE g.consumed_fill IS NULL AND g.ledger=(${history})
      AND g.generation=(SELECT json_extract(value,'$') FROM state WHERE key='paperOrderGeneration')
      AND g.activation=(SELECT json_extract(value,'$') FROM state WHERE key='paperActivationToken')
      AND g.fleet_token=(SELECT json_extract(value,'$') FROM state WHERE key='fleetPaperAuthorization')
      AND (SELECT json_extract(value,'$.enabled') FROM state WHERE key='paperSession')=1
      AND (SELECT value FROM state WHERE key='fleetEnabled')='true'
      AND (SELECT value FROM state WHERE key='halted')='false'
      AND (SELECT json_extract(value,'$.status') FROM state WHERE key='paperOrderRecovery')='reconciled'
      AND NOT EXISTS (SELECT 1 FROM state WHERE key IN
        ('paperRecoveryHalt','paperLossHalt','executionLossHalt','paperBaselineHalt','btcFixtureSchedulerInvalidationV1')
        AND value NOT IN ('false','null'))
      AND NOT EXISTS (SELECT 1 FROM audit WHERE id>g.audit_id AND action IN
        ('EMERGENCY_HALT','PAPER_BASELINE_HALT','PAPER_LOSS_HALT','EXECUTION_LOSS_HALT'));
    CREATE TRIGGER IF NOT EXISTS btc_fixture_consume_reduction BEFORE INSERT ON fills
    WHEN EXISTS (SELECT 1 FROM btc_fixture_decisions WHERE attempt_key=NEW.id
         AND json_type(context_json,'$.claim.reductionGrant')='text')
      OR (NEW.account='paper-mainnet' AND json_extract(NEW.payload,'$.botId')='${fixtureBot}'
          AND json_extract(NEW.payload,'$.symbol')='BTC-USD' AND json_extract(NEW.payload,'$.side')='sell')
    BEGIN
      UPDATE btc_fixture_reductions SET consumed_fill=NEW.id WHERE id IN (
        SELECT g.id FROM btc_fixture_current_reductions g
        JOIN btc_fixture_decisions d ON d.close_ms=g.close_ms AND d.attempt_key=g.attempt_key
        JOIN paper_orders o ON o.id=g.attempt_key
        WHERE o.id=NEW.id AND g.attempt_key='fixture-'||d.context_sha256
        AND json_extract(d.context_json,'$.claim.reductionGrant')=g.id
        AND json_extract(d.context_json,'$.observedBtcPosition.openingFillId')=g.opening_fill
        AND json_extract(d.result_json,'$.status')='unknown'
        AND json_extract(o.payload,'$.generation')=g.generation
        AND json_extract(o.payload,'$.intent.source')='bot' AND json_extract(o.payload,'$.intent.botId')=g.actor
        AND json_extract(o.payload,'$.status')='pending' AND json_extract(o.payload,'$.effect')='reduce'
        AND json_extract(o.payload,'$.intent.symbol')='BTC' AND json_extract(o.payload,'$.intent.side')='sell'
        AND json_extract(o.payload,'$.intent.quantity')=g.quantity AND json_extract(o.payload,'$.intent.leverage')=1
        AND json_extract(o.payload,'$.intent.type')='market' AND json_extract(o.payload,'$.intent.limitPrice') IS NULL
        AND json_extract(o.payload,'$.intent.reason')=json_extract(d.context_json,'$.claim.intent.reason')
        AND json_extract(o.payload,'$.intent.btcExecution')=g.execution
        AND NEW.account='paper-mainnet' AND json_extract(NEW.payload,'$.symbol')='BTC-USD'
        AND json_extract(NEW.payload,'$.id')=o.id AND json_extract(NEW.payload,'$.botId')=g.actor
        AND json_extract(NEW.payload,'$.side')='sell' AND json_extract(NEW.payload,'$.settlement.effect')='reduce'
        AND json_extract(NEW.payload,'$.quantity')>0 AND json_extract(NEW.payload,'$.quantity')<=g.quantity
        AND g.issued<=json_extract(o.payload,'$.time') AND json_extract(o.payload,'$.time')<=NEW.time
        AND NEW.time<g.expiry
      );
      SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'Fixture reduction grant not current at fill') END;
    END;`);
}

export function issueReduction(store: Store, slot: number, now: number, expires: number, quantity: number,
    openingId: string, generation: string, activation: string, token: string, auditId: number): string {
  const fills = store.db.query<{ id: string; time: string; payload: string }, []>(historyRows).all();
  const start = fills.findIndex(row => row.id === openingId);
  if (start < 0 || !fills.slice(start).every(row => {
    const fill: Fill = JSON.parse(row.payload);
    return fill.id === row.id && fill.time === row.time && fill.source === 'paper' && fill.botId === fixtureBot;
  })) throw new Error('Fixture reduction requires an exclusively owned BTC position');
  const id = crypto.randomUUID();
  store.db.query(`INSERT INTO btc_fixture_reductions
    (id,close_ms,actor,quantity,opening_fill,ledger,issued,expiry,generation,activation,fleet_token,audit_id)
    VALUES (?,?,?,?,?,(${history}),?,?,?,?,?,?)`).run(id, slot, fixtureBot, quantity, openingId,
      new Date(now).toISOString(), new Date(expires).toISOString(), generation, activation, token, auditId);
  if (!store.db.query('SELECT id FROM btc_fixture_current_reductions WHERE id=?').get(id)) {
    throw new Error('Fixture reduction authority is not current');
  }
  return id;
}
