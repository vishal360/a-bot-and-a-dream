"""Causal variance baselines on deterministic generated volatility regimes."""
import numpy as np
from scipy.signal import lfilter
from scipy.stats import t


def forecasts(squared, settings):
    w = settings['moving_average_hours']
    csum = np.concatenate([np.zeros_like(squared[:, :1]), squared.cumsum(axis=1)], axis=1)
    ma = np.full_like(squared, np.nan)
    ma[:, w:] = (csum[:, w:-1] - csum[:, :-(w+1)]) / w
    decay = 2**(-1/settings['ewma_half_life_hours'])
    smoothed = squared * (1 - decay)
    smoothed[:, 0] = squared[:, 0]
    ewma = np.full_like(squared, np.nan)
    ewma[:, 1:] = lfilter([1.0], [1, -decay], smoothed, axis=1)[:, :-1]
    none = np.full_like(squared, settings['sigma_hourly'][0]**2)
    return {'ma': ma, 'ewma': ewma, 'no_veto': none}


def intervals(add, case, method, metric, unit, values):
    values = values[np.isfinite(values)]
    if not len(values):
        return
    mean = values.mean()
    add(case, method, metric, unit, mean, len(values))
    if len(values) > 1:
        delta = t.ppf(0.975, len(values)-1) * values.std(ddof=1) / np.sqrt(len(values))
        add(case, method, metric + '_lo95', unit, mean - delta, len(values))
        add(case, method, metric + '_hi95', unit, mean + delta, len(values))


def path_mean(value, qualifying=True):
    mask = np.broadcast_to(qualifying, value.shape)
    denominator = mask.sum(axis=1)
    total = np.where(mask, value, 0).sum(axis=1)
    return np.divide(total, denominator, out=np.full_like(total, np.nan, dtype=float), where=denominator > 0)


def score(s, add, scenario, squared, near_history, high_state):
    h = s['horizon_hours']
    origins = np.arange(s['calibration_start'], s['hours_per_path'] - h + 1, h)
    test = origins >= s['test_start']
    assert origins[~test][-1] + h <= origins[test][0]
    assert (np.diff(origins) == h).all()
    ts = origins[test]
    y = squared[:, origins[:, None] + np.arange(h)].mean(axis=-1)
    yt = y[:, test]
    near = near_history[:, ts]
    high = high_state[:, ts]
    risky = yt > s['risk_cap_hourly']**2
    predictions = forecasts(squared, s)
    synthetic_future_change = squared.copy()
    synthetic_future_change[:, ts[0]:] *= 9
    for key, v in forecasts(synthetic_future_change, s).items():
        np.testing.assert_array_equal(v[:, :ts[0]+1], predictions[key][:, :ts[0]+1])
    add(scenario, 'evaluation', 'windows', 'windows', yt.size, squared.shape[0])
    add(scenario, 'evaluation', 'calibration_windows', 'windows', y[:, ~test].size, squared.shape[0])
    add(scenario, 'evaluation', 'risky_windows', 'windows', risky.sum(), yt.size)
    add(scenario, 'evaluation', 'near_switch_windows', 'windows', near.sum(), yt.size)
    comparisons = {}
    for method, full in predictions.items():
        pred = full[:, origins]
        ratios = y / pred
        q_low, q_high = np.quantile(ratios[:, ~test], s['interval_quantiles'])
        low, upper = q_low * pred[:, test], q_high * pred[:, test]
        coverage = (yt >= low) & (yt <= upper)
        ratio = ratios[:, test]
        loss = ratio - np.log(ratio) - 1
        veto = pred[:, test] > s['risk_cap_hourly']**2
        weight = np.minimum(1.0, s['target_hourly_volatility'] / np.sqrt(pred[:, test]))
        if method == 'no_veto':
            veto[:] = False
            weight[:] = 1
        realized_size_vol = weight*np.sqrt(yt)
        metrics = {
            'qlike': ('unitless', path_mean(loss)),
            'coverage': ('fraction', path_mean(coverage)),
            'coverage_high_state': ('fraction', path_mean(coverage, high)),
            'coverage_near_switch': ('fraction', path_mean(coverage, near)),
            'interval_width_bps': ('hourly volatility bps', path_mean(1e4*(np.sqrt(upper)-np.sqrt(low)))),
            'unsafe_acceptance': ('fraction of risky windows', path_mean(~veto, risky)),
            'false_veto': ('fraction of safe windows', path_mean(veto, ~risky)),
            'accepted': ('fraction', path_mean(~veto)),
            'mean_weight': ('fraction of unit size', path_mean(weight)),
            'sized_volatility_overshoot': ('fraction', path_mean(realized_size_vol > s['target_hourly_volatility'])),
            'sized_volatility_overshoot_high_state': ('fraction', path_mean(realized_size_vol > s['target_hourly_volatility'], high)),
        }
        for name, (unit, values) in metrics.items():
            intervals(add, scenario, method, name, unit, values)
        comparisons[method] = metrics
    for method, comparator in [('ewma', 'ma'), ('ma', 'no_veto'), ('ewma', 'no_veto')]:
        for name, (unit, comparator_values) in comparisons[comparator].items():
            vals = comparisons[method][name][1]
            intervals(add, scenario, f'{method}_minus_{comparator}', name, unit, vals - comparator_values)


def run(s, add):
    rng = np.random.default_rng(s['seed'])
    shape = (s['paths'], s['hours_per_path'])
    innovations = rng.standard_normal(shape)
    switches = rng.random(shape) < s['switch_probability_hourly']
    switches[:, 0] = False
    state = switches.cumsum(axis=1) % 2 == 1
    clock = np.arange(shape[-1])[None, :]
    previous_completed_switch = np.maximum.accumulate(np.where(switches, clock, -shape[-1]), axis=1)
    near = np.zeros(shape, dtype=bool)
    near[:, 1:] = clock[:, 1:] - previous_completed_switch[:, :-1] <= 12
    for scenario in s['scenarios']:
        high = state if scenario == 'recurrent_switches' else np.zeros(shape, dtype=bool)
        near_scenario = near if scenario == 'recurrent_switches' else np.zeros(shape, dtype=bool)
        vol = np.where(high, s['sigma_hourly'][1], s['sigma_hourly'][0])
        score(s, add, scenario, (innovations * vol)**2, near_scenario, high)
