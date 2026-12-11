import { PaperReleaseRecords } from './paper-release-records';
import type { PaperReservation } from './paper-orders';
import type { FleetPaper } from './fleet';

/** Snapshot only: historical signatures do not establish current approval or a session. */
export function readFleetReleaseRecord(path: string) {
  const asOf = new Date().toISOString();
  try {
    const records = PaperReleaseRecords.open(path, { readonly: true });
    try {
      const { last } = records.snapshot();
      const action = last?.receipt.action;
      return { asOf, state: action?.kind === 'stage' ? 'staged' : 'parked', receiptSha256: last?.sha256 ?? null,
        selected: action?.kind === 'stage' ? { releaseId: action.releaseId, manifestSha256: action.manifestSha256,
          approvalSha256: action.approvalSha256, expiresAt: action.expiresAt } : null,
        reason: action?.kind === 'park' ? action.reason : null } as const;
    } finally { records.close(); }
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    return { asOf, state: missing ? 'absent' : 'unavailable', receiptSha256: null, selected: null,
      reason: missing ? 'No local release journal.' : 'Local release journal could not be verified.' } as const;
  }
}

/** Shared Paper inventory, across all actors; never candidate attribution. */
export function btcPaperAccountContext(snapshot: ReturnType<FleetPaper['status']> | null) {
  if (!snapshot) return null;
  const positions = snapshot.analytics.positions;
  const btc = positions?.find(p => p.symbol === 'BTC-USD');
  const quantity = btc?.quantity ?? (positions ? 0 : null);
  const markedUsd = btc ? (btc.mark !== null && !btc.stale ? Math.abs(btc.quantity) * btc.mark : null)
    : quantity === 0 ? 0 : null;
  const rules = snapshot.protections;
  const rule = rules?.BTC;
  const reservations: PaperReservation[] | undefined = snapshot.orderManagement?.reservations;
  const reservedMicros = reservations?.filter(r => r.symbol === 'BTC').reduce((sum, r) => sum + BigInt(r.notionalMicros), 0n);
  const issues: string[] = [];
  if (snapshot.orderManagement?.blocked) {
    const recovery = snapshot.orderManagement.recovery?.issues;
    issues.push(...(Array.isArray(recovery) && recovery.length ? recovery : ['Paper order recovery is blocked.']));
  }
  if (snapshot.funding?.blocked) issues.push(snapshot.funding.error ?? 'Paper funding reconciliation is blocked.');
  if (snapshot.riskDays?.blocked) issues.push(snapshot.riskDays.error ?? 'Paper risk-day reconciliation is blocked.');
  return { quantity, markedUsd, issues, staleMark: btc?.stale ?? false, markTime: btc?.markTime ?? null,
    reservedUsd: reservedMicros == null ? null : Number(reservedMicros) / 1e6,
    protectionStatus: rule ? String(rule.status ?? 'Unknown') : rules ? 'None configured' : null,
    protectionTrigger: typeof rule?.trigger === 'string' ? rule.trigger : null,
    protectionError: typeof rule?.lastError === 'string' ? rule.lastError : null,
    paperEnabled: typeof snapshot.enabled === 'boolean' ? snapshot.enabled : null,
    riskHalted: typeof snapshot.halted === 'boolean' && typeof snapshot.lossHalted === 'boolean'
      ? snapshot.halted || snapshot.lossHalted : null };
}
