/** Single synthetic execution fixture for the archived failed-auction schedule. */
import { join } from 'node:path';
import { strictJsonParse } from '../../../src/paper-release-manifest';
import { readBoundedBtcReviewFile } from '../../../src/workbench-btc-review';
import { validateHypothesis, type SyntheticHypothesis } from './hypothesis';
import { canonicalHash, canonicalJson, sha256, UUID } from './ids';
import { REPO_ROOT, type Workspace } from './workspace';

const archivePath = 'data/funding-evidence/btc-stage-a-funded-candidate-family-20261205/reproduction-checkout/src/btc-stage-a-candidates.ts';
const archiveSha256 = 'd4895a98c999a8c4404fab1dce3eab417a9e779c3b631043dd4fb78c0dfb4bbf';
// Canonical digest of the 240-hour exit-and-next-signal array from verify_failed_auction_schedule.py.
// The signed bars reference below independently binds the exact bytes, including whitespace.
const parityTapeSha256 = 'bd835ce4f80ac2f6f3957bc4129c718f3dc477aaf38f177c6a458ea4cecff0ea';
const rule = {
  family: 'btc-hourly-failed-auction-v1', priorLowHours: 6,
  signal: 'low-below-prior-low-and-close-above-prior-low', closeLocation: 'top-quartile',
  entry: 'next-open-long', exitDecisionReentry: false, holdHours: 4,
} as const;
const hypothesis = 'A completed BTC hour that breaches a recent low and closes back above it may mean-revert.';
const label = 'SYNTHETIC FIXTURE: archived schedule on invented hourly bars; development only.';
type FixtureWorkspace = Pick<Workspace, 'dir'>;
type Bar = { timeMs: number; open: number; high: number; low: number; close: number };
type Pins = { specSha256: string; barsSha256: string; sourceSha256: string };
type Schedule = { first: number; positions: boolean[] };

export function isAuctionFixture(h: SyntheticHypothesis) {
  const ids = new Set(h.references.map(ref => ref.id));
  const fixtureRefs = ['fixture:auction-spec', 'fixture:auction-source', 'fixture:auction-bars'];
  const approvalRefs = ['fixture:approved-hypothesis', 'fixture:approved-plan', 'fixture:approval-decision'];
  return fixtureRefs.every(id => ids.has(id)) && (h.references.length === fixtureRefs.length ||
    (h.references.length === fixtureRefs.length + approvalRefs.length && approvalRefs.every(id => ids.has(id))));
}

function loadFixture(ws: FixtureWorkspace, h: SyntheticHypothesis) {
  validateHypothesis(h);
  if (!isAuctionFixture(h) || h.bars !== 240) throw new Error('Archived auction fixture requires three input pins and exactly 240 synthetic hours');
  const refs = new Map(h.references.map(ref => [ref.id, ref.sha256]));
  const dir = join(ws.dir, 'auction-fixture');
  const spec = readBoundedBtcReviewFile(join(dir, 'spec.json'), 16 * 1024);
  const tape = readBoundedBtcReviewFile(join(dir, 'bars.json'), 64 * 1024);
  const source = readBoundedBtcReviewFile(join(REPO_ROOT, archivePath), 16 * 1024);
  const pins = { specSha256: sha256(spec), barsSha256: sha256(tape), sourceSha256: sha256(source) };
  if (pins.sourceSha256 !== archiveSha256 || pins.sourceSha256 !== refs.get('fixture:auction-source') ||
      pins.barsSha256 !== refs.get('fixture:auction-bars') || pins.specSha256 !== refs.get('fixture:auction-spec'))
    throw new Error('Archived auction source, bars or spec differs from its pin');
  const expected = { schema: 'btc-archived-auction-execution-fixture-v1', market: 'lighter-btc-1',
    synthetic: true, developmentOnly: true, rule, hypothesis, sourceSha256: pins.sourceSha256, barsSha256: pins.barsSha256 };
  if (canonicalJson(strictJsonParse(spec, 4)) !== canonicalJson(expected))
    throw new Error('Unsupported archived auction fixture scope, hypothesis, rule or input digests');
  const bars = strictJsonParse(tape, 4);
  if (!Array.isArray(bars) || bars.length !== 240 || canonicalHash(bars) !== parityTapeSha256)
    throw new Error('Archived auction bars differ from the independent synthetic parity tape');
  return { pins, source, bars: bars as Bar[] };
}

