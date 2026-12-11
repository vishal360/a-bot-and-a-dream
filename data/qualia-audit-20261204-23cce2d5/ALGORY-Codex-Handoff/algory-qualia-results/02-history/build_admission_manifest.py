"""Create the proposed scoring contract and hash every admission input; no scoring."""
import hashlib
import json
import platform
from pathlib import Path

HERE = Path(__file__).resolve().parent
FILES = (
    'candidate-specifications.json', 'seed-list.json', 'source-manifest.json',
    'data/btcusdt-1h.csv', 'history_signals.py', 'history_placebos.py',
    'prepare_history.py', 'collect_binance_history.py', 'verify_export.py',
    'build_admission_manifest.py', 'verify_admission_bundle.py',
    'execution_fixture.py', 'test_execution_fixture.py', 'test_history_signals.py',
    'test_history_placebos.py', 'test_collect_binance_history.py',
    'fixtures/execution-golden.json', 'fixtures/signal-golden.json',
    'signal-positions.csv', 'yearly-signal-summary.csv',
    'dev-placebo-positions.csv', 'dev-placebo-trades.csv', 'dev-placebo-matching.csv')


def build_manifest():
    hashes = {name: hashlib.sha256((HERE / name).read_bytes()).hexdigest() for name in FILES}
    specs = json.loads((HERE / 'candidate-specifications.json').read_text())
    result = {
        'status': 'PROPOSED_FOR_ADMISSION_NOT_ADMITTED',
        'authorization': 'No historical strategy return or P&L has been evaluated. Registry must bind actual scoring implementation, source and funding data, configuration, variants, and full schedule before any scoring.',
        'artifact_sha256': hashes,
        'monthly_archive_checksums': 'See source-manifest.json and raw/*.zip.CHECKSUM; the canonical CSV digest is included above.',
        'runtime': {'python': platform.python_version(), 'decimal_precision_signals': 40, 'rng': 'Python random.Random', 'hardware': 'CPU only', 'compute_credit_cap': 3},
        'sample': {'development': '[2021-01-01T00:00:00Z, 2024-01-01T00:00:00Z)',
                   'locked_historical_validation': '[2024-01-01T00:00:00Z, 2026-01-01T00:00:00Z)',
                   'position_boundaries': 'Do not reset signals, positions, or indicator history at year or validation boundaries. Validation is normalized at the boundary by each continuous portfolio equity; scaling holdings by the same factor is accounting only, not a trade.',
                   'validation_warning': 'Selecting a strategy after using validation returns spends that validation sample. Preserve the separate prospective Lighter holdout.'},
        'candidates': [s['id'] for s in specs['strategies']],
        'comparators': ['cash', 'buy_and_hold_same_binance_perpetual', 'all_ten_fixed_development_placebos'],
        'paired_comparison': 'Use the same BTCUSDT hourly grid and settlement events for every eligible candidate and benchmark. Report each candidate minus cash and minus perpetual hold; in development also report each of the ten fixed placebo differences and their distribution. Placebos exist only for development: validation placebo comparison requires a separately preregistered protocol, never reuse development dates.',
        'placebo_caution': 'Placebos condition on the complete observed development breakout exposure and realized run-length multiset; they are ex-post matched descriptive null schedules, not causal deployable trading signals.',
        'initial_equity_usdt': '100000',
        'sizing': {'rule': 'All portfolios begin with identical initial equity. At a long entry, allocate available equity after reserving modeled entry cost; with open P and one-way cost c, Q = E / (P * (1+c)); hold Q fixed until exit. Flat means cash. Buy-and-hold uses the same entry sizing and costs at the first available sample open.',
                   'quantity': 'Fractional BTC without exchange lot-size or minimum-notional constraints; exact decimal inputs and intermediate arithmetic. No rebalancing, shorting, borrowing, or forced liquidation.',
                   'funding_solvency_gate': 'The funded scorer must check that funding payments can be settled without borrowing while holding quantity fixed. If not, refuse that evaluation and resolve the policy before admission; never silently borrow or resize.',
                   'leverage_gate': 'The funded scorer must verify the requested no-leverage interpretation at each settlement and mark. Fixed quantity with full entry allocation can produce notional greater than residual equity after fees or funding; refuse rather than silently introduce leverage. Admission must resolve any incompatibility with the fixed-quantity instruction.'},
        'costs': {'unit': 'basis points of traded notional, each side', 'base': 5, 'sensitivity': [2, 10],
                  'interpretation': 'One inclusive assumption for fees, spread, and slippage; apply once on entries and exits. Do not add other execution charges on top. These are modeling scenarios, not verified historical fees.',
                  'variant_rule': 'Record and admit all three cost scenarios for every rule and comparator; cost sensitivities do not create extra strategy rules.'},
        'funding': {'availability': 'Historical funding rates and settlement marks have not been collected or verified in this batch.',
                    'requirement': 'For a funding-inclusive evaluation, separately acquire and bind Binance USD-M BTCUSDT funding records with actual UTC settlement timestamps, signed rates and matching settlement mark prices; verify uniqueness, coverage, timestamps, and source checksums before admission. No Lighter substitutions.',
                    'calculation': 'At each actual settlement instant, signed long funding P&L = -position_BTC * settlement_mark * funding_rate. Positive rate is paid by a long and negative rate received. Apply each settlement exactly once.',
                    'same_instant_assumption': 'At a timestamp shared by funding and an order, apply funding to the position held immediately before that instant, then decision and fill. This is a scenario assumption, not verified Binance matching priority.',
                    'missing_data': 'Never silently set absent funding to zero. If funding or matching marks are unavailable, explicitly label a separately admitted price-only result and do not represent it as funding-inclusive.'},
        'execution': {'signal': 'Completed bar decisions only; next hourly open is the earliest fill proxy; no look-ahead and no gap bridging.',
                      'terminal': 'Value any open position at the last available hourly close, without inventing a next open or charging an exit that did not occur.',
                      'benchmark': 'Hold the same Binance USD-M perpetual, including the same notional cost scenario and applicable funding; cash has neither execution nor perpetual funding.'},
        'metrics': {'net_excess': 'Compounded net total return difference against each comparator on matched interval, in percentage points; show both legs.',
                    'drawdown': 'Minimum of equity / running equity peak minus one on the common event grid, including initial equity.',
                    'turnover': 'Traded notional summed over entries and exits, reported with the explicit common initial-capital normalization; descriptive signal turnover counts remain separate.',
                    'exposure': 'Long hours divided by observed hours, with boundary positions carried.',
                    'trades': 'Closed trades and initial/terminal-censored holdings reported separately.',
                    'annualization': 'Geometric annualized return using 365.25 days per year and the exact observed UTC duration; annualized hourly volatility, if reported, uses sqrt(365.25*24).',
                    'year_dependence': 'Show each calendar year and the full development window separately; disclose dependence and multiple candidate/cost/placebo comparisons.'},
        'pending_before_scoring': ['Registry admission not performed in this workspace.', 'Actual scoring engine is not implemented or bound; execution_fixture.py is synthetic-only.', 'Funding and settlement-mark data are not acquired or bound.', 'Validate no-leverage/funding solvency rule against the fixed-quantity instruction.', 'Any separately available trial-calibration brief and registry policy must be reconciled.']
    }
    path = HERE / 'scoring-admission-manifest.json'
    path.write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    print(f'Wrote proposed manifest with {len(hashes)} artifact hashes; no scores calculated.')
    return result


if __name__ == '__main__':
    build_manifest()
