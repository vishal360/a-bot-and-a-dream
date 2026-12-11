/**
 * Offline, one-reservation fixture. The transport and clock are synthetic: a delivery
 * advances fixture time by delayMs, or the clock reaches the decision deadline first.
 * No provider, ledger, wall clock or trading runtime participates.
 */
import { canonicalBytes, isIso, sha256Hex, strictJsonParse } from './paper-release-manifest';

const prefix = 'algory-btc-shadow-veto-consumption-fixture';
export const FIXTURE_PAIR_SCHEMA = `${prefix}-pair-v1` as const;
export const FIXTURE_TRANSPORT_SCHEMA = `${prefix}-transport-v1` as const;
const recordSchema = `${prefix}-record-v1`;
export const MAX_FIXTURE_DEADLINE_MS = 60_000;
const maxBytes = 16 * 1024;
type Action = 'allow' | 'block';
export type FixturePin = Readonly<{ bytes: Uint8Array; sha256: string }>;

/** Retain the pin for this independent no-model decision before dispatch. */
export type FixturePair = {
  schema: typeof FIXTURE_PAIR_SCHEMA; pairId: string; protocolSha256: string;
  deterministic: Action; decidedAt: string;
};

/** Supplied by the fixture transport, independently of the consumer's decision record. */
export type FixtureTransport = {
  schema: typeof FIXTURE_TRANSPORT_SCHEMA; pairSha256: string;
  reservationId: string; reservedAt: string;
  delivery: null | { delayMs: number; responseSha256: string };
};

export type FixtureEvidence = { pair: FixturePin; transport: FixturePin; response: FixturePin | null };

function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function digest(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}
function action(value: unknown): value is Action { return value === 'allow' || value === 'block'; }

function checked(pin: FixturePin, label: string): Uint8Array {
  if (!(pin?.bytes instanceof Uint8Array) || pin.bytes.length > maxBytes || !digest(pin.sha256)) {
    throw new Error(`Invalid fixture ${label} pin or byte length`);
  }
  // Hash and parse the same private copy (also for Buffer views and shared memory).
  const bytes = new Uint8Array(pin.bytes);
  if (sha256Hex(bytes) !== pin.sha256) throw new Error(`Fixture ${label} differs from its pin`);
  return bytes;
}

function sources(evidence: FixtureEvidence) {
  const pair = strictJsonParse(checked(evidence.pair, 'pair'));
  if (!exact(pair, ['schema', 'pairId', 'protocolSha256', 'deterministic', 'decidedAt']) ||
      pair.schema !== FIXTURE_PAIR_SCHEMA || typeof pair.pairId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(pair.pairId) ||
      !digest(pair.protocolSha256) || !action(pair.deterministic) || !isIso(pair.decidedAt)) {
    throw new Error('Invalid fixture pair');
  }
  const transport = strictJsonParse(checked(evidence.transport, 'transport'));
  if (!exact(transport, ['schema', 'pairSha256', 'reservationId', 'reservedAt', 'delivery']) ||
      transport.schema !== FIXTURE_TRANSPORT_SCHEMA || transport.pairSha256 !== evidence.pair.sha256 ||
      typeof transport.reservationId !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(transport.reservationId) ||
      !isIso(transport.reservedAt)) throw new Error('Invalid fixture reservation');
  const windowMs = Date.parse(pair.decidedAt) - Date.parse(transport.reservedAt);
  if (windowMs <= 0 || windowMs > MAX_FIXTURE_DEADLINE_MS) throw new Error('Fixture deadline outside bounded reservation window');

  const delivery = transport.delivery;
  let bytes: Uint8Array | null = null;
  if (delivery === null) {
    if (evidence.response !== null) throw new Error('Unexpected fixture response evidence');
  } else {
    if (!exact(delivery, ['delayMs', 'responseSha256']) || typeof delivery.delayMs !== 'number' ||
        !Number.isSafeInteger(delivery.delayMs) || delivery.delayMs < 0 || !digest(delivery.responseSha256) ||
        delivery.responseSha256 !== evidence.response?.sha256) throw new Error('Invalid fixture delivery evidence');
    bytes = checked(evidence.response, 'response');
  }
  return { pair: pair as FixturePair, transport: transport as FixtureTransport, windowMs, bytes };
}

