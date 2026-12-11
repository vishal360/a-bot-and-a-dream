# Fixed-path cost threshold: assumptions and admission gate

This stage calculates **synthetic examples only**. It does not read or score the historical strategy signals or returns. `cost-stress-fixtures.json` is a set of explicit assumed inputs and known answers; `synthetic-cost-stresses.csv` contains the resulting conditional stresses. The 2, 5 and 10 bps per-side cost points are the proposed assumptions from the earlier admission manifest, not estimates from funding coverage.

For common initial reference capital `E` and the same time window and venue:

- Gross excess `G` is the candidate's gross P&L less the benchmark's gross P&L, divided by `E`, expressed in basis points. Both legs exclude execution costs and funding.
- The candidate and benchmark turnover factors `T_c` and `T_b` are their respective sums of absolute traded notionals divided by `E`, including every executed entry and exit. They are **not trade counts**.
- For each actual settlement event and each portfolio, signed funding cashflow is `-BTC position × venue settlement mark × signed rate`. Positive rates therefore debit a long; negative rates credit it. The signed sum is divided by `E` and multiplied by 10,000 for funding in bps. Subtract the benchmark funding from the candidate funding to obtain `F`.
- With the same all-in one-way cost `c` in bps applied to each leg, fixed-path paired net excess is `G + F - c × (T_c - T_b)`. When the differential turnover is nonzero, the algebraic zero is `(G + F) / (T_c - T_b)`. Only nonnegative cost roots are reported.

This is a **conditional fixed-notional, noncompounded attribution**, not an exact equity-dependent backtest. If transaction costs change future available equity, position sizes, traded notionals or funding exposures, an admitted engine must recompute the entire paired path at each cost level and solve or bracket a root on those recomputed paths. Do not present this linear threshold as the exact nonlinear break-even.

## Interpreting edge cases

- Positive differential turnover erodes positive zero-cost excess; negative excess is already below zero for all nonnegative costs.
- Equal turnover makes the paired difference insensitive to a common per-side cost; there is no unique threshold, including when the two legs are exactly equal.
- Negative differential turnover means costs favor the candidate relative to the benchmark. A negative initial excess can recover at a positive cost; it is not a cost that erases a positive edge.
- `break_even_at_zero` names a zero intercept and nonzero turnover difference. A negative algebraic root is not reported as an achievable nonnegative cost.

## Inputs needed after admission

Before calling `cost_threshold.compute` with historical inputs, ALGORY must admit and bind the actual scoring engine, rule, parameter variants, data and source hashes; independently verify the registry receipt. This library does **not** authenticate an admission or enforce a registry gate. Derive the same-window candidate and benchmark gross P&L, all fill notionals and BTC positions at each original settlement instant from that admitted engine. Supply the signed rate and the contemporaneous mark from the same venue, preserve source timestamps without rounding, and establish complete coverage. An empty settlement list is valid only after actual coverage and the absence of applicable settlements are established; it must never stand for missing data. Resolve timestamp-versus-fill ordering, funding solvency and leverage policies before scoring.

The Binance archive provides signed rates and original `calc_time` fields but not settlement marks; the historical REST comparison was unavailable from this location. The Lighter public history fields have unresolved units, sign and timestamp semantics and are not usable as certified settlement cashflows. Never substitute Lighter funding for Binance or infer a missing mark from an unrelated market. If admitted funding inputs are incomplete, refuse a funding-inclusive calculation; any separately admitted price-only result must be explicitly labeled as such.

Currency, rates and notionals enter the calculation as decimal strings. Intermediate arithmetic uses 40-digit decimal precision; CSVs preserve the resulting decimal strings. Rounded display is for communication only.
