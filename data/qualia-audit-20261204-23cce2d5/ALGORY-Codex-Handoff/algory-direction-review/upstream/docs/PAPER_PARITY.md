# P2 BTC paper-versus-research execution parity (offline)

This tool compares what the local **Paper** engine actually recorded against an
independent, declarative **research** expectation, fact by fact, in exact integer
atoms. It is offline evidence only. **No output is a release, promotion,
live-readiness or acceptance pass**: every report carries
`release: { eligible: false, acceptancePass: false }`, including an exact match.

Scope: Lighter BTC perpetual market 1, paper account `paper-mainnet`. ALGORY remains
the sole ledger, risk and release authority. The tool reads no secrets, makes no
network or venue calls, takes no trade actions and never opens the operator
database (`data/terminal.sqlite`).

## Files

| File | Role |
| --- | --- |
| `src/paper-parity.ts` | Pure comparator and strict trace validation. Imports only `node:crypto`. |
| `src/paper-parity-paper.ts` | Read-only adapter: persisted Paper records to a sanitized observed trace. |
| `src/paper-parity-fixture.ts` | BTC fixture: declarative expectations, offline venue stub, real-Paper runner. |
| `scripts/paper-parity.ts` | CLI. |
| `tests/paper-parity.test.ts` | Comparator: exact, explained, unknown, divergent and boundary cases. |
| `tests/paper-parity-fixture.test.ts` | Real Paper runs, repeatability, provenance, DB guard and CLI. |

## Which engine produces the observed side

The observed side comes from the **real existing `Paper` engine**
(`src/paper.ts`, `Paper.order` -> `Paper.submit`), not from the replay engine.
Paper is the persisted ledger authority; `replayStrategy` keeps fees and prices
as floating USD, so a replay adapter could only report those facts as unknown.

The runner:

1. Creates a fresh `mkdtemp` directory under the OS temp root and refuses any other
   path, an existing file (`fixture.sqlite`, `-wal`, `-shm`, `-journal`), symlinks,
   and anything under `data/`. After opening, it checks that only the four `Store`
   tables exist and the audit table is empty.
2. Injects Paper's existing `request` parameter with a stub that serves only the static
   fixture `orderBookDetails`, `orderBookOrders` and `fundings` responses. The report
   records every served path. A test refuses any attempt to use the process network.
3. Builds the store the same way the existing Paper tests do (`Operations`,
   `ExecutionRisk`, `Paper`), sets capital 10,000, `feeBps` 2, `latencyMs` 0 and
   allocation 100%, then activates the paper session.
4. Submits the plan through `Paper.order`, waiting 1.05 s between orders because
   Paper's single-flight matcher requires 1 s. It then repeats the last order ID
   and checks that zero new audit rows appear (an idempotent read, not a new attempt).
5. Settles funding through the real `PaperFunding.refresh`, using the public
   `Paper.settleFunding(now)` parameter with `now` = fill hour + 2 h. **The system
   clock is not modified**, but the funding row's hour and `recordedAt` are 1 to 2 hours
   ahead of wall-clock time. A guard waits for the next hour when fewer than 45 s
   remain, and the run aborts if fills straddle an hour.
6. Reads the trace back with `observedTraceFromPaperStore`, compares, closes the
   database and deletes the directory (`run.fixtureDb.removed`).

### Restart and funding rehearsal

```powershell
bun scripts/paper-parity.ts fixture --profile persistent-liquidity --restart
```

The restart variant closes and reopens the temporary SQLite database twice. It first restarts with an open position and consumed ask depth, before the next add attempt. Recovery rotates the worker generation, pauses the session and preserves the exact parity trace. The fixture explicitly reactivates Paper for the remaining attempts. It restarts again after funding is persisted and requests the same finalized funding boundary. The retry must add zero funding rows and zero funding audit rows. `run.restartChecks` records both trace comparisons and the replay counts. The December 3 Windows run matched the independent persistent-liquidity expectation exactly. This rehearsal uses fixture data to verify recovery before any prospective candidate runs.

The retained Windows report `data/btc-paper-restart-parity-20261203-002202.json` matched 89 of 89 facts. SHA-256 `55da2a509feee0cb7192e369172b4c3d87091644fc0be626c4962211eb41516c`.

### Persisted record provenance

Every observed fact comes from a persisted record, and `provenance` in the run
output names each one:

| Trace fact | Source record |
| --- | --- |
| attempt order facts, outcome, effect, leverage, canceled remainder, execution legs | `paper_orders` payload (rowid + SHA-256) |
| filled size, quote, fee (+ liquidation fee) | `fills.payload.settlement` (rowid + SHA-256) |
| market id / precision check | `paper_observations.market` |
| consumed-liquidity policy evidence | prior `paper_orders.executions`, cross-checked against `paper_liquidity` |
| lifecycle ordering | `audit` ids for `PAPER_ORDER_CLAIM`, `PAPER_ORDER_RESERVED`, `MAINNET_PAPER_FILL`, `PAPER_ORDER_TERMINAL`, `PAPER_FUNDING_SETTLED` |
| funding events | `paper_funding` via existing `readPaperEvents` (rowid + event SHA-256) |
| totals | existing `paperBalance` replay of fills and funding |