/** Fixture wire format is strict UTF-8 JSON with exactly one field, e.g. {"action":"block"}. */
function readAction(bytes: Uint8Array): Action {
  const value = strictJsonParse(bytes);
  if (!exact(value, ['action']) || !action(value.action)) throw new Error('Invalid fixture veto response');
  return value.action;
}

function identity(evidence: FixtureEvidence, pair: FixturePair, transport: FixtureTransport) {
  return { schema: recordSchema, scope: 'fixture-only', pairSha256: evidence.pair.sha256,
    transportSha256: evidence.transport.sha256, protocolSha256: pair.protocolSha256, pairId: pair.pairId,
    decidedAt: pair.decidedAt, deterministic: pair.deterministic, reservationId: transport.reservationId, reservedAt: transport.reservedAt };
}

/** Dispatch once in virtual time; capture the bytes and completion at the point of consumption. */
export function captureBtcShadowVetoConsumptionFixture(evidence: FixtureEvidence): FixturePin {
  const { pair, transport, windowMs, bytes } = sources(evidence);
  const record = { ...identity(evidence, pair, transport), model: 'unavailable' as Action | 'unavailable',
    effectiveAction: pair.deterministic, consumedResponseSha256: null as string | null, observedCompletedAt: null as string | null };
  if (bytes !== null && transport.delivery !== null && transport.delivery.delayMs <= windowMs) {
    record.observedCompletedAt = new Date(Date.parse(transport.reservedAt) + transport.delivery.delayMs).toISOString();
    record.model = readAction(bytes);
    record.consumedResponseSha256 = sha256Hex(bytes);
    record.effectiveAction = record.model;
  }
  const recordBytes = canonicalBytes(record);
  return { bytes: recordBytes, sha256: sha256Hex(recordBytes) };
}

/** Independently check retained decision fields against separately pinned fixture inputs. */
export function replayBtcShadowVetoConsumptionFixture(evidence: FixtureEvidence, recordPin: FixturePin | null) {
  if (recordPin === null) throw new Error('No persisted fixture decision; response consumption is unknown');
  const { pair, transport, bytes, windowMs } = sources(evidence);
  const record = strictJsonParse(checked(recordPin, 'decision'));
  const expected = identity(evidence, pair, transport);
  if (!exact(record, [...Object.keys(expected), 'model', 'effectiveAction', 'consumedResponseSha256', 'observedCompletedAt']) ||
      !Object.entries(expected).every(([key, value]) => record[key] === value)) throw new Error('Fixture decision identity mismatch');

  if (record.model === 'unavailable') {
    if ((transport.delivery !== null && transport.delivery.delayMs <= windowMs) || record.observedCompletedAt !== null ||
        record.consumedResponseSha256 !== null || record.effectiveAction !== pair.deterministic) {
      throw new Error('Invalid fixture deterministic fallback');
    }
  } else {
    if (bytes === null || transport.delivery === null || !isIso(record.observedCompletedAt) ||
        Date.parse(record.observedCompletedAt) - Date.parse(transport.reservedAt) !== transport.delivery.delayMs ||
        record.observedCompletedAt > pair.decidedAt || record.consumedResponseSha256 !== transport.delivery.responseSha256 ||
        !action(record.model) || readAction(bytes) !== record.model || record.effectiveAction !== record.model) {
      throw new Error('Fixture decision differs from consumed response');
    }
  }
  return {
    scope: 'fixture-only', recordSha256: recordPin.sha256, protocolSha256: pair.protocolSha256,
    pairId: pair.pairId, reservationId: transport.reservationId, reservedAt: transport.reservedAt,
    decidedAt: pair.decidedAt, deterministic: pair.deterministic, model: record.model,
    modelRecordedAt: record.observedCompletedAt, effectiveAction: record.model === 'unavailable' ? pair.deterministic : record.model,
    consumedResponseSha256: record.consumedResponseSha256,
    authority: { paperActivation: false, liveExecution: false, promotion: false },
  } as const;
}
