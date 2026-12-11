/** Disposable child process. Its only external effects are local fixture files. */
import { Database } from 'bun:sqlite';
import { mkdirSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { AgentUsageLedger } from '../../src/agent-usage';
import { canonicalBytes, sha256Hex } from '../../src/paper-release-manifest';
import { captureBtcShadowVetoConsumptionFixture as capture, FIXTURE_PAIR_SCHEMA,
  FIXTURE_TRANSPORT_SCHEMA } from '../../src/btc-shadow-veto-consumption-fixture';

const [dir, mode] = Bun.argv.slice(2);
if (!dir || !['interrupted', 'completed'].includes(mode)) throw new Error('Expected fresh fixture path and run mode');
mkdirSync(dir); // Do not adopt a previous run's decision or ledger.
function persist(name: string, bytes: Uint8Array) {
  writeFileSync(join(dir, name), bytes, { flag: 'wx' });
  return { bytes, sha256: sha256Hex(bytes) };
}
const reservedAt = '2026-01-01T00:00:00.100Z';
const pair = persist('pair.json', canonicalBytes({ schema: FIXTURE_PAIR_SCHEMA, protocolSha256: sha256Hex('crash-gap-fixture-v1'),
  pairId: 'veto', decidedAt: '2026-01-01T00:00:01.000Z', deterministic: 'allow' }));
const db = new Database(join(dir, 'usage.sqlite'), { create: true });
db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL');
const ledger = new AgentUsageLedger(db, JSON.stringify({ version: 'fixture-v1', dailyMicros: 100, models: { fixture: {
  inputMicrosPerMillion: 1000000, outputMicrosPerMillion: 1000000, cachedMicrosPerMillion: 0, reserveMicros: 10,
} } }));
const attempt = db.transaction(() => ledger.reserve(reservedAt.slice(0, 10), reservedAt, 'fixture', 'shadow-crash-fixture', 0))();
const response = persist('response.bin', Buffer.from('{ "action": "block" }\n'));
const transport = persist('transport.json', canonicalBytes({ schema: FIXTURE_TRANSPORT_SCHEMA, pairSha256: pair.sha256,
  reservationId: attempt.id, reservedAt, delivery: { delayMs: 899, responseSha256: response.sha256 } }));
const decision = capture({ pair, response, transport }); // Only in process memory.
ledger.finish(attempt, 'response', { promptTokenCount: 3, candidatesTokenCount: 4, totalTokenCount: 7 });
if (db.inTransaction) throw new Error('Crash point reached before commit');
writeSync(1, JSON.stringify({ stage: 'usage-committed-before-decision-write', pairSha256: pair.sha256,
  transportSha256: transport.sha256, responseSha256: response.sha256, reservationId: attempt.id }) + '\n');
if (mode === 'interrupted') {
  process.kill(process.pid, 'SIGKILL');
  throw new Error('Worker survived kill');
}
persist('decision.json', decision.bytes);
writeSync(1, JSON.stringify({ decisionSha256: decision.sha256 }) + '\n');
db.close();
