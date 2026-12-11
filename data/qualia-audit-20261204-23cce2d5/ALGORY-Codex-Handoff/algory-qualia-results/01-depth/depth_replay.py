"""Fail-closed, receive-time Lighter L2 replay for an exploratory IOC pilot."""
from __future__ import annotations

import csv
import hashlib
import json
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
from decimal import Decimal, ROUND_CEILING, ROUND_FLOOR
from pathlib import Path

D = Decimal
NS = 1_000_000_000
MAX_AGE_NS = NS  # Pilot assumption: at most one second since last book update.
VENUE_DELAY_MS = 300
NETWORK_DELAYS_MS = (0, 100, 500)
SIZES = (D('0.01'), D('0.1'), D('1'))
DECISION_SECONDS = (5, 15, 25, 35, 45, 55)
SIDES = ('buy', 'sell')


def timestamp_ns(value: str) -> int:
    if not value.endswith('Z') or 'T' not in value:
        raise ValueError('timestamp must be UTC ISO-8601 ending in Z')
    date, time = value[:-1].split('T')
    whole, _, fraction = time.partition('.')
    if len(fraction) > 9 or (fraction and not fraction.isdigit()):
        raise ValueError('timestamp precision exceeds nanoseconds')
    dt = datetime.strptime(date + 'T' + whole, '%Y-%m-%dT%H:%M:%S').replace(tzinfo=timezone.utc)
    return int(dt.timestamp()) * NS + int((fraction + '0' * 9)[:9])


def format_ns(value: int) -> str:
    seconds, nanos = divmod(value, NS)
    return datetime.fromtimestamp(seconds, timezone.utc).strftime('%Y-%m-%dT%H:%M:%S') + f'.{nanos:09d}Z'


def parse_events(payload: bytes, minute: str):
    events = []
    start = timestamp_ns(minute)
    for number, line in enumerate(payload.splitlines(), 1):
        if not line.strip():
            continue
        try:
            stamp, message = line.split(b' ', 1)
            when = timestamp_ns(stamp.decode('ascii'))
            obj = json.loads(message)
        except (ValueError, UnicodeError, json.JSONDecodeError) as exc:
            raise ValueError(f'invalid_row_{number}: {exc}') from exc
        if not start <= when < start + 60 * NS:
            raise ValueError(f'outside_minute_row_{number}')
        if events and when < events[-1][0]:
            raise ValueError(f'receive_order_row_{number}')
        events.append((when, obj))
    if not events:
        raise ValueError('missing_snapshot')
    return events


@dataclass
class Book:
    bids: dict
    asks: dict
    nonce: int

    @classmethod
    def snapshot(cls, message):
        if message.get('type') != 'subscribed/order_book':
            raise ValueError('missing_snapshot')
        book = cls({}, {}, int(message['order_book']['nonce']))
        book.apply_levels(message['order_book'])
        return book

    def apply_levels(self, update):
        # Apply both sides atomically before checking crossing.
        bids, asks = self.bids.copy(), self.asks.copy()
        for name, levels in (('bids', bids), ('asks', asks)):
            seen = set()
            for item in update[name]:
                price, size = D(str(item['price'])), D(str(item['size']))
                if not price.is_finite() or not size.is_finite() or price <= 0 or size < 0:
                    raise ValueError('invalid_level')
                if price in seen:
                    raise ValueError('duplicate_level')
                seen.add(price)
                if size == 0:
                    levels.pop(price, None)
                else:
                    levels[price] = size
        if not bids or not asks:
            raise ValueError('empty_side')
        if max(bids) >= min(asks):
            raise ValueError('crossed_book')
        self.bids, self.asks = bids, asks

    def update(self, message):
        if message.get('type') != 'update/order_book':
            raise ValueError('unexpected_message_type')
        update = message['order_book']
        begin, end = int(update['begin_nonce']), int(update['nonce'])
        if begin != self.nonce or end <= self.nonce:
            raise ValueError('broken_nonce_chain')
        self.apply_levels(update)
        self.nonce = end

    def mid(self):
        return (max(self.bids) + min(self.asks)) / 2

    def sweep(self, side, size, limit):
        if side not in SIDES or size <= 0:
            raise ValueError('invalid_order')
        levels = self.asks if side == 'buy' else self.bids
        prices = sorted(levels, reverse=(side == 'sell'))
        remaining, notional, executions = size, D(0), []
        for price in prices:
            if (side == 'buy' and price > limit) or (side == 'sell' and price < limit):
                break
            quantity = min(remaining, levels[price])
            if quantity:
                executions.append((price, quantity))
                notional += price * quantity
                remaining -= quantity
            if not remaining:
                break
        filled = size - remaining
        return {'filled': filled, 'remaining': remaining,
                'vwap': notional / filled if filled else None, 'levels': executions}


