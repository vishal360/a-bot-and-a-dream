"""Synthetic-only long/flat execution accounting reference, not a venue model.

One unit of base asset is bought or sold at each target change. All numbers
are Decimal parsed from strings. Events at the same UTC instant are ordered:
funding on the prior holding, completed-bar decision, then next-open fill.
This is a fixture assumption, not a claim about exchange settlement mechanics.
No slippage, leverage, liquidation, interest, or cross-venue fills are modeled.
"""
from datetime import datetime, timezone
from decimal import Decimal

ZERO = Decimal('0')
ONE = Decimal('1')


def timestamp(value):
    result = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if result.tzinfo is None or result.utcoffset() != timezone.utc.utcoffset(result):
        raise ValueError('timestamps must be timezone-aware UTC')
    return result


def decimal(value):
    if not isinstance(value, str):
        raise ValueError('decimal inputs must be strings')
    number = Decimal(value)
    if not number.is_finite():
        raise ValueError('decimal inputs must be finite')
    return number


def simulate(case):
    """Return exact accounting and the event ledger for an input fixture."""
    bars = case['bars']
    if not bars:
        raise ValueError('at least one bar is required')
    rate = decimal(case['one_way_cost_rate'])
    initial_cash = decimal(case['initial_cash'])
    if rate < ZERO or initial_cash < ZERO:
        raise ValueError('cost rate and initial cash must be nonnegative')
    events = []
    previous_end = None
    for index, bar in enumerate(bars):
        start, end = timestamp(bar['start']), timestamp(bar['end'])
        open_price, close_price = decimal(bar['open']), decimal(bar['close'])
        if start >= end or (previous_end is not None and start != previous_end):
            raise ValueError('bars must be contiguous and ordered')
        if open_price <= ZERO or close_price <= ZERO:
            raise ValueError('prices must be positive')
        previous_end = end
        target = bar.get('target')
        if target is not None:
            if type(target) is not int or target not in (0, 1):
                raise ValueError('target must be 0, 1, or null')
            events.append((end, 1, index, 'decision', target))
            if index + 1 < len(bars):
                next_bar = bars[index + 1]
                events.append((timestamp(next_bar['start']), 2, index, 'fill', (target, decimal(next_bar['open']))))
    start, end = timestamp(bars[0]['start']), timestamp(bars[-1]['end'])
    seen = set()
    for index, funding in enumerate(case['funding']):
        when = timestamp(funding['time'])
        mark = decimal(funding['mark'])
        funding_rate = decimal(funding['rate'])
        if when < start or when > end or when in seen or mark <= ZERO:
            raise ValueError('funding must be unique, in-range, and have a positive mark')
        seen.add(when)
        events.append((when, 0, index, 'funding', (mark, funding_rate)))
    events.sort(key=lambda event: event[:3])
    cash = initial_cash
    position = ZERO
    gross_trade_cash = ZERO
    costs = ZERO
    funding_pnl = ZERO
    turnover = ZERO
    ledger = []
    for when, _, source_index, kind, payload in events:
        event = {'time': when.isoformat(), 'kind': kind, 'source_index': source_index}
        if kind == 'funding':
            mark, funding_rate = payload
            payment = -position * mark * funding_rate
            cash += payment
            funding_pnl += payment
            event.update(position=position, payment=payment)
        elif kind == 'decision':
            event['target'] = payload
        else:
            target, price = payload
            change = Decimal(target) - position
            notional = abs(change) * price
            fee = notional * rate
            cash -= change * price + fee
            if cash < ZERO:
                raise ValueError('fixture would require leverage')
            gross_trade_cash -= change * price
            costs += fee
            turnover += notional
            position = Decimal(target)
            event.update(position=position, change=change, price=price, cost=fee)
        ledger.append(event)
    terminal_mark = decimal(bars[-1]['close'])
    terminal_equity = cash + position * terminal_mark
    gross_pnl = gross_trade_cash + position * terminal_mark
    net_pnl = terminal_equity - initial_cash
    assert net_pnl == gross_pnl - costs + funding_pnl
    return {'gross_pnl': gross_pnl, 'costs': costs, 'funding_pnl': funding_pnl,
            'net_pnl': net_pnl, 'turnover': turnover, 'terminal_position': position,
            'terminal_equity': terminal_equity, 'ledger': ledger}
