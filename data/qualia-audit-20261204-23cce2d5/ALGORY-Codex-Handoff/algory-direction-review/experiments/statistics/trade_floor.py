"""Synthetic trade floors, attempt-aware monitoring, and block controls."""
from itertools import product
from math import sqrt

import numpy as np
from scipy.signal import lfilter
from scipy.stats import norm
from tqdm import tqdm


def slots(hours):
    return max(0, hours - 25) // 2


def decision(hours, minimum_trades, closed, fresh_marks, funding_complete, unresolved_intent, pass_gate):
    if minimum_trades > slots(hours):
        return 'refuse-plan'
    if not fresh_marks or not funding_complete or unresolved_intent:
        return 'no-economic-verdict'
    if closed < minimum_trades or not pass_gate:
        return 'inconclusive-stay-flat'
    return 'synthetic-gate-passed'


def probability(add, case, method, metric, indicators):
    n = indicators.size
    p = float(indicators.mean())
    z = norm.ppf(0.975)
    midpoint = (p + z*z/(2*n)) / (1 + z*z/n)
    half = z * sqrt(p*(1-p)/n + z*z/(4*n*n)) / (1 + z*z/n)
    add(case, method, metric, 'fraction', p, n)
    add(case, method, metric + '_lo95', 'fraction', max(0, midpoint - half), n)
    add(case, method, metric + '_hi95', 'fraction', min(1, midpoint + half), n)


