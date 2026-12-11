"""Fixed-path paired break-even cost attribution; synthetic by default, never a backtester."""
from datetime import datetime, timezone
from decimal import Decimal, localcontext

D = Decimal


def number(value):
    if not isinstance(value, str):
        raise TypeError('decimal quantities must be supplied as source strings')
    result = D(value)
    if not result.is_finite():
        raise ValueError('nonfinite_decimal')
    return result


def compute(case, capital):
    """Net excess uses fixed gross P&L, fixed positions and fixed traded notionals.

    F = -sum(position * settlement mark * signed funding rate) / capital * 10000.
    Net paired excess = gross excess + candidate funding - benchmark funding
                        - one_way_cost_bps * (candidate turnover - benchmark turnover).
    This is conditional linear attribution, not a compound/equity-dependent simulation.
    """
    equity = number(capital)
    gross = number(case['gross_excess_bps'])
    if equity <= 0:
        raise ValueError('capital_must_be_positive')
    candidate_notional = [number(x) for x in case['candidate_notionals_usdt']]
    benchmark_notional = [number(x) for x in case['benchmark_notionals_usdt']]
    if any(n < 0 for n in candidate_notional + benchmark_notional):
        raise ValueError('negative_traded_notional')
    last = None
    candidate_funding_usdt, benchmark_funding_usdt = D(0), D(0)
    for settlement in case['settlements']:
        timestamp = datetime.fromisoformat(settlement['timestamp'].replace('Z', '+00:00'))
        if timestamp.utcoffset() != timezone.utc.utcoffset(timestamp):
            raise ValueError('settlement_must_be_utc')
        if last is not None and timestamp <= last:
            raise ValueError('settlement_order_or_duplicate')
        last = timestamp
        rate, mark = number(settlement['rate']), number(settlement['mark_usdt'])
        candidate_position, benchmark_position = number(settlement['candidate_btc']), number(settlement['benchmark_btc'])
        if mark <= 0 or candidate_position < 0 or benchmark_position < 0:
            raise ValueError('invalid_mark_or_position')
        with localcontext() as ctx:
            ctx.prec = 40
            candidate_funding_usdt -= candidate_position * mark * rate
            benchmark_funding_usdt -= benchmark_position * mark * rate
    with localcontext() as ctx:
        ctx.prec = 40
        candidate_funding_bps = candidate_funding_usdt / equity * 10000
        benchmark_funding_bps = benchmark_funding_usdt / equity * 10000
        candidate_turnover = sum(candidate_notional, D(0)) / equity
        benchmark_turnover = sum(benchmark_notional, D(0)) / equity
        delta_turnover = candidate_turnover - benchmark_turnover
        intercept = gross + candidate_funding_bps - benchmark_funding_bps
        root = intercept / delta_turnover if delta_turnover else None
        if delta_turnover == 0:
            classification = 'cost_insensitive_equal' if intercept == 0 else ('cost_insensitive_positive' if intercept > 0 else 'cost_insensitive_negative')
        elif intercept == 0:
            classification = 'break_even_at_zero'
        elif delta_turnover > 0:
            classification = 'positive_edge_erodes' if intercept > 0 else 'negative_for_all_nonnegative_costs'
        else:
            classification = 'negative_edge_recovers' if intercept < 0 else 'positive_for_all_nonnegative_costs'
        if root is not None and root < 0:
            root = None
        return {'gross_excess_bps': gross, 'candidate_funding_bps': candidate_funding_bps,
                'benchmark_funding_bps': benchmark_funding_bps, 'funding_difference_bps': candidate_funding_bps - benchmark_funding_bps,
                'candidate_turnover': candidate_turnover, 'benchmark_turnover': benchmark_turnover,
                'differential_turnover': delta_turnover, 'zero_cost_net_excess_bps': intercept,
                'break_even_bps': root, 'classification': classification}


def net_excess(result, cost_bps):
    cost = number(cost_bps)
    if cost < 0:
        raise ValueError('cost_must_be_nonnegative')
    with localcontext() as ctx:
        ctx.prec = 40
        return result['zero_cost_net_excess_bps'] - cost * result['differential_turnover']
