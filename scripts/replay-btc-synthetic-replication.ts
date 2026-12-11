/** Score one locked pair on a seed-generated synthetic tape. Never accepts tape paths or prices. */
import { createHash } from 'node:crypto';
import plan from '../research/item43_locked_replication_plan.json';
import { evaluateStageA, type StageATape } from '../src/btc-stage-a';
import { FUNDED_DEVELOPMENT_RULES, fundedDevelopmentSchedule } from '../src/btc-stage-a-candidates';

const levels = ['9750', '9875'] as const;
type Level = typeof levels[number];
type Cell = keyof typeof plan.cells;
type Lock = { rule: typeof FUNDED_DEVELOPMENT_RULES[number]; exposureBps: number };
type Pair = { cell: Cell; seed: number; arms: Record<Level, Lock | null> };

function validatePair(pair: Pair) {
  if (!pair || !Object.hasOwn(plan.cells, pair.cell)) throw new Error('Unplanned synthetic cell');
  const { firstSeed, paths } = plan.cells[pair.cell];
  if (!Number.isInteger(pair.seed) || pair.seed < firstSeed || pair.seed >= firstSeed + paths) throw new Error('Unplanned seed');
  if (!pair.arms || Object.keys(pair.arms).length !== levels.length || !levels.some(key => pair.arms[key])) {
    throw new Error('Expected at least one locked selection');
  }
  for (const level of levels) {
    const lock = pair.arms[level];
    if (lock !== null && (!lock || !FUNDED_DEVELOPMENT_RULES.includes(lock.rule) ||
        !Number.isInteger(lock.exposureBps) || lock.exposureBps < 1 || lock.exposureBps > 9500)) {
      throw new Error('Invalid frozen selection');
    }
  }
}

function integerSeriesSha(values: number[]) {
  const bytes = Buffer.alloc(values.length * 8);
  values.forEach((v, i) => bytes.writeBigInt64LE(BigInt(v), i * 8));
  return createHash('sha256').update(bytes).digest('hex');
}

function followupTape(cell: Cell, seed: number) {
  const prices = [plan.initialCents];
  const steps = plan.days * 24 * 12;
  for (let counter = 0; prices.length <= steps; counter++) {
    const block = createHash('sha256').update([plan.study, cell, seed, counter].join('|')).digest();
    for (const byte of block) {
      for (let bit = 0; bit < 8 && prices.length <= steps; bit++) {
        const previous = prices[prices.length - 1];
        const scaled = previous * plan.stepBps + 5000;
        if (!Number.isSafeInteger(scaled)) throw new Error('Synthetic cent path exceeded integer precision');
        const move = Math.min(previous - 1, Math.floor(scaled / 10000));
        prices.push(previous + ((byte & (1 << bit)) ? move : -move));
      }
    }
  }

  const hours = Array.from({ length: steps / 12 }, (_, i) => {
    const ticks = prices.slice(i * 12, i * 12 + 13);
    return { open: ticks[0], close: ticks[12], high: Math.max(...ticks), low: Math.min(...ticks) };
  });
  const trend = fundedDevelopmentSchedule(hours.map(bar => ({
    high: BigInt(bar.high), low: BigInt(bar.low), close: BigInt(bar.close),
  })), FUNDED_DEVELOPMENT_RULES[0]).positions;

  // 1 cent = 10000 quote micros, so a bps rate on the entry open is exact in micros.
  const credits = hours.map((_, h) => h >= 2 && trend[h - 1] && !trend[h - 2]
    ? hours[h - 1].open * plan.cells[cell].creditBps : 0);
  const hourMs = 3_600_000;
  const tape: StageATape = {
    schema: 'algory-btc-stage-a-tape-v1', market: 'lighter-btc-1',
    window: { fromMs: plan.fromMs, toMs: plan.fromMs + hours.length * hourMs },
    bars: hours.map(({ open, high, low, close }, h) => ({
      time: plan.fromMs + h * hourMs, open: (open / 100).toFixed(2), high: (high / 100).toFixed(2),
      low: (low / 100).toFixed(2), close: (close / 100).toFixed(2),
      funding: { lowMicrosPerBtc: String(credits[h]), highMicrosPerBtc: String(credits[h]) },
    })),
  };
  return { tape, priceSha256: integerSeriesSha(prices), fundingSha256: integerSeriesSha(credits) };
}

function score(pair: Pair) {
  validatePair(pair);
  const { tape, priceSha256, fundingSha256 } = followupTape(pair.cell, pair.seed);
  const arms = Object.fromEntries(levels.map(level => {
    const lock = pair.arms[level];
    if (!lock) return [level, null];
    const result = evaluateStageA(tape, FUNDED_DEVELOPMENT_RULES, plan.policy, lock, plan.priorChoicesByConfidence[level]);
    if (result.trials.length !== 1) throw new Error('Locked replication evaluated more than one rule');
    return [level, result.trials[0]];
  }));
  return { cell: pair.cell, seed: pair.seed, priceSha256, fundingSha256, arms };
}

if (import.meta.main) console.log(JSON.stringify(score(JSON.parse(await Bun.stdin.text()))));
