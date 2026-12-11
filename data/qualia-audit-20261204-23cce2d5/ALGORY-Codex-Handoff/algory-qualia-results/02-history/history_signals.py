"""Fixed, long/flat causal signal rules; no return or P&L calculation."""
from collections import deque
from decimal import Decimal, localcontext
import csv

HOUR_MS = 3_600_000
DAY_MS = 24 * HOUR_MS
RULES = ('breakout', 'daily_sma', 'pullback')


def decimal_price(value):
    price = Decimal(str(value))
    if not price.is_finite() or price <= 0:
        raise ValueError('nonpositive_or_nonfinite_price')
    return price


def read_bars(path):
    with open(path, newline='', encoding='utf-8') as source:
        return list(csv.DictReader(source))


def validate_bars(bars):
    previous = None
    for index, row in enumerate(bars):
        timestamp = int(row['open_time_ms'])
        if timestamp % HOUR_MS:
            raise ValueError(f'unaligned_timestamp:{index}')
        if previous is not None and timestamp != previous + HOUR_MS:
            raise ValueError(f'gap_duplicate_or_out_of_order:{index}')
        op, high, low, close = (decimal_price(row[k]) for k in ('open', 'high', 'low', 'close'))
        if high < max(op, low, close) or low > min(op, high, close):
            raise ValueError(f'invalid_ohlc:{index}')
        previous = timestamp
    if not bars:
        raise ValueError('no_bars')


def generate_signals(bars):
    """Emit positions known after each close and in effect at that hour's open.

    UTC day closes are incorporated only at the boundary after hour 23.
    Input gaps are rejected, rather than fabricated or bridged.
    """
    validate_bars(bars)
    prior_highs, prior_lows, prior_closes = deque(maxlen=24), deque(maxlen=12), deque(maxlen=24)
    daily_closes = deque(maxlen=100)
    decisions = {name: 0 for name in RULES}
    day_count, current_day, output = 0, None, []
    for row in bars:
        start = int(row['open_time_ms'])
        day = start // DAY_MS
        if day != current_day:
            current_day, day_count = day, 0
        day_count += 1
        close = decimal_price(row['close'])
        high, low = decimal_price(row['high']), decimal_price(row['low'])
        in_bar = decisions.copy()
        # A daily bar becomes available exactly when its 24th hourly bar completes.
        if start % DAY_MS == 23 * HOUR_MS and day_count == 24:
            daily_closes.append(close)
        daily_ready = len(daily_closes) == 100
        with localcontext() as ctx:
            ctx.prec = 40
            daily_mean = sum(daily_closes, Decimal(0)) / 100 if daily_ready else None
            daily_fast = sum(list(daily_closes)[-20:], Decimal(0)) / 20 if daily_ready else None
            uptrend = daily_ready and close_or_none(daily_closes) > daily_mean
            if decisions['breakout']:
                if len(prior_lows) == 12 and close < min(prior_lows):
                    decisions['breakout'] = 0
            elif len(prior_highs) == 24 and close > max(prior_highs):
                decisions['breakout'] = 1
            decisions['daily_sma'] = int(daily_ready and daily_fast > daily_mean)
            if len(prior_closes) == 24:
                mean = sum(prior_closes, Decimal(0)) / 24
                variance = sum(((value - mean) ** 2 for value in prior_closes), Decimal(0)) / 24
                std = variance.sqrt()
                if decisions['pullback']:
                    if not uptrend or close >= mean:
                        decisions['pullback'] = 0
                elif uptrend and close < mean - 2 * std:
                    decisions['pullback'] = 1
            elif decisions['pullback'] and not uptrend:
                decisions['pullback'] = 0
        record = {'open_time_ms': start, 'decision_time_ms': start + HOUR_MS,
                  'daily_ready': int(daily_ready), 'daily_uptrend': int(uptrend)}
        for name in RULES:
            record[f'{name}_position'] = in_bar[name]
            record[f'{name}_decision'] = decisions[name]
            record[f'{name}_entry_signal'] = int(in_bar[name] == 0 and decisions[name] == 1)
            record[f'{name}_exit_signal'] = int(in_bar[name] == 1 and decisions[name] == 0)
        output.append(record)
        prior_highs.append(high)
        prior_lows.append(low)
        prior_closes.append(close)
    return output


def close_or_none(daily_closes):
    return daily_closes[-1] if daily_closes else None