def replay_minute(payload: bytes, minute: str, market: str = '1', history=()):
    start = timestamp_ns(minute)
    history = list(history)
    for pos, (_, earlier_minute) in enumerate(history):
        if timestamp_ns(earlier_minute) != start - (len(history) - pos) * 60 * NS:
            raise ValueError('missing_source_minute')
    current_events = parse_events(payload, minute)
    events = [event for previous, prev_minute in history for event in parse_events(previous, prev_minute)] + current_events
    first, last = events[0][0], current_events[-1][0]
    if any(events[i][0] < events[i - 1][0] for i in range(1, len(events))):
        raise ValueError('receive_order_across_minutes')
    orders = []
    for sec in DECISION_SECONDS:
        for network in NETWORK_DELAYS_MS:
            for side in SIDES:
                for size in SIZES:
                    decision = start + sec * NS
                    orders.append({'decision_ns': decision, 'arrival_ns': decision + (VENUE_DELAY_MS + network) * 1_000_000,
                                   'network_delay_ms': network, 'side': side, 'requested': size})
    queries = sorted([(order[k], i, k) for i, order in enumerate(orders) for k in ('decision_ns', 'arrival_ns')])
    index, book, invalid, previous_time, gap_epoch = 0, None, None, None, 0
    counts = Counter()
    for when, order_index, kind in queries:
        while index < len(events) and events[index][0] <= when:
            event_time, msg = events[index]
            if previous_time is not None and event_time - previous_time > MAX_AGE_NS:
                gap_epoch += 1
                counts['observation_gaps'] += int(event_time >= start)
            previous_time = event_time
            if invalid is None:
                try:
                    if msg.get('channel') != f'order_book:{market}':
                        raise ValueError('wrong_channel')
                    if book is None:
                        book = Book.snapshot(msg)
                        counts['snapshots'] += int(event_time >= start)
                    else:
                        book.update(msg)
                        counts['updates'] += int(event_time >= start)
                except (KeyError, TypeError, ValueError, ArithmeticError) as exc:
                    invalid = str(exc) or type(exc).__name__
                    counts['invalid_events'] += 1
            index += 1
        result = {'time': when, 'event_ns': previous_time, 'gap_epoch': gap_epoch}
        if when < first:
            result['refusal'] = 'missing_snapshot'
        elif when > last:
            result['refusal'] = 'beyond_last_observation'
        elif invalid:
            result['refusal'] = invalid
        elif book is None:
            result['refusal'] = 'missing_snapshot'
        elif when - previous_time > MAX_AGE_NS:
            result['refusal'] = 'stale_observation'
        else:
            result['refusal'] = ''
            result['mid'] = book.mid()
            if kind == 'arrival_ns' and not orders[order_index]['decision']['refusal']:
                order = orders[order_index]
                direction = D(1) if order['side'] == 'buy' else D(-1)
                raw_limit = order['decision']['mid'] * (1 + direction * D('0.01'))
                limit = raw_limit.quantize(D('0.1'), rounding=ROUND_FLOOR if order['side'] == 'buy' else ROUND_CEILING)
                result['limit'] = limit
                result['execution'] = book.sweep(order['side'], order['requested'], limit)
        orders[order_index][kind.removesuffix('_ns')] = result
    # Continue validation to the end; later invalidity cannot validate or invalidate earlier fills.
    while index < len(events):
        event_time, msg = events[index]
        if previous_time is not None and event_time - previous_time > MAX_AGE_NS:
            counts['observation_gaps'] += int(event_time >= start)
        previous_time = event_time
        if invalid is None:
            try:
                if msg.get('channel') != f'order_book:{market}':
                    raise ValueError('wrong_channel')
                if book is None:
                    book = Book.snapshot(msg)
                    counts['snapshots'] += int(event_time >= start)
                else:
                    book.update(msg)
                    counts['updates'] += int(event_time >= start)
            except (KeyError, TypeError, ValueError, ArithmeticError) as exc:
                invalid = str(exc) or type(exc).__name__
                counts['invalid_events'] += 1
        index += 1
    fills, costs, refusals = [], [], Counter()
    for i, order in enumerate(orders):
        decision, arrival = order['decision'], order['arrival']
        reason = decision['refusal'] or arrival['refusal']
        if not reason and decision['gap_epoch'] != arrival['gap_epoch']:
            reason = 'gap_between_decision_and_arrival'
        base = {'minute': minute, 'order_id': f'{minute}-{i:03}', 'decision_time': format_ns(order['decision_ns']),
                'arrival_time': format_ns(order['arrival_ns']), 'side': order['side'],
                'requested_size': str(order['requested']), 'venue_delay_ms': VENUE_DELAY_MS,
                'network_delay_ms': order['network_delay_ms'],
                'limit_price': str(arrival.get('limit', '')), 'refusal': reason}
        if reason:
            refusals[reason] += 1
            fills.append({**base, 'decision_quote_time': '', 'arrival_quote_time': '', 'filled_size': '',
                          'remaining_size': '', 'vwap': '', 'status': 'refused', 'levels_consumed': '', 'execution_levels': ''})
            continue
        fill = arrival['execution']
        status = 'full' if fill['remaining'] == 0 else ('partial' if fill['filled'] else 'unfilled')
        fills.append({**base, 'decision_quote_time': format_ns(decision['event_ns']),
                      'arrival_quote_time': format_ns(arrival['event_ns']), 'filled_size': str(fill['filled']),
                      'remaining_size': str(fill['remaining']), 'vwap': str(fill['vwap']) if fill['vwap'] is not None else '',
                      'status': status, 'levels_consumed': len(fill['levels']),
                      'execution_levels': ';'.join(f'{price}@{qty}' for price, qty in fill['levels'])})
        if fill['filled']:
            mid = decision['mid']
            direction = D(1) if order['side'] == 'buy' else D(-1)
            bps = direction * (fill['vwap'] / mid - 1) * 10000
            costs.append({**base, 'decision_quote_time': format_ns(decision['event_ns']),
                          'arrival_quote_time': format_ns(arrival['event_ns']), 'decision_mid': str(mid),
                          'filled_size': str(fill['filled']), 'simulated_vwap': str(fill['vwap']),
                          'signed_cost_bps': str(bps), 'fee_bps': '0',
                          'next_open': '', 'next_open_time': '', 'proxy_quote_time': '',
                          'proxy_quote_next_event_time': '', 'proxy_boundary_mid': '',
                          'proxy_signed_cost_bps': '', 'actual_minus_proxy_bps': '',
                          'proxy_refusal': 'next_open_and_quote_not_joined'})
    report = {'minute': minute, 'sha256': hashlib.sha256(payload).hexdigest(), 'messages': len(current_events),
              'history_minutes': len(history), 'first_receive': format_ns(current_events[0][0]), 'last_receive': format_ns(last),
              'snapshots': counts['snapshots'], 'updates': counts['updates'],
              'invalid_events': counts['invalid_events'], 'invalid_reason': invalid or '',
              'observation_gaps': counts['observation_gaps'], 'orders': len(orders),
              'accepted': sum(row['status'] != 'refused' for row in fills),
              'full': sum(row['status'] == 'full' for row in fills),
              'partial': sum(row['status'] == 'partial' for row in fills),
              'unfilled': sum(row['status'] == 'unfilled' for row in fills),
              'refused': sum(refusals.values()), 'refusals': dict(refusals),
              'proxy_joined': sum(bool(row['next_open']) for row in costs)}
    return report, fills, costs


def write_csv(path: Path, rows, fieldnames):
    with path.open('w', encoding='utf-8', newline='') as target:
        writer = csv.DictWriter(target, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)