function proposalFor(h: SyntheticHypothesis, pins: Pins) {
  return { kind: 'research-proposal', version: 1, synthetic: true, label, agent: 'archived-auction-researcher-v1',
    hypothesisSha256: canonicalHash(h), hypothesis, bars: h.bars, ...pins,
    candidate: { strategyId: rule.family, params: { priorLowHours: rule.priorLowHours, holdHours: rule.holdHours } },
    plan: ['Run the pinned archived schedule once on the signed synthetic tape.',
      'Verify every open position independently against the signed rule.'] } as const;
}

export function auctionProposal(ws: FixtureWorkspace, h: SyntheticHypothesis) {
  return proposalFor(h, loadFixture(ws, h).pins);
}

function resultFor(trialId: string, proposalSha256: string, pins: Pins, schedule: Schedule) {
  return { kind: 'backtest-result', version: 1, synthetic: true, label, agent: 'archived-auction-worker-v1',
    trialId, proposalSha256, ...pins, seriesSha256: pins.barsSha256, bars: schedule.positions.length,
    first: schedule.first, positions: schedule.positions, positionsSha256: sha256(JSON.stringify(schedule.positions)) } as const;
}

export async function auctionResult(ws: FixtureWorkspace, h: SyntheticHypothesis, trialId: string, proposalSha256: string) {
  const { pins, bars, source } = loadFixture(ws, h);
  if (!UUID.test(trialId) || canonicalHash(proposalFor(h, pins)) !== proposalSha256)
    throw new Error('Archived auction execution requires the frozen proposal and a trial ID');
  // In the job worker, import the checked snapshot itself; never reopen the source path for execution.
  const js = new Bun.Transpiler({ loader: 'ts' }).transformSync(source);
  const module = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
  const input = bars.map(b => ({ low: BigInt(b.low), high: BigInt(b.high), close: BigInt(b.close) }));
  const schedule: Schedule = module.fundedDevelopmentSchedule(input, rule.family);
  if (schedule.first !== rule.priorLowHours + 1 || schedule.positions.length !== bars.length ||
      !schedule.positions.every(position => typeof position === 'boolean'))
    throw new Error('Archived schedule returned an invalid position vector');
  return resultFor(trialId, proposalSha256, pins, schedule);
}

export function verifyAuctionResult(ws: FixtureWorkspace, h: SyntheticHypothesis, result: unknown): boolean {
  const { pins, bars } = loadFixture(ws, h);
  if (!result || typeof result !== 'object' || !('trialId' in result) ||
      typeof result.trialId !== 'string' || !UUID.test(result.trialId)) return false;
  // Compute long intervals directly from qualifying closes. The last close of a hold
  // cannot schedule a new entry; the first flat hour can qualify at its own close.
  const positions = Array<boolean>(bars.length).fill(false);
  for (let i: number = rule.priorLowHours; i < bars.length; i++) {
    if (positions[i]) continue;
    const b = bars[i], floor = Math.min(...bars.slice(i - rule.priorLowHours, i).map(prior => prior.low));
    if (b.low < floor && b.close > floor && 4 * (b.close - b.low) >= 3 * (b.high - b.low))
      positions.fill(true, i + 1, i + 1 + rule.holdHours);
  }
  const expected = resultFor(result.trialId, canonicalHash(proposalFor(h, pins)), pins,
    { first: rule.priorLowHours + 1, positions });
  return canonicalJson(result) === canonicalJson(expected);
}
