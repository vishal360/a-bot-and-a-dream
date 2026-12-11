"""Guarded next-candle-open diagnostic; never used as an execution price."""
from decimal import Decimal
from depth_replay import Book, MAX_AGE_NS, NS, format_ns, parse_events, timestamp_ns


def boundary_quote(slices, boundary_ns, market='1'):
    """Require ordered, contiguous source slices and nonce-verified quotes bracketing the boundary."""
    if len(slices) < 2:
        return None, 'next_minute_unavailable'
    stamps = [timestamp_ns(minute) for _, minute in slices]
    if any(b - a != 60 * NS for a, b in zip(stamps, stamps[1:])):
        return None, 'missing_source_minute'
    if not stamps[0] <= boundary_ns < stamps[-1] + 60 * NS:
        return None, 'boundary_outside_sources'
    events = [event for payload, minute in slices for event in parse_events(payload, minute)]
    book, before, before_mid = None, None, None
    for timestamp, msg in events:
        try:
            if msg.get('channel') != f'order_book:{market}':
                return None, 'wrong_channel'
            if book is None:
                book = Book.snapshot(msg)
            else:
                book.update(msg)
        except (KeyError, TypeError, ValueError, ArithmeticError) as exc:
            return None, str(exc) or type(exc).__name__
        if timestamp <= boundary_ns:
            before, before_mid = timestamp, book.mid()
        else:
            if before is None:
                return None, 'missing_boundary_quote'
            if boundary_ns - before > MAX_AGE_NS or timestamp - boundary_ns > MAX_AGE_NS or timestamp - before > MAX_AGE_NS:
                return None, 'stale_or_gapped_boundary'
            return {'quote_time': format_ns(before), 'next_event_time': format_ns(timestamp),
                    'mid': before_mid}, ''
    return None, 'missing_post_boundary_quote'


def join_proxy(costs, candles, slices):
    by_start = {int(bar['t']): bar for bar in candles.get('c', [])}
    cached = {}
    for row in costs:
        minute_ns = timestamp_ns(row['minute'])
        boundary = minute_ns + 60 * NS
        bar = by_start.get(boundary // 1_000_000)
        if bar is None:
            row['proxy_refusal'] = 'next_candle_unavailable'
            continue
        if boundary not in cached:
            cached[boundary] = boundary_quote(slices, boundary)
        quote, reason = cached[boundary]
        if reason:
            row['proxy_refusal'] = reason
            continue
        try:
            opening = Decimal(str(bar['o']))
            mid = Decimal(row['decision_mid'])
            actual = Decimal(row['simulated_vwap'])
            if not opening.is_finite() or opening <= 0:
                raise ValueError('invalid candle open')
        except (KeyError, ArithmeticError, ValueError):
            row['proxy_refusal'] = 'invalid_candle_open'
            continue
        direction = Decimal(1) if row['side'] == 'buy' else Decimal(-1)
        row['next_open'] = str(opening)
        row['next_open_time'] = format_ns(boundary)
        row['proxy_quote_time'] = quote['quote_time']
        row['proxy_quote_next_event_time'] = quote['next_event_time']
        row['proxy_boundary_mid'] = str(quote['mid'])
        row['proxy_signed_cost_bps'] = str(direction * (opening / mid - 1) * 10000)
        row['actual_minus_proxy_bps'] = str(direction * (actual - opening) / mid * 10000)
        row['proxy_refusal'] = ''
    return costs
