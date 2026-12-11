/** Local byte integrity for a registered BTC window. No registry, scoring or custody attestation. */
import { createHash } from 'node:crypto';
import { aggregateCompleteHours } from './btc-hourly-breakout';
import { BTC_PREFLIGHT_INPUT_LIMITS, preflightBtcInputs, verifyEvaluatorReportBinding, type InputDigest, type PreflightInput } from './btc-preflight-binding';
import { canonicalEvaluatorJson, type EvaluatorInput } from './btc-execution-evaluator';
import { strictJsonParse } from './paper-release-manifest';
import { parseUtcWindow } from './research-holdouts';
import type { HoldoutRegistration } from './research-trials';
import { evaluateBtcTrialScenarios } from './btc-trial-scenarios';
import type { BtcVenueMarkGrid } from './btc-venue-marks';

const paths = {
  protocol: 'protocolBytes', binding: 'bindingBytes', 'fee-artifact': 'feeArtifactBytes',
  'candles-5m': 'candleBytes', observations: 'observationBytes', 'funding-history': 'fundingBytes', 'venue-marks': 'venueMarkBytes',
} as const satisfies Record<InputDigest['role'], keyof PreflightInput>;
const roles = Object.keys(paths) as (keyof typeof paths)[];
const hex = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
type Registration = Pick<HoldoutRegistration, 'id' | 'window' | 'protocolSha256' | 'engineSha256'>;

function prepare(input: PreflightInput, registration: Registration) {
  const snapshot = { ...input, currentEngine: structuredClone(input.currentEngine) };
  for (const role of roles) {
    const key = paths[role], bytes = input[key];
    if (role === 'venue-marks' && bytes === undefined) continue;
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > BTC_PREFLIGHT_INPUT_LIMITS[role]) throw new Error(`Invalid ${role} snapshot bytes`);
    snapshot[key] = new Uint8Array(bytes);
  }
  const preflight = preflightBtcInputs(snapshot);
  if (preflight.status !== 'structure-checked' || !preflight.mapped || !preflight.evaluatorDigests || preflight.protocol.draft) {
    throw new Error(`BTC snapshot did not pass registered-input preflight${preflight.rejected.length ? ` (${preflight.rejected[0].field})` : ''}`);
  }
  const { mapped } = preflight;
  const window = parseUtcWindow(registration.window);
  if (!uuid.test(registration.id) || registration.protocolSha256 !== preflight.protocol.sha256 || !window ||
      mapped.window.fromMs !== window.startMs || mapped.window.toMs !== window.endMs ||
      registration.engineSha256 !== snapshot.currentEngine.hash) throw new Error('BTC input snapshot does not match the frozen registration');
  // Check independently of the candidate's positions so input eligibility does not require scoring.
  if (mapped.planSha256 !== null && preflight.facts.unmarkableBoundaries > 0) {
    throw new Error(`BTC snapshot cannot support the committed statistics grid: ${preflight.facts.unmarkableBoundaries} unmarkable hourly boundaries`);
  }
  if (preflight.facts.unmarkableVenueBoundaries) {
    throw new Error(`BTC snapshot cannot support the committed venue grid: ${preflight.facts.unmarkableVenueBoundaries} unmarkable hourly boundaries`);
  }
  const manifest = {
    schema: 'algory-btc-input-snapshot-v1', registrationId: registration.id, protocolSha256: registration.protocolSha256,
    engineSha256: registration.engineSha256, window: registration.window, candlesObservedAtMs: snapshot.candlesObservedAtMs,
    inputs: preflight.inputs, evaluatorDigests: preflight.evaluatorDigests, configSha256: mapped.configSha256,
    ...(mapped.planSha256 === null ? {} : { evaluatorPlanSha256: mapped.planSha256 }),
  };
  const manifestBytes = new TextEncoder().encode(`${canonicalEvaluatorJson(manifest)}\n`);
  return { snapshot, mapped, preflight, manifestBytes };
}

/** Canonical manifest for separate retention and pinning. Its existence grants no authority. */
export function describeBtcInputSnapshot(input: PreflightInput, registration: Registration) {
  const { manifestBytes } = prepare(input, registration);
  return { manifestBytes, manifestSha256: digest(manifestBytes) };
}

/** Bind retained bytes to an independently provided manifest digest. The returned factory always
 * rebuilds evaluator inputs from the private copy that was checked, never from caller paths. */
export function verifyBtcInputSnapshot(input: PreflightInput, registration: Registration, manifestBytes: Uint8Array, pinnedSha256: string) {
  if (typeof pinnedSha256 !== 'string' || !hex.test(pinnedSha256) || !(manifestBytes instanceof Uint8Array) ||
      manifestBytes.byteLength > 16 * 1024 || digest(manifestBytes) !== pinnedSha256) {
    throw new Error('BTC input manifest does not match its pinned digest');
  }
  const prepared = prepare(input, registration);
  if (digest(prepared.manifestBytes) !== pinnedSha256) throw new Error('BTC input snapshot differs from the pinned manifest');
  const { snapshot, mapped } = prepared;
  const evaluatorInput = (): EvaluatorInput => {
    const { identity, market, window, config } = structuredClone(mapped);
    return { identity, market, window, config, hours: aggregateCompleteHours(strictJsonParse(snapshot.candleBytes) as Parameters<typeof aggregateCompleteHours>[0]).bars,
      observations: strictJsonParse(snapshot.observationBytes) as EvaluatorInput['observations'],
      funding: strictJsonParse(snapshot.fundingBytes) as EvaluatorInput['funding'],
      ...(snapshot.venueMarkBytes && { valuation: strictJsonParse(snapshot.venueMarkBytes) as BtcVenueMarkGrid }) };
  };
  return {
    manifestSha256: pinnedSha256, preflight: structuredClone(prepared.preflight), evaluatorInput,
    usesVenueMarks: () => snapshot.venueMarkBytes !== undefined,
    /** Use private verified inputs and settings. Calling this requires separate admission authority. */
    evaluateCommittedScenarios() {
      const { planSha256, stressLatencyMs, bootstrap, thresholds } = mapped;
      if (!planSha256 || stressLatencyMs === null || !thresholds) throw new Error('Registered BTC evaluator plan is required');
      const scenarios = evaluateBtcTrialScenarios(evaluatorInput(), stressLatencyMs);
      const mismatches = verifyEvaluatorReportBinding(prepared.preflight, scenarios[0].report);
      if (mismatches.length) throw new Error(`Base scenario differs from the verified snapshot: ${mismatches.join(', ')}`);
      return { planSha256, scenarios, bootstrap: { ...bootstrap }, thresholds: structuredClone(thresholds) };
    },
  };
}
