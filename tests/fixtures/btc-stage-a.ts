import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { freezeStageA } from '../../scripts/btc-stage-a';
import { STAGE_A_RULES, type StageATape } from '../../src/btc-stage-a';
import { sha256Hex } from '../../src/research-trials';

const HOUR = 3_600_000;
export const DEV = Date.UTC(2020, 0, 1), CONFIRM = Date.UTC(2021, 0, 1);
export const [RULE] = STAGE_A_RULES;
export const POLICY = { capitalMicros: 1_000_000_000, minimumExcessBps: 1, maximumDrawdownBps: 4500, seed: 533 };
const encode = (value: unknown) => JSON.stringify(value);
const source = encode({ source: 'synthetic; no venue or live authority' });

export function tape(fromMs: number, kind: 'flat' | 'air-gap-breakout', days = 96): StageATape {
  return { schema: 'algory-btc-stage-a-tape-v1', market: 'lighter-btc-1', window: { fromMs, toMs: fromMs + days * 24 * HOUR },
    bars: Array.from({ length: days * 24 }, (_, i) => {
      const offset = i % 48;
      const open = kind === 'flat' ? 100 : ({ 27: 100.1, 28: 101.5, 29: 101.5, 30: 101.5, 31: 101.5 } as Record<number, number>)[offset] ?? 100;
      const close = kind === 'flat' ? 100 : ({ 26: 100.1, 27: 101.5, 28: 101.5, 29: 101.5, 30: 99.9 } as Record<number, number>)[offset] ?? 100;
      return { time: fromMs + i * HOUR, open: String(open), close: String(close), high: String(Math.max(open, close)), low: String(Math.min(open, close)),
        funding: { lowMicrosPerBtc: '0', highMicrosPerBtc: '0' } };
    }) };
}

export function setup(directory: string, dev: StageATape, confirm: StageATape, restrictedPhase?: 'development' | 'confirmation', prospective = false,
  campaignTrials: { trialId: string; choices: number }[] = []) {
  mkdirSync(directory);
  const pin = (phase: string, t: StageATape) => {
    const bytes = encode(t);
    writeFileSync(join(directory, `${phase}-tape.json`), bytes);
    const sha256 = sha256Hex(bytes);
    const evidence = phase === restrictedPhase ? encode({ schema: 'algory-lighter-btc-stage-a-development-source-v1',
      scope: 'historical-development-only', tapeSha256: sha256, accountSettlementVerified: false, confirmationRead: false }) : source;
    writeFileSync(join(directory, `${phase}-source.json`), evidence);
    return { window: t.window, sha256, sourceEvidenceSha256: sha256Hex(evidence) };
  };
  const proposal = join(directory, 'proposal.json');
  const confirmation = pin('confirmation', confirm);
  const development = pin('development', dev);
  writeFileSync(proposal, encode({ schema: 'algory-btc-stage-a-plan-v1', market: dev.market, family: [RULE], policy: POLICY,
    ...(dev.market === 'lighter-btc-1' && { campaignTrials }), development, confirmation: prospective ? { mode: 'prospective-custody', window: confirm.window } : confirmation }));
  const { planSha256 } = freezeStageA(proposal, directory);
  const custody = (devReportSha: string) => {
    const bytes = encode({ schema: prospective ? 'algory-btc-stage-a-custody-v2' : 'algory-btc-stage-a-custody-v1',
      planSha256, tapeSha256: confirmation.sha256, developmentReportSha256: devReportSha, reviewedBy: 'Synthetic Custodian', priorAccessVerified: true,
      ...(prospective ? { window: confirm.window, sourceEvidenceSha256: confirmation.sourceEvidenceSha256, reviewedAt: new Date().toISOString() } : {}) });
    writeFileSync(join(directory, 'confirmation-custody.json'), bytes);
    return sha256Hex(bytes);
  };
  return { planSha256, custody, development };
}
