import { mkdirSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { Store } from './store';
import { Vault } from './vault';
import { Operations } from './operations';
import { LighterMarkets } from './lighter';
import { ExecutionRisk } from './execution-risk';
import { readiness } from './readiness';
import { Paper } from './paper';
import { createLighterMainnetVenue } from './venue-lighter';
import { LIGHTER_MAINNET, guardLighterHosts, guardVenueFetch } from './venue-identity';
import { replayCapture } from './lighter-evidence';
import { readFleetReleaseRecord } from './fleet-btc-deployment';
import { btcFleetEvidenceBrief } from './fleet-evidence-brief';
import { workbenchView } from './agent-workbench-view';
import { readWorkbenchBtcDevelopment } from './workbench-btc-evidence';
import { readBtcDevelopmentReview } from './workbench-btc-review';
import { readVerifiedBtcDevelopmentProviderReview } from '../scripts/workbench-btc-role-dispatch';
import { ActionError, WorkbenchActions, readBoundedJson } from './agent-workbench-actions';
import { listNamedWorkspaces } from '../research/workbench/src/workspace';
import { PaperUpdates } from './paper-updates';
import { DecisionJournal } from './journal';
import { FeedHealthGuard } from './feed-health';
import { StrategyRegistry } from './strategies/registry';
import { builtinStrategies } from './strategies/builtin';
import { researchStrategies } from './strategies/research';
import { FleetManager } from './fleet';
import { loadPromotionGate } from './promotion';
import { DataEngine } from './data-engine';
import { AgentRuntime } from './agent-runtime';
import { TelegramAlerter } from './alerts';
import { HealthMonitor } from './health';
import { DbBackup } from './backup';
import { ResearchJobs } from './research-jobs';
import { ResearchTrials, trialsPath } from './research-trials';
import { ResearchLabTrials } from './research-lab-trials';
import { readBtcDatasetCatalog } from './btc-dataset-catalog';
import { readBtcResearchReplay } from './btc-research-replay';
import { readBtcTradeFlowEvidence } from './btc-trade-flow-evidence';
import { registeredFleetReplay, registeredLegacyBacktest } from './research-trial-lanes';
import { createOperatorSession, isTightenOnlyRoute, OPERATOR_HEADER } from './operator-session';
// First statement: reads the operator token digest and removes both operator env keys before any service exists.
const operatorSession = createOperatorSession();
mkdirSync('data', { recursive: true });
const store = new Store('data/terminal.sqlite');
// Fixed lab root (server cwd data/lab); requests only ever supply a validated workspace NAME.
const workbenchActions = new WorkbenchActions(resolve('data/lab'));
const operations = new Operations(store, new Vault('data/vault.key'), guardLighterHosts(LIGHTER_MAINNET, fetch));
const executionRisk = new ExecutionRisk(store);
// All Lighter access goes through the mainnet venue; the old testnet host is refused, so the testnet market panel reports disconnected (Phase 2 decision).
// Paper's REST reads get the same origin pin and redirect 'error' as LighterMarkets; the golden runs on its own fixture request.
const venue = createLighterMainnetVenue({ store, request: guardVenueFetch(LIGHTER_MAINNET, fetch), stream: { marketStats: true, tradeEvidence: true, onUpdate: () => {
  paper.onFeedUpdate();
  updates.request();
  void paper.monitor().then(() => updates.request()).catch(() => {});
} } });
const feed = venue.marketData;
const paper = new Paper(store, venue);
const updates = new PaperUpdates(() => paper.status());
const journal = new DecisionJournal(store);
// Durable data engine: continuously export terminal captures to data/archive before the
// evidence ring evicts them (docs/DATA_ENGINE.md). Recording itself keeps rolling via
// capture roll in lighter-stream.ts, so a capacity-limited capture never ends recording.
// Index hashing is deferred to bounded background batches so startup does not block on it.
const archive = feed.evidence ? new DataEngine(store, feed.evidence, { root: 'data/archive', keepBytes: 8 * 1024 * 1024 * 1024, deferIndexVerification: true }) : null;
archive?.start();
const strategyRegistry = new StrategyRegistry();
for (const strategy of [...builtinStrategies, ...researchStrategies]) strategyRegistry.register(strategy);
const researchJobs = new ResearchJobs(store, strategyRegistry);
// Shared research trials registry (docs/RESEARCH_TRIALS.md). If it cannot open, paper and
// feed paths are unaffected but every new scored research evaluation is refused (fail closed).
let researchTrials: ResearchTrials | null = null;
try { researchTrials = new ResearchTrials(trialsPath(process.cwd())); }
catch (error) { console.error(`Research trials registry unavailable; scored research refused: ${(error as Error).message}`); }
try { researchTrials?.reconcileDeadOwners({ recordedBy: 'server-startup-reconcile' }); }
catch (error) { console.error(`Research trials startup reconcile failed: ${(error as Error).message}`); }
const researchLab = new ResearchLabTrials(store, strategyRegistry, researchJobs, researchTrials);
setInterval(() => { try { researchLab.sync(); } catch { /* retried next tick */ } }, 2000);
const feedGuard = new FeedHealthGuard(store);
const promotion = loadPromotionGate('research/promotions.json', 'research/spa_verify.py');
const fleet = new FleetManager(store, paper, feed, journal, strategyRegistry, feedGuard, { onWatchChange: () => { void paper.refreshWatched().catch(() => {}); } }, undefined, promotion);
fleet.start();
archive?.start();
feed.start();
void paper.refreshWatched().catch(() => {});
setInterval(() => { void paper.refreshWatched().catch(() => {}); }, 1000);
const markets = new LighterMarkets(guardVenueFetch(LIGHTER_MAINNET, fetch));
void markets.refresh();
setInterval(() => void markets.refresh(), 10000);
// Synthetic fills remain a legacy demo only; never advance them as market data.
// A restart never silently resumes runners, even though the emergency latch persists.
store.set('bots', store.get('bots').map((b: any) => ({ ...b, status: store.get('halted') ? 'halted' : 'paused' })));
// Shadow persistence is handled by the AgentRuntime constructor (opt-in via
// enable({ persist: true }) — journal-only, no orders; execution latches stay session-only).
const agents = new AgentRuntime(store, journal, () => {
  try {
    const feedStatus = feed.status();
    const equity = paper.status().analytics.equity;
    const out: { symbol: string; mark: number; fundingRate: number | null; equity: number | null; time: string }[] = [];
    for (const b of (feedStatus.books ?? []).slice(0, 2)) {
      const quote = feed.read(b.market.market_id);
      if (!quote || !quote.receivedAt || !quote.bids.length || !quote.asks.length) continue;
      out.push({ symbol: b.market.symbol, mark: (quote.bids[0].price + quote.asks[0].price) / 2,
        fundingRate: quote.stats?.fundingRate ?? null, equity, time: quote.receivedAt });
    }
    return out;
  } catch { return []; }
}, fetch);
// Context comes from the feed's OWN watched books (not the venue-wide market list).
agents.start();
const alerter = new TelegramAlerter(store, journal, fetch, {
  partners: {
    gateStatus: () => agents.status().execution,
    digestLines: () => {
      const g = agents.status().execution, h = health.status(), b = dbBackup.status(), r = agents.status().requests;
      const hit = g.stats.hitRate === null ? 'n/a' : `${(g.stats.hitRate * 100).toFixed(1)}%`;
      return [
        `Promotion gate: ${g.stats.correct}/${g.stats.graded} graded, hit ${hit}, ${g.stats.distinctDays} day(s) — ${g.unlocked ? 'UNLOCKED' : 'locked'}`,
        `Vault: ${h.checks.map(c => `${c.check}=${c.state}`).join(', ') || 'checks pending'}`,
        `DB backups: ${b.successCount} ok, last ${b.lastRunAt ?? 'never'}`,
        `AI requests today: ${r.used}/${r.cap}`,
      ];
    },
  },
});
alerter.start();
// Vault-health watchdog + evidence-database snapshots (docs/DATA_ENGINE.md).
const health = new HealthMonitor(store, journal, { feedStatus: () => feed.status(),
  durabilityStatus: () => ({ archive: archive?.status(), backup: dbBackup.status() }) });
health.start();
const dbBackup = new DbBackup(store, journal);
dbBackup.start();
store.audit('SERVER_START', 'Local paper control plane; all runners paused or halted.');
const dist = resolve('dist');
const syncLocks = new Set<string>();
const server = Bun.serve({
  hostname: '127.0.0.1', port: Number(process.env.PORT || 3000), maxRequestBodySize: 12 * 1024 * 1024,
  async fetch(req, listener) {
    const port = listener.port;
    const origin = `http://127.0.0.1:${port}`;
    const url = new URL(req.url);
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'" };
    const json = (data: unknown, status = 200) => Response.json(data, { status, headers });
    if (![new URL(origin).host, `localhost:${port}`].includes(req.headers.get('host') || '')) return json({ error: 'Invalid host' }, 403);
    try {
      if (url.pathname.startsWith('/api/')) {
        if (req.method === 'POST' && url.pathname.startsWith('/api/ingest/')) {
          const token = req.headers.get('authorization')?.replace(/^Bearer /, '') || '';
          if (!operations.authorized(token)) return json({ error: 'Invalid ingestion token' }, 401);
          const body = await req.json();
          if (url.pathname === '/api/ingest/fill') return json({ inserted: operations.ingest({ ...body, source: 'imported' }) });
          if (url.pathname === '/api/ingest/heartbeat') { operations.heartbeat(body); return json({ ok: true, halted: store.get('halted') }); }
           if (url.pathname === '/api/ingest/mark') { if (['paper', 'paper-mainnet'].includes(body.account)) throw new Error('External mark cannot overwrite paper feed'); operations.mark({ ...body, source: 'external' }); return json({ ok: true }); }
          return json({ error: 'Unknown ingestion endpoint' }, 404);
        }
        if (req.method === 'POST') {
          const mediaType = req.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
          if (req.headers.get('origin') !== `http://${req.headers.get('host')}` || mediaType !== 'application/json') return json({ error: 'Same-origin JSON requests required' }, 403);
          if (url.pathname === '/api/operator/bootstrap') { const token = operatorSession.redeemBootstrapCode(((await readBoundedJson(req).catch(() => ({}))) as { code?: unknown } | null)?.code); return token ? json({ token }) : json({ error: 'Bootstrap code invalid or expired' }, 401); }
          if (!isTightenOnlyRoute(url.pathname) && !operatorSession.verify(req.headers.get(OPERATOR_HEADER))) {
            // Never forward a caller-selected command to the dispatcher without a session.
            if (url.pathname === '/api/command') {
              const pause = await readBoundedJson(req).catch(() => null) as { action?: unknown; id?: unknown } | null;
              if (pause?.action === 'pause' && typeof pause.id === 'string') {
                // Preserve the stronger halted status until an authenticated reset.
                if (!store.get('halted')) store.command(pause.id, 'pause');
                return json({ ok: true });
              }
            }
            return json({ error: 'Operator session token required. Open the dashboard from the launcher to get an operator session.' }, 401);
          }
          // Synthetic Workbench fixture actions: bounded body (4 KiB), typed actions, fixed subprocess.
          if (url.pathname === '/api/agents/workbench/actions') {
            try { return json(await workbenchActions.execute(await readBoundedJson(req)), 200); }
            catch (error) { return json({ error: error instanceof ActionError ? error.message : 'The Workbench action failed' }, error instanceof ActionError ? error.status : 400); }
          }
          const body = await req.json();
          if (url.pathname === '/api/operator/bootstrap-code') return json({ code: operatorSession.mintBootstrapCode() });
          if (url.pathname === '/api/research/jobs') return json(researchLab.submit(body), 202);
          const cancelResearch = url.pathname.match(/^\/api\/research\/jobs\/([a-f0-9-]{36})\/cancel$/);
          if (cancelResearch) return json(researchLab.cancel(cancelResearch[1]));
          const rerunResearch = url.pathname.match(/^\/api\/research\/jobs\/([a-f0-9-]{36})\/rerun$/);
          if (rerunResearch) {
            if (body.confirm !== 'RERUN RESEARCH') throw new Error('Explicit RERUN RESEARCH confirmation required');
            return json(researchLab.rerun(rerunResearch[1]), 202);
          }
          if (url.pathname === '/api/stats/reset') return json(operations.resetStats(body.confirm));
          if (url.pathname === '/api/paper/session') return json(paper.configure(body));
          if (url.pathname === '/api/paper/fee-profile') return json(paper.setFeeProfile(body));
          if (url.pathname === '/api/paper/baseline-reconcile') return json(await paper.reconcileBaseline(body));
          if (url.pathname === '/api/paper/market') return json(await paper.select(body));
          if (url.pathname === '/api/paper/protection') return json(paper.protect(body));
          if (url.pathname === '/api/paper/leverage') return json(paper.setLeverage(body));
          if (url.pathname === '/api/paper/mainnet-order') return json(await paper.order(body));
          if (url.pathname === '/api/paper/cancel') return json(paper.cancel(body));
          if (url.pathname === '/api/risk/allocation') return json(operations.saveAllocation(body));
          if (url.pathname === '/api/connections/save') return json({ id: operations.saveConnection(body) });
          else if (url.pathname === '/api/lighter/save') { operations.saveLighter(body); executionRisk.invalidate(); }
          else if (url.pathname === '/api/lighter/delete') { operations.deleteLighter(); executionRisk.invalidate(); }
          else if (url.pathname === '/api/lighter/sync') return json(await operations.syncLighter());
          else if (url.pathname === '/api/connections/delete') operations.removeConnection(body.id);
          else if (url.pathname === '/api/connections/sync') {
            if (syncLocks.has(body.id)) throw new Error('Sync already in progress');
            syncLocks.add(body.id); try { return json({ status: await operations.sync(body.id) }); } finally { syncLocks.delete(body.id); }
          }
          else if (url.pathname === '/api/ingestion-token') return json({ token: operations.rotateToken() });
          else if (url.pathname === '/api/fills/import') {
            if (!Array.isArray(body.fills) || body.fills.length > 10000) throw new Error('Expected at most 10,000 fills');
            const count = store.db.transaction(() => body.fills.reduce((n: number, f: any) => n + Number(operations.ingest({ ...f, source: 'imported' })), 0))(); return json({ inserted: count });
          }
          else if (url.pathname === '/api/bots/add') operations.addBot(body);
          else if (url.pathname === '/api/risk/save') operations.risk(body);
           else if (url.pathname === '/api/paper/order' || url.pathname === '/api/paper/flatten') throw new Error('Legacy synthetic execution disabled. Use the separate mainnet paper account.');
          else if (url.pathname === '/api/alerts/acknowledge') operations.acknowledge(body.id);
          else if (url.pathname === '/api/command') { if (body.action === 'start') throw new Error('Synthetic runners disabled; authenticated venue execution not enabled'); store.command(body.id, body.action); }
          else if (url.pathname === '/api/halt') store.halt();
          else if (url.pathname === '/api/reset') { if (body.confirm !== 'RESET') throw new Error('Explicit RESET confirmation required'); store.reset(); }
          else if (url.pathname === '/api/backtest') {
            return json(registeredLegacyBacktest({ trials: researchTrials, body, saveRun: result => store.saveRun(result) }));
          } else if (url.pathname === '/api/promote') return json({ hash: store.promote(body.id) });
          else if (url.pathname === '/api/agents/enable') return json(agents.enable(body));
        else if (url.pathname === '/api/agents/disable') return json(agents.disable());
        else if (url.pathname === '/api/agents/tick') return json(await agents.tick());
        else if (url.pathname === '/api/agents/promote') return json(agents.unlock(body));
        else if (url.pathname === '/api/agents/lock') return json(agents.lock());
        else if (url.pathname === '/api/alerts/test') return json(await alerter.test());
        else if (url.pathname === '/api/fleet/enable') return json(fleet.enable(body));
          else if (url.pathname === '/api/fleet/disable') return json(fleet.disable());
        else if (url.pathname === '/api/fleet/brake') return json(fleet.setEquityBrake(body.pct));
          else if (url.pathname === '/api/fleet/create') return json(fleet.create(body));
          else if (url.pathname === '/api/fleet/update') return json(fleet.update(body));
          else if (url.pathname === '/api/fleet/delete') return json(fleet.delete(body));
          else if (url.pathname === '/api/fleet/start') return json(fleet.startBot(body));
          else if (url.pathname === '/api/fleet/pause') return json(fleet.pauseBot(body));
          else if (url.pathname === '/api/fleet/backtest') {
            const captureId = typeof body.captureId === 'string' ? body.captureId : null;
            if (!/^[a-f0-9-]{36}$/.test(captureId ?? '')) throw new Error('Valid capture ID required');
            const capture = feed.evidence!.export(captureId!);
            return json(registeredFleetReplay({ trials: researchTrials, registry: strategyRegistry, capture, captureId: captureId!, body, saveRun: result => store.saveRun(result as any) }));
          }
          else return json({ error: 'Unknown endpoint' }, 404);
          return json({ ok: true });
        }
        if (req.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
        if (url.pathname === '/api/research/catalog') return json(researchJobs.catalog());
        if (url.pathname === '/api/research/datasets') return json(readBtcDatasetCatalog(resolve('data')));
        if (url.pathname === '/api/research/btc-replay') return json(readBtcResearchReplay(resolve('data')));
        if (url.pathname === '/api/research/btc-trade-flow') return json(readBtcTradeFlowEvidence(resolve('data')));
        if (url.pathname === '/api/research/attempts') return json({ attempts: researchJobs.attempts(url.searchParams.get('jobId') ?? undefined), scope: 'Accepted Research Lab submissions only; not a complete statistical trials ledger' });
        const researchEvidence = url.pathname.match(/^\/api\/research\/jobs\/([a-f0-9-]{36})\/evidence$/);
        if (researchEvidence) return json(researchJobs.evidence(researchEvidence[1], url.searchParams.get('attemptId') ?? undefined));
        const researchJob = url.pathname.match(/^\/api\/research\/jobs\/([a-f0-9-]{36})$/);
        if (researchJob) return json(researchJobs.get(researchJob[1]));
        if (url.pathname === '/api/state') return json(store.snapshot());
        if (url.pathname === '/api/readiness') return json(readiness(paper.status().riskDays));
        if (url.pathname === '/api/risk/execution') return json(executionRisk.status());
        if (url.pathname === '/api/operations') return json(operations.snapshot(paper.currentMarks()));
        if (url.pathname === '/api/paper/session') return json(paper.status());
        if (url.pathname === '/api/paper/risk-days') return json(paper.status().riskDays);
        if (url.pathname === '/api/paper/events') {
          const requestOrigin = req.headers.get('origin'), site = req.headers.get('sec-fetch-site');
          if ((requestOrigin && ![origin, `http://localhost:${port}`].includes(requestOrigin)) || (site && !['same-origin', 'none'].includes(site))) return json({ error: 'Same-origin paper updates required' }, 403);
          return updates.response(headers);
        }
        if (url.pathname === '/api/feeds/lighter') return json(feed.status());
        if (url.pathname === '/api/fleet/release-record') return json(readFleetReleaseRecord(resolve('data/paper-release-records.sqlite')));
        if (url.pathname === '/api/fleet') return json(fleet.status());
        if (url.pathname === '/api/fleet/evidence-brief') {
          const entryId = url.searchParams.get('id');
          if (entryId === null || !/^[1-9]\d{0,15}$/.test(entryId)) throw new Error('Valid Fleet evidence ID required');
          return json(btcFleetEvidenceBrief(journal, Number(entryId)));
        }
        if (url.pathname === '/api/fleet/journal') {
          const botId = url.searchParams.get('botId') ?? undefined;
          const limit = Number(url.searchParams.get('limit') ?? 200);
          const beforeId = url.searchParams.get('beforeId');
          return json({ entries: beforeId === null
            ? journal.list({ botId, limit })
            : journal.historyBeforeId(Number(beforeId), limit, botId) });
        }
        if (url.pathname === '/api/archive') return json(archive ? archive.status() : { enabled: false });
        if (url.pathname === '/api/agents') return json(agents.status());
        if (url.pathname === '/api/agents/activity') return json(agents.activity(Number(url.searchParams.get('limit') ?? 150)));
        if (url.pathname === '/api/agents/workbench/development-review') {
          const trialId = url.searchParams.get('trialId') ?? '', reportSha256 = url.searchParams.get('reportSha256') ?? '';
          if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(trialId) || !/^[a-f0-9]{64}$/.test(reportSha256)) {
            return json({ error: 'A trial ID and report digest are required.' }, 400);
          }
          if (!researchTrials) return json({ error: 'The research registry is unavailable.' }, 503);
          const registry = researchTrials;
          const evidenceRoot = resolve('data/btc-workbench-evidence');
          const reviews = (['deterministic', 'imported', 'provider'] as const).map(method => {
            try {
              return method === 'provider'
                ? readVerifiedBtcDevelopmentProviderReview({ evidenceRoot, registry, trialId, reportSha256 }, resolve('data/btc-workbench-role-dispatch'))
                : readBtcDevelopmentReview(evidenceRoot, registry, trialId, reportSha256, method);
            }
            catch { return { status: 'invalid', method } as const; }
          });
          return json({ reviews });
        }
        if (url.pathname === '/api/agents/workbench') {
          const name = url.searchParams.get('workspace');
          try {
            const lab = resolve('data/lab');
            return json(name === null ? { workspaces: listNamedWorkspaces(lab), catalog: WorkbenchActions.catalog(),
              btcDevelopment: readWorkbenchBtcDevelopment(resolve('data/btc-workbench-evidence'), researchTrials) }
              : { ...workbenchView(lab, name), dashboardWorkers: workbenchActions.workerStatus(name) });
          }
          catch { return json({ error: 'The named fixture workspace is unavailable or failed validation.' }, 400); }
        }
        if (url.pathname === '/api/alerts') return json(alerter.status());

        if (url.pathname === '/api/feeds/lighter/trades') {
          const marketId = url.searchParams.get('marketId');
          if (!marketId || !/^\d{1,10}$/.test(marketId)) throw new Error('Valid marketId required');
          return json({ source: 'public evidence only', continuity: 'unproven', trades: feed.evidence!.recentTrades(Number(marketId)) });
        }
        if (url.pathname === '/api/feeds/lighter/captures') return json(feed.evidence!.status());
        if (['/api/feeds/lighter/capture', '/api/feeds/lighter/replay'].includes(url.pathname)) {
          const id = url.searchParams.get('id') ?? '';
          if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Valid capture ID required');
          const capture = feed.evidence!.export(id);
          return json(url.pathname.endsWith('/replay') ? replayCapture(capture) : capture);
        }
        if (url.pathname === '/api/risk/allocation') return json(operations.allocationPolicy());
        if (url.pathname === '/api/risk/allocation/preview') return json(operations.allocationPreview());
        if (url.pathname === '/api/stats/archives') return json(operations.archives());
        if (url.pathname === '/api/stats/archive') return json(operations.archive(url.searchParams.get('id') || ''));
        if (url.pathname === '/api/markets') return json(markets.state);
        if (url.pathname === '/api/lighter') return json({ config: operations.lighterConfig(), account: store.get('lighterAccount') });
        if (url.pathname === '/api/health') return json({ status: 'ok', liveTrading: false, brokerConnected: false, vault: health.status(), backup: dbBackup.status() });
        return json({ error: 'Unknown endpoint' }, 404);
      }
      if (!['GET', 'HEAD'].includes(req.method)) return json({ error: 'Method not allowed' }, 405);
      const path = resolve(dist, '.' + decodeURIComponent(url.pathname));
      if (path !== dist && !path.startsWith(dist + sep)) return json({ error: 'Forbidden path' }, 403);
      let file = Bun.file(path);
      if (!(await file.exists()) || path === dist) file = Bun.file(resolve(dist, 'index.html'));
      if (!(await file.exists())) return new Response('Build the terminal first: bun run build', { status: 503 });
      return new Response(req.method === 'HEAD' ? null : file, { headers });
    } catch (error) { return json({ error: error instanceof Error ? error.message : 'Request failed' }, 400); }
  }
});
console.log(`A Bot and a Dream: http://127.0.0.1:${server.port} — PAPER ONLY (port ${server.port})`);
console.log(operatorSession.bannerLine(Number(server.port),process.stdout.isTTY === true));
