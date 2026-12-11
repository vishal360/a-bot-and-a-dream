/** Offline planning for an exact BTC paper release predecessor. */
import { canonicalBytes, forwardEvidenceStaleAtUse, isIso, parseManifestBytes, RELEASE_POLICY, sha256Hex } from './paper-release-manifest';

const hex = /^[a-f0-9]{64}$/;
const moneyLimits = ['maxOrderNotionalMicros', 'maxGrossNotionalMicros', 'maxDailyLossMicros'] as const;
const otherLimits = ['maxLeverage', 'maxOrdersPerHour'] as const;
type Pin = { bytes: Uint8Array; sha256: string };

export function assessPaperReleaseRollback(current: Pin, previous: Pin, now: string) {
  if (!isIso(now)) throw new Error('Rollback needs a canonical UTC decision time');
  function checked(pin: Pin) {
    if (!(pin.bytes instanceof Uint8Array) || pin.bytes.byteLength > RELEASE_POLICY.maxManifestBytes || !hex.test(pin.sha256)) throw new Error('Invalid release manifest pin');
    const { manifest, sha256 } = parseManifestBytes(pin.bytes);
    if (!manifest || sha256 !== pin.sha256) throw new Error('Release manifest does not match its pinned bytes');
    return manifest;
  }
  const head = checked(current), target = checked(previous);
  if (head.previous?.manifestSha256 !== previous.sha256 || head.previous?.releaseId !== target.releaseId ||
      head.previous?.sequence !== target.sequence || target.sequence !== head.sequence - 1 || target.releaseId === head.releaseId ||
      head.purpose !== target.purpose || target.validity.issuedAt >= head.validity.issuedAt) {
    throw new Error('Rollback target is outside the pinned predecessor chain');
  }
  const reasons: string[] = [];
  const at = Date.parse(now), { issuedAt, expiresAt } = target.validity;
  if (at < Date.parse(issuedAt)) reasons.push('predecessor-not-yet-valid');
  if (at >= Date.parse(expiresAt)) reasons.push('predecessor-expired');
  if (Date.parse(expiresAt) <= Date.parse(issuedAt) || Date.parse(expiresAt) - Date.parse(issuedAt) > RELEASE_POLICY.maxValidityDays * 86_400_000) {
    reasons.push('predecessor-validity-invalid');
  }
  const forward = target.evidence.filter(entry => entry.kind === 'forward');
  if (forward.length !== 1 || forward[0].id !== target.measured.evidenceId ||
      forward[0].sha256 !== target.bindings.forwardSha256 || forward[0].facts.to !== target.measured.to) {
    reasons.push('predecessor-forward-window-unbound');
  } else if (forwardEvidenceStaleAtUse(Date.parse(target.measured.to), at)) {
    reasons.push('predecessor-forward-evidence-stale');
  }
  if (now < head.validity.issuedAt) reasons.push('current-release-not-yet-issued');
  const higherLimits = [...moneyLimits.filter(key => BigInt(target.limits[key]) > BigInt(head.limits[key])),
    ...otherLimits.filter(key => target.limits[key] > head.limits[key])];
  if (higherLimits.length) reasons.push('predecessor-raises-current-risk-limits');
  const market = (manifest: typeof head) => ({ ...manifest.market, metadataSha256: null });
  if (sha256Hex(canonicalBytes(market(head))) !== sha256Hex(canonicalBytes(market(target)))) reasons.push('predecessor-market-differs');
  const body = { schema: 'algory-btc-paper-rollback-assessment-v1', checkedAt: now,
    currentManifestSha256: current.sha256, predecessorManifestSha256: previous.sha256,
    currentReleaseId: head.releaseId, predecessorReleaseId: target.releaseId, predecessorExpiresAt: expiresAt,
    disposition: reasons.length ? 'park' : 'review-required', reasons, higherLimits,
    authority: { paperActivation: false, liveExecution: false, approvalGranted: false } } as const;
  return { ...body, sha256: sha256Hex(canonicalBytes(body)) };
}
