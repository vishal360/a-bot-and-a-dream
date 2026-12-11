/** Record one public, dual-resolution Lighter BTC candle hour. */
import { parseArgs } from 'node:util';
import { recordLighterBtcCandleHour } from '../src/lighter-btc-candle-recorder';

if (import.meta.main) {
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    const { values } = parseArgs({ args: Bun.argv.slice(2), options: {
      output: { type: 'string' }, 'hour-start': { type: 'string' },
    } });
    const iso = values['hour-start'];
    if (!values.output || !iso || !/^\d{4}-\d{2}-\d{2}T\d{2}:00:00(?:\.000)?Z$/.test(iso)) {
      throw new Error('Usage: bun scripts/record-lighter-btc-candle-hour.ts --output PATH --hour-start YYYY-MM-DDTHH:00:00Z');
    }
    const hourStartMs = Date.parse(iso);
    if (!Number.isFinite(hourStartMs) || new Date(hourStartMs).toISOString() !== iso.replace(/:00Z$/, ':00.000Z')) throw new Error('Invalid UTC hour');
    const result = await recordLighterBtcCandleHour({ output: values.output, hourStartMs, signal: controller.signal });
    console.log(JSON.stringify(result));
    if (result.status !== 'target-reached') process.exitCode = 1;
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
  }
}
