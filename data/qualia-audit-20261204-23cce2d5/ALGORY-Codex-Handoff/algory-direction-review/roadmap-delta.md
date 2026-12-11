---
qualia: writeup
---

# Roadmap delta for the first falsifiable BTC decision

Pinned source: `1429675713a9afb08bd8ed291252715b0875d5ca`. The numbers in parentheses are the exact source lines in [`docs/BTC_ROADMAP.md`](https://github.com/vishal360/a-bot-and-a-dream/blob/1429675713a9afb08bd8ed291252715b0875d5ca/docs/BTC_ROADMAP.md), so the published status is recoverable without interpreting the new classification. **Keep** preserves the requirement; **revise** changes scope or acceptance; **move** changes ordering, without waiving the gate; **remove** drops a default commitment; **investigate** requires evidence before committing resources. Proposals below do not mark any upstream item complete.

## P0: Revise, separate feasibility from qualification

P0a has no open checkbox. Keep its evidence-lane distinction. Under P0b and P0c:

| Source line / open item | Disposition and relation to first result |
|---|---|
| 111 Mechanics scoring must enter trial registry | **Keep.** Register every scored comparison, including failures; generated conformance tests alone do not score markets. |
| 132 Longer continuous depth | **Revise (Carbon 4).** Decouple `LighterStream.tick()` 5s `market_stats` disconnects first [[claim:C-4985bcf054e2]], and scope continuous Lighter depth (`72 h–14 d`) to Stage B execution-cost conformity rather than Sharpe discovery (`2,882 h` required for 80% chance of 30 breakout trips) [[claim:C-83aaaeca3044]]. |
| 181 Align funding coverage | **Keep.** Require complete final rows covering actual exposure and the whole exact decision window. |
| 184 Funding boundary, ordering, precision, finality | **Keep.** Establish which policy reproduces venue semantics; unresolved tie cases keep that economic result provisional. |
| 185 Account-level funding settlement | **Keep.** Public arithmetic cannot clear this requirement. Obtain authorized operator-side corroboration separately; no account access in this review. |
| 187 Effective account route and measured costs | **Revise.** Separate authorized account routing verification from public displayed depth and bounded latency sensitivity. Freeze size and all friction assumptions where defensible. |
| 192 Optional Nautilus mechanics tape | **Investigate.** First compare exact events with a small independent oracle. Adopt the Nautilus adapter only if it settles an unmatched material case or wins a comparable workload. |

## P1: Revise, justify a useful sample before freeze

| Source line / open item | Disposition and relation to first result |
|---|---|
| 217 Pre-registration, cadence/size/tier, funding, benchmarks, uncertainty/risk and fresh holdout | **Revise (Carbon 4).** Apply `carbon4-critical-fixes.patch` (`materialChecks` dual-hash fix, `-rN` & `50,000` capture provenance, `unmarkableBoundaries` pre-admission refusal) [[claim:C-64677058ab85]] and split P1 into Stage A multi-year bar falsification + Stage B Lighter execution conformity [[claim:C-1a73724d1362]]. |
| 224 Causal bar-native rule, recursion, funding, depth | **Keep.** Current fixed rule needs prefix invariance and execution inputs; recursive checks apply only after a causal recursive feature is proposed. |
| 225 Independent continuous coverage and evaluator/Paper reconciliation | **Keep + Repair (Carbon 4).** Add book-cleared liquidity replenishment, `$10` `min_quote_amount`, `<= 90%` capital sizing cap, and 1s retry spacing to `evaluateBtcExecution` so P1 and `Paper` agree [[claim:C-baee89306edf]] [[claim:C-a69513d1b83d]]. |
| 226 Benchmarks, risk, exposure-matched null and attempts | **Revise (Carbon 4).** Start `fundedLong` after the 25h warmup, enforce `minimumTrades >= 25`, and replace simultaneous raw-dollar dual hurdles (`< 1%` 30d–90d power at `1.65` excess Sharpe) with an exposure-matched benchmark + cumulative `ResearchTrials` multiplicity adjustment [[claim:C-1a73724d1362]] [[claim:C-45ef69aeaf08]]. |
| 227 Reviewed production scored runner | **Keep.** Bind independent custody/qualification receipts before one-use admission, then use exact verified bytes after commit; a post-admission crash cannot reopen custody. |
| 232 One holdout | **Keep.** Frozen rules, one opening; reject, inconclusive, or pass. Insufficient usable data stays flat; redesigned trials need fresh custody. |

## P2: Keep, conformance early and promotion later

| Source line / open item | Disposition and relation to first result |
|---|---|
| 237 Same inputs and policy as Paper, including restart and funding | **Keep + Repair (Carbon 4).** Fix `Paper.prepare` (`agentOpen`) and `FleetManager.rebuildOpenNotional` subtracting exit proceeds instead of proportional entry cost basis, and add book-cleared replenishment to `paper_liquidity` [[claim:C-a69513d1b83d]] [[claim:C-baee89306edf]]. |
| 238 Strict candidate promotion manifest | **Move.** Review fixture refusal now, require exact qualified manifest before forward admission; historical feed acceptance still cannot replace capture qualification. |
| 239 Forward paper through `Paper.submit` | **Keep.** After holdout and approved release conditions; include idle windows, faults and open exposure. |
| 240 Fleet deployment card and frozen-metric tracking | **Move.** First show qualification and explicit unknowns read-only. Wire session/deployment UI only when P2 qualifies. |
| 241 Forward reconciliation and frozen band gate | **Keep.** No advancement on material unexplained divergence, missing evidence or underpowered observation. |

## P3: Revise, deterministic workflow first

| Source line / open item | Disposition and relation to first result |
|---|---|
| 251 Connected workflow and durable failure handling | **Revise.** One deterministic queue and typed immutable receipt; keep pinned registry identity and crash/cancel/retry checks; no provider needed for the first decision. |
| 252 Four specialists, worker and order authority | **Remove** the four-role commitment as a prerequisite. **Keep** deterministic worker and trusted order/risk ownership. Bring roles back individually only for demonstrated value. |
| 253 First researcher/reviewer release and safeguards | **Move.** Start sealed deterministic review; external analyst after measured superiority on blind labels with abstention. Keep proposal-time/receipt cutoffs and no access to writes or holdouts. |
| 256 Real trial/paper evidence and authorized reruns | **Keep.** Add typed reference/readback early; never make a rerun of an opened holdout fresh evidence. |
| 257 Chart workflow and cross-view reports | **Move.** Minimal source/gap/cost/decision readout now; chart UI integration once qualified records exist. |
| 258 Real analyst dispatch budgets and baseline comparison | **Move.** Only after deterministic false-approval baseline and actual provider availability; reserve/reconcile spend per durable attempt. |
| 259 Citation/Unknown gate and analyst comparison | **Keep.** Provenance and omissions count; deterministic evidence remains the baseline, and unsupported claims cannot produce authority. |

## P4: Move, only after a qualified reference policy

| Source line / open item | Disposition and relation to first result |
|---|---|
| 263 Paired deterministic-versus-model veto | **Move.** Forecast or veto diagnostics may run on fixtures; defer the economic claim until a qualified paired forward-paper design, common windows, costs and foregone winners. |
| 264 Challenger loop | **Move.** Champion first; retain frozen forward windows, single use, attempt budgets and no autonomous deployment. |
| 269 Optional extra skills/context/forecasts | **Investigate.** Add only in response to a named failed check; compare low-cost volatility/risk baselines and record abandoned variants. |
| 270 Keep champion unless challenger passes; unmeasurable allowed | **Keep.** No challenger on an unqualified champion; no promotion from inadequate exposure. |

## P5: Move, exercise safe failure now

| Source line / open item | Disposition and relation to first result |
|---|---|
| 275 Versioned signed champion approval | **Move.** Fixture hash/signature proof may precede economics; real enrollment/activation after qualification and explicit operator authority. |
| 276 Audited one-action rollback | **Keep.** Exercise atomic park with expired predecessor early, without automatic activation or weaker inherited bounds. |
| 277 One-slot operator release record and recovery | **Move.** Preserve fail-closed state tests; production integration follows evidence, backup and operator controls. |

## P6: Revise, front-load portable offline recovery

| Source line / open item | Disposition and relation to first result |
|---|---|
| 281 Independent restore, watchdog, alerts | **Move earlier.** A sealed clean-directory drill and failure-injection evidence protect the trial; a separate host is still needed for the production gate. |
| 282 Signer vectors and scoped testnet | **Move.** Offline official vectors when rights and version are pinned; authorized authenticated venue work only after viable research. |
| 283 Aggregate risk/reservations, reduce-only, halt/flatten | **Keep.** Offline invariants before authority; no live inference from tests. |
| 284 Unknown order, duplicate, partial, race, outage and flatten drills | **Keep.** Synthetic restart/intent checks now; authorized venue reconciliation later. |
| 285 Security/supervision and separate-host restore | **Keep.** Evidence/custody and backups now; host supervision, protections and incident runbooks before active operation. |
| 286 All drills gate | **Keep.** Offline success does not clear venue-facing drills. |

## P7: Keep gated, no resource allocation now

| Source line / open item | Disposition and relation to first result |
|---|---|
| 291 Forward economics, ops/testnet, bounded authorized loss | **Keep.** These are independent prerequisites, any failure keeps the slot parked. |
| 292 Bounded authorized live pilot and reconciliation | **Move.** No funded pilot from this review; only run under the approved mandate after all gates. |

## P8: Keep gated, no work beyond preserving rollback

| Source line / open item | Disposition and relation to first result |
|---|---|
| 296 Repeat prospective evidence and measured capacity | **Keep.** Revalidate every scale step and never count repeated slices of one tape as independent. |
| 297 Size-by-size costs, drawdown, decay, reliability and expansion | **Move.** Maintain halt/rollback; scale or add venue only after evidence at the previous mandate and a new qualification. |

## Ordering

See [Carbon 4 master playbook](carbon4-master-playbook.md) for exact build steps, test commands, and hard stop rules across every P0–P8 item. Run Wave 1 (`carbon4-critical-fixes.patch` + evaluator `v4` + `< 1`-day `trials_meta.workspace_id` Workbench portability fix [[claim:C-64677058ab85]] [[claim:C-90e7e83cc769]]) and Wave 2 (Stage A multi-year historical falsification [[claim:C-ad720ce9d251]] [[claim:C-45ef69aeaf08]]) first: if no pre-declared causal rule survives locked `2024–2025` validation net of `5 bps` friction, stop flat immediately with zero wasted capture or operations spend. Before using P3–P6, also close the `'unknown-answerable'` reviewer loophole, `'gemini'`-only / `24 h` shadow-veto crash, P5 9-to-16-day release disarm gap & limit ratchet, and P6 `bigint` notional overflow & synchronous rejection lockout [[claim:C-576ee09722c4]] [[claim:C-7ec04ba467f3]].
