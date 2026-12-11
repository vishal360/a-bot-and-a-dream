import type { DecisionJournal } from './journal';

const knownKinds = new Set(['propose', 'hold', 'skip', 'submit', 'fill', 'partial', 'reject', 'bot-pause', 'guard-pause', 'guard-resume']);
const knownStages = new Set(['before-proposal', 'strategy-proposal', 'paper-submission', 'paper-outcome']);
const fieldNames = ['bestBid', 'bestAsk', 'mark', 'fundingRate', 'positionQuantity', 'samples'] as const;
const label = /^[a-z0-9][a-z0-9-]{0,63}$/;
type Fact = { evidenceId: string; field: string; value: string | number | boolean };

const boundedNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e12;

// Evidence cutoffs use millisecond instants. Date.parse alone assumes the host
// zone for local times, normalizes invalid dates and truncates fractional ms.
function evidenceTimeMs(value: unknown): number {
  if (typeof value !== 'string') return NaN;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3})0*)?(Z|[+-]\d{2}:\d{2})$/i.exec(value);
  if (!match) return NaN;
  const [, local, fraction = '', zone] = match;
  const civil = `${local.toUpperCase()}.${fraction.padEnd(3, '0')}`;
  const utc = Date.parse(`${civil}Z`);
  if (!Number.isFinite(utc) || new Date(utc).toISOString() !== `${civil}Z`) return NaN;
  return Date.parse(civil + zone.toUpperCase());
}

// One explicitly selected BTC Fleet record, at its own observation time. Only
// typed facts are handed to the analyst, independently of UI labels and text.
export function btcFleetEvidenceBrief(journal: Pick<DecisionJournal, 'historyBeforeId'>, id: number) {
  if (!Number.isSafeInteger(id) || id <= 0 || id >= Number.MAX_SAFE_INTEGER) throw new Error('Invalid Fleet evidence ID');
  const [row] = journal.historyBeforeId(id + 1, 1);
  if (!row || row.id !== id || row.symbol !== 'BTC' || !knownKinds.has(row.decision) ||
      !label.test(row.bot_id) || row.bot_id.startsWith('agent-') || !label.test(row.strategy_id)) throw new Error('BTC Fleet evidence is unavailable');
  const asOfMs = evidenceTimeMs(row.time);
  if (!Number.isFinite(asOfMs)) throw new Error('Invalid Fleet evidence time');

  const facts: Fact[] = [];
  const add = (field: string, value: Fact['value']) => {
    const fact = { evidenceId: `fleet-decision:${id}:${field}`, field, value };
    facts.push(fact);
    return fact;
  };
  const decision = add('decision', row.decision);
  const strategy = add('strategy', row.strategy_id);
  const inputs = row.inputs?.evidenceVersion === 1 ? row.inputs : undefined;
  const recordedStage = inputs?.stage;
  const stage = typeof recordedStage === 'string' && knownStages.has(recordedStage) ? add('stage', recordedStage) : null;
  const receivedMs = evidenceTimeMs(inputs?.bookReceivedAt);
  const bookPublishedMs = inputs?.bookPublicationTimeMs;
  const quoteObservedByDecision = Number.isFinite(receivedMs) && receivedMs <= asOfMs &&
    (bookPublishedMs == null || (typeof bookPublishedMs === 'number' && Number.isSafeInteger(bookPublishedMs) && bookPublishedMs > 0 && bookPublishedMs <= receivedMs));
  const statsPublishedMs = inputs?.statsPublicationTimeMs;
  const statsObservedByDecision = typeof statsPublishedMs === 'number' && Number.isSafeInteger(statsPublishedMs) && statsPublishedMs > 0 && statsPublishedMs <= asOfMs;
  const fields = fieldNames.map(field => {
    const value = inputs?.[field];
    const scoped = field === 'bestBid' || field === 'bestAsk' ? quoteObservedByDecision :
      field === 'mark' || field === 'fundingRate' ? statsObservedByDecision : true;
    return { field, fact: scoped && boundedNumber(value) ? add(field, value) : null };
  });
  if (quoteObservedByDecision) add('book-received-at', new Date(receivedMs).toISOString());
  if (statsObservedByDecision) add('stats-published-at', new Date(statsPublishedMs).toISOString());
  if (row.side === 'buy' || row.side === 'sell') add('side', row.side);
  if (boundedNumber(row.price) && row.price > 0) add('decision-price', row.price);
  if (boundedNumber(row.quantity) && row.quantity >= 0) add('decision-quantity', row.quantity);

  const rawChecks = Array.isArray(row.risk_checks) ? row.risk_checks.slice(0, 32) : [];
  const checks: Fact[] = [];
  for (const [index, check] of rawChecks.entries()) {
    if (typeof check?.check === 'string' && label.test(check.check) && typeof check.pass === 'boolean') {
      checks.push(add(`check:${index}:${check.check}`, check.pass));
    }
  }
  const failedChecks = checks.filter(check => check.value === false);
  return { version: 1, scope: 'recorded-btc-fleet-decision', asOf: new Date(asOfMs).toISOString(), journalId: id,
    botId: row.bot_id, completeness: (row.risk_checks == null || Array.isArray(row.risk_checks)) &&
      rawChecks.length === checks.length && (row.risk_checks?.length ?? 0) === checks.length ? 'bounded' : 'partial',
    answer: { decision, strategy, stage, failedChecks, fields }, facts };
}