def calendar(c, add):
    a = c['trade_arrival']
    rng = np.random.default_rng(c['arrival_seed'])
    hours = a['calendar_hours']
    for h in hours:
        add('calendar', f'{h}h', 'hard_round_trip_ceiling', 'round trips', slots(h), h)
    max_slots = slots(max(hours))
    regimes = rng.integers(0, 2, size=(a['runs'], 1 + max_slots // (12 * a['cluster_days'])))
    rate = np.asarray(a['cluster_rate_multipliers'])[regimes][:, np.arange(max_slots) // (12 * a['cluster_days'])]
    common = rng.random((a['runs'], max_slots))
    for daily, clustered in product(a['mean_per_day'], [False, True]):
        hit = common < ((daily / 12) * rate if clustered else daily / 12)
        counts = np.cumsum(hit, axis=1, dtype=np.int16)
        method = f'{daily:g}_per_day_' + ('clustered' if clustered else 'constant')
        for h in hours:
            closed = counts[:, slots(h) - 1]
            add(f'calendar_{h}h', method, 'mean_count', 'round trips', closed.mean(), closed.size)
            for floor in a['floors']:
                probability(add, f'calendar_{h}h', method, f'reach_{floor}', closed >= floor)
    assert (slots(25), slots(26), slots(27), slots(72), slots(85), slots(425)) == (0, 0, 1, 23, 30, 200)
    add('calendar', 'arithmetic', 'minimum_hours_for_30', 'hours', 25 + 2*30, 30)
    add('calendar', 'arithmetic', 'minimum_hours_for_200', 'hours', 25 + 2*200, 200)


def correlation_multiplier(n, rho):
    lags = np.arange(1, n)
    return sqrt(1 + 2 * ((1 - lags / n) * rho**lags).sum())


def stationary_ar1(z, rho):
    sd = sqrt(1 - rho*rho)
    x = z * sd
    x[..., 0] = z[..., 0]
    return lfilter([1.0], [1.0, -rho], x, axis=-1)


def first_true_count(mask, looks):
    return np.asarray(looks)[np.argmax(mask[mask.any(axis=1)], axis=1)]


def power(c, add):
    rng = np.random.default_rng(c['power_seed'])
    looks = c['looks']
    fixed = np.asarray(c['fixed_counts'])
    look_indices = np.searchsorted(fixed, looks)
    alpha, sd, attempts = c['alpha'], c['noise_sd_bps'], c['attempts']
    common = rng.standard_normal((c['repetitions'], fixed[-1]))
    idiosyncratic_seeds = rng.integers(0, 2**31, size=attempts)
    for rho in c['rho']:
        se_iid = sd / np.sqrt(fixed)
        se = se_iid * [correlation_multiplier(int(n), rho) for n in fixed]
        means = []
        for seed in tqdm(idiosyncratic_seeds, desc=f'Power attempts, rho={rho:g}'):
            noise = (common + np.random.default_rng(seed).standard_normal(common.shape)) / sqrt(2)
            means.append(sd * stationary_ar1(noise, rho).cumsum(axis=-1)[:, fixed - 1] / fixed)
        means = np.asarray(means)
        case = f'power_rho_{rho:g}'
        single = means[0]
        for j, n in enumerate(fixed):
            subcase = f'{case}_n{n}'
            probability(add, subcase, 'fixed_oracle', 'false_pass', single[:, j] > norm.isf(alpha)*se[j])
            probability(add, subcase, 'fixed_iid_assumption', 'false_pass', single[:, j] > norm.isf(alpha)*se_iid[j])
            for cost in c['cost_bps']:
                effect = c['gross_edge_bps'] - cost
                probability(add, subcase, f'fixed_oracle_cost_{cost}bps', 'pass', single[:, j] + effect > norm.isf(alpha)*se[j])
        ns = np.arange(1, 10001)
        lag_sums = np.cumsum(rho**np.arange(ns[-1])) - 1
        multipliers = np.sqrt(1 + 2*np.cumsum(lag_sums)/ns)
        np.testing.assert_allclose(multipliers[fixed - 1], se / se_iid)
        for tests in (1, len(looks), attempts * len(looks)):
            for effect in (5, c['economic_effect_bps']):
                budget = alpha / tests
                analytic = norm.sf(norm.isf(budget) - effect*np.sqrt(ns)/(sd*multipliers))
                first = ns[np.flatnonzero(analytic >= c['target_power'])[0]]
                add(case, f'fixed_equivalent_alpha_div_{tests}_effect_{effect}bps', 'first_80pct_power_count', 'round trips', first, ns[-1])
        monitored = means[..., look_indices]
        monitored_se = se[look_indices]
        for attempt_count, look_count, control in [(1, 1, True), (1, len(looks), False), (1, len(looks), True), (attempts, 1, False), (attempts, 1, True), (attempts, len(looks), False), (attempts, len(looks), True)]:
            # The fixed comparison uses the same maximum horizon as monitoring.
            observed = monitored[:attempt_count, :, -look_count:]
            critical = norm.isf(alpha / (look_count * attempt_count) if control else alpha)
            cutoffs = critical * monitored_se[-look_count:]
            method = f'{attempt_count}_attempts_{look_count}_looks_' + ('controlled' if control else 'unadjusted')
            probability(add, case, method, 'family_false_pass', (observed > cutoffs).any(axis=(0, 2)))
            for effect in (5, c['economic_effect_bps']):
                first_pass = (observed[0] + effect) > cutoffs
                other_pass = (observed[1:] > cutoffs).any(axis=0)
                any_pass = first_pass | other_pass
                # Stop at the first crossing. A simultaneous wrong attempt is conservatively unresolved.
                first_idx = any_pass.argmax(axis=1)
                row = np.arange(first_idx.size)
                correct = first_pass[row, first_idx] & ~other_pass[row, first_idx]
                probability(add, case, method, f'correct_first_pass_effect_{effect}bps', correct)
                probability(add, case, method, f'wrong_or_tied_first_pass_effect_{effect}bps', any_pass.any(axis=1) & ~correct)
                detected = first_true_count(first_pass & correct[:, None], looks[-look_count:])
                if detected.size:
                    add(case, method, f'median_detection_count_effect_{effect}bps', 'round trips', np.median(detected), detected.size)


def bootstrap(c, add):
    b = c['bootstrap']
    rng = np.random.default_rng(b['seed'])
    n, runs, draws = b['n_trades'], b['runs'], b['draws']
    # Shared market innovation plus scenario-specific perturbations, with zero mean in all stresses.
    common = rng.standard_normal((runs, 1, n))
    stress = rng.standard_normal((runs, 4, n))
    innovation = sqrt(0.85)*common + sqrt(0.15)*stress
    for block in tqdm(b['blocks'], desc='Bootstrap block lengths'):
        offsets = rng.integers(0, n, size=(runs, draws, n//block), dtype=np.int16)
        windows = (np.arange(n)[:, None] + np.arange(block)) % n
        for rho in [b['stress_rho'], b['calibration_rho']]:
            outcomes = stationary_ar1(innovation, rho) * c['noise_sd_bps']
            means = outcomes.mean(axis=-1)
            rejected = np.empty((runs, 4), dtype=bool)
            alt_joint = np.empty(runs, dtype=bool)
            for start in range(0, runs, 40):
                sl = slice(start, min(runs, start + 40))
                block_means = outcomes[sl, :, windows].mean(axis=-1)
                selected_means = block_means[np.arange(block_means.shape[0])[:, None, None, None], np.arange(4)[None, :, None, None], offsets[sl, None, :, :]].mean(axis=-1)
                cutoff = np.quantile(selected_means - means[sl, :, None], 1 - c['alpha'], axis=-1)
                rejected[sl] = means[sl] > cutoff
                # Same tape, 15 bps gross and distinct 5/7/10/15 bps scenario costs.
                alt_joint[sl] = ((means[sl] + c['gross_edge_bps'] - np.array([5, 7, 10, 15])) > cutoff).all(axis=1)
            case, method = f'bootstrap_rho_{rho:g}', f'block_{block}'
            probability(add, case, method, 'base_false_pass', rejected[:, 0])
            probability(add, case, method, 'all_four_false_pass', rejected.all(axis=1))
            probability(add, case, method, 'any_of_four_false_pass', rejected.any(axis=1))
            probability(add, case, method, 'all_four_pass_with_costs', alt_joint)


def timing(c, add):
    t = c['matched_timing']
    rng = np.random.default_rng(t['seed'])
    shape = (t['runs'], t['blocks'], t['trades_per_block'])
    centers = rng.standard_normal((*shape[:-1], 1))
    noise = c['noise_sd_bps'] * (sqrt(0.65) * centers + sqrt(0.35) * rng.standard_normal(shape))
    n_trades = t['blocks'] * t['trades_per_block']
    # Each opportunity chooses an equally long slot A or B. Swapping the
    # complete slot assignment for a block keeps count, duration and cost.
    balance = np.array(list(product([-1, 1], repeat=t['blocks'])))
    for effect in t['effect_bps']:
        differences = noise + effect
        blocks = differences.sum(axis=-1)
        observed = blocks.sum(axis=-1)
        rank_p = ((blocks @ balance.T) >= (observed[:, None] - 1e-9)).mean(axis=-1)
        iid_p = norm.sf(observed / (sqrt(n_trades) * c['noise_sd_bps']))
        for name, p in [('whole_block_exact_placebos', rank_p), ('trade_iid', iid_p)]:
            probability(add, f'timing_effect_{effect}bps', name, 'pass', p <= c['alpha'])
    add('timing', 'matched_exposure', 'exposure_hours', 'hours', n_trades*t['slot_hours'], t['runs'])


def run(c, add):
    calendar(c, add)
    power(c, add)
    bootstrap(c, add)
    timing(c, add)
    examples = [
        ('impossible_72h', (72, 30, 23, True, True, False, True), 'refuse-plan'),
        ('below_floor', (85, 30, 29, True, True, False, True), 'inconclusive-stay-flat'),
        ('fresh_valid', (85, 30, 30, True, True, False, True), 'synthetic-gate-passed'),
        ('stale_mark', (85, 30, 30, False, True, False, True), 'no-economic-verdict'),
        ('missing_funding', (85, 30, 30, True, False, False, True), 'no-economic-verdict'),
        ('unresolved_intent', (85, 30, 30, True, True, True, True), 'no-economic-verdict'),
    ]
    for name, args, expected in examples:
        actual = decision(*args)
        assert actual == expected
        add('failure_gate', name, f'expected_{expected}_observed', 'binary', actual == expected, 1)