`paper_orders` uses `INSERT OR REPLACE`, so its rowid reflects the last write
(terminal order), not claim order. Lifecycle ordering therefore uses audit ids.

## Trace format (`algory.paper-parity.trace.v1`)

Both sides use the same schema. Validation is strict: unknown fields, URLs,
non-canonical integers (`01`, `-0`, `1.5`, JSON numbers), duplicate intent/attempt
keys or client IDs, and oversized arrays are rejected with exit code 64.

Units:

* size atoms: `10^-sizeDecimals` BTC (declared venue precision, fixture 5)
* price atoms: `10^-priceDecimals` USDC (fixture 2)
* micros: `10^-6` USDC for quote, fee and funding
* funding value atoms: `10^-8` USDC per BTC (Lighter hourly `value`)
* `requestedQuantity`: canonical decimal string, because a request can itself break
  venue precision (the `trim-long#1` rejection)

Each fact is either a value or `{ "unknown": "reason" }`. The adapter writes unknown
whenever a record does not expose a fact. It never infers economic values. A
rejected or canceled order reports zero quote and fee only when its terminal status
and the absence of a fill row agree (Paper's own recovery invariant).

**Alignment.** Attempts are matched by stable client intent plus attempt identity
(`intentId`, `attempt`). The Paper order ID encodes both as `pp-<intentId>-<attempt>`.
A retry is a new attempt with a new ID. A repeat of the same ID is an idempotent
read and creates no attempt.

## Comparison

The comparison runs in a fixed order, and the first divergence is the first entry:

1. Venue identity and precision. A mismatch stops the comparison because atoms at
   different precision cannot be compared.
2. Opening position, then attempts in expected order. Missing or extra attempts and
   a rebound client order ID are `alignment` divergences.
3. Lifecycle sequence (first mismatching index).
4. Funding events by ordinal: position, value, direction, payment.
5. Totals: fees (including liquidation fees), funding, final position.
6. Integrity checks reported by either trace.
7. Arithmetic identities in each trace: legs sum to filled size, filled plus canceled
   equals requested, fees and funding sum to totals, opening plus signed fills equals
   final position. These run on the expected trace, on the expected trace with each
   declared policy applied, and on the observed trace. They catch fixture typos and
   adapter drift.

Fact applicability depends on the outcome. Rejected attempts compare
`rejectCategory`, zero fills, zero quote and fee, and no legs. They do not compare
effect, leverage or remainder, because Paper may reject before it computes them.
Other outcomes compare effect, leverage, filled, canceled, quote, fee and legs.

Outcomes: `filled`, `partial` (Paper `partial-canceled`), `no-fill` (IOC found no
eligible depth), `canceled` (local cancel), `rejected`. Reject categories come from
an exact table of Paper message prefixes (`PAPER_REJECT_CATEGORIES`). An unmapped
message is unknown.

### Traced policy differences

The expected side may declare a named `policyDifferences` entry with evidence and
override values. The only policy kind so far is `persistent-consumed-liquidity`.
Paper keeps simulated consumption fenced per market, side and price across
snapshots and restarts (`paper_liquidity`). The research replay engine clears
consumption on a new snapshot.

A difference is **explained** only when all of these hold:

* the observed trace carries consumed-liquidity evidence for that attempt that
  equals the declared evidence exactly (status `verified`), and
* the observed value equals the declared override for that exact fact.

Otherwise the difference is unexplained. Evidence that is not exposed gives
`unknown`, not explained. A verified policy whose predicted effect is absent is an
unexplained contradiction. Every explained difference stays listed as a divergence;
nothing is dropped or reclassified as equal.

### Status and exit codes

| Status | Rule | Exit |
| --- | --- | --- |
| `exact-match` | every compared fact equal (`parityPass: true`) | 0 |
| `explained-divergence` | only verified policy differences | 3 |
| `inconclusive` | at least one unknown, no unexplained | 2 |
| `fail` | any unexplained divergence (dominates) | 1 |
| input/usage error | malformed trace or arguments | 64 |

## BTC fixture scenario

Fixture market metadata (the repository's existing BTC test shape, **not** captured
venue metadata): market 1, size 5 and price 2 decimals, minimum base 0.00020 and
minimum quote 10, initial/maintenance/closeout margin fractions 500/300/200.

One static depth snapshot is served for every observation:
asks 0.03 @ 100000.00, 0.04 @ 100005.55, 1.0 @ 100600.00;
bids 0.025 @ 99990.10, 0.05 @ 99980.05, 1.0 @ 99400.00.
The third level on each side is outside the 50 bps IOC collar.
Funding: one hour, value 1.23456789, longs pay.

Hand-derived research expectation (`buy` quote rounds up, `sell` quote rounds down,
fee = ceil(notional x 2 / 10000), funding floored against the account). Leg products
are size atoms x price atoms, in units of 10^-7 USDC:

| Attempt | Request | Legs (price atoms x size atoms) | Outcome | Quote micros | Fee micros |
| --- | --- | --- | --- | --- | --- |
| open-long#1 | buy 0.05001 market, 5x | 10000000x3000 + 10000555x2001 = 50011110555 | filled | ceil(5001111055.5) = 5001111056 | ceil(1000222.2111) = 1000223 |
| add-long-limit#1 | buy 0.02 limit 99995.00 | none eligible | no-fill, 2000 canceled | 0 | 0 |
| add-long#1 (research) | buy 0.05 market, 5x | 10000000x3000 + 10000555x2000 = 50001110000 | filled | 5000111000 | ceil(1000022.2) = 1000023 |
| add-long#1 (Paper policy) | same | 10000555x1999 = 19991109445 | partial, 3001 canceled | ceil(1999110944.5) = 1999110945 | ceil(399822.1889) = 399823 |
| trim-long#1 | sell 0.000001 market | none | rejected `venue-precision` | 0 | 0 |
| trim-long#2 | sell 0.04001 market | 9999010x2500 + 9998005x1501 = 40004530505 | filled, reduce | floor(4000453050.5) = 4000453050 | ceil(800090.6101) = 800091 |

Funding: research holds 6000 size atoms, so the payment is
floor(-6000000 x 123456789 / 10^10) = -74075. Paper holds 2999, so the payment is
floor(-370246910211000 / 10^10) = -37025. Totals: research fees 2800337, Paper
fees 2200137.

Results on the real Paper engine:

* `--profile research`: `explained-divergence`. The first divergence is
  `outcome/explained:add-long-persistent-consumed-liquidity` at `add-long#1`. There are
  11 explained differences (that attempt, the funding event and the totals), 0
  unexplained and 0 unknown, and the policy is verified against the persisted legs.
* `--profile persistent-liquidity`: `exact-match` on all 89 compared facts.
* `--paper-fee-bps 3` against either profile: `fail`. The first divergence is the
  `open-long#1` fee, 1000223 expected and 1500334 observed.

## CLI

```sh
bun run scripts/paper-parity.ts                                   # research profile, JSON run report
bun run scripts/paper-parity.ts --profile persistent-liquidity --format text
bun run scripts/paper-parity.ts --paper-fee-bps 3 --format text   # deliberate divergence
bun run scripts/paper-parity.ts expected --profile research > expected.json
bun run scripts/paper-parity.ts compare expected.json observed.json --format text
```

`compare` accepts any two sanitized traces up to 8 MiB each. It refuses symlinked
paths and never writes files. The fixture run prints its report, the observed trace,
both trace SHA-256 digests, provenance and run diagnostics to stdout. Traces and
reports are byte-identical across runs. Provenance hashes and audit details include
wall-clock times and UUIDs, so they differ between runs by design.

Use `persistent-liquidity` for the policy adopted by BTC evaluator v2. The
`research` fixture remains a deliberate replenishment comparison that exercises
the explained-divergence result. This establishes the effect of the policy using
independent expectations and the Paper ledger. The evaluator and Paper still need
a paired run on common qualified inputs. [BTC evaluator](BTC_EXECUTION_EVALUATOR.md)

## Limits

* Only Paper REST-depth mode with `latencyMs` 0 is exercised. Stream mode, latency
  re-observation, protection and liquidation orders, bot and agent sources, and
  restart mid-order are not covered by this fixture.
* Funding is settled with a future `now` argument (see step 5). Venue funding
  timing, ordering and finality are not verified.
* Lifecycle comes from audit detail strings. If their format changes, the lifecycle
  becomes unknown (inconclusive). A missing fact is never guessed.
* Paper charges its configured simulated `feeBps`. Manual paper exposes the published regular IOC profiles under **Simulation assumptions & limitations**. Changing the fee profile requires a paused, flat paper session and writes a local audit entry. Existing fills preserve their original fees. The CLI comparison uses its explicit fixture fee. Cash, margin and realized P&L are outside the comparator. [Lighter trading fees](https://docs.lighter.xyz/trading/trading-fees)
* Per-market totals are unknown when the account holds other markets.
* The research expectation is declarative. It is not produced by `replayStrategy`,
  and no replay-engine adapter is included.
* Fixture precision (5/2) follows the repository tests. Confirm real BTC market
  precision against captured metadata before treating any value as venue-faithful.
* The testnet adapter, testnet bridge and execution coordinator are not imported.
  No signer is involved.
