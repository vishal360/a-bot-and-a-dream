"""Consumer-side checks of saved replay artifacts and arithmetic."""
import csv
import hashlib
import json
from collections import Counter
from decimal import Decimal
from pathlib import Path

from depth_replay import NS, timestamp_ns
from run_depth_pilot import summarize_costs

HERE = Path(__file__).resolve().parent
D = Decimal


def read_csv(name):
    with (HERE / name).open(newline='', encoding='utf-8') as source:
        return list(csv.DictReader(source))


def verify():
    reports = json.loads((HERE / 'minute-coverage.json').read_text())
    manifest = json.loads((HERE / 'source-assumptions-manifest.json').read_text())
    fills = read_csv('depth-fills.csv')
    costs = read_csv('depth-costs.csv')
    summary = read_csv('depth-cost-summary.csv')
    candle_file = manifest['candles']
    candle_data = json.loads((HERE / candle_file['file']).read_text(), parse_float=D) if candle_file['status'] == 'available' else {}
    candle_opens = {int(bar['t']): D(str(bar['o'])) for bar in candle_data.get('c', [])}
    assert len({row['order_id'] for row in fills}) == len(fills)
    by_id = {row['order_id']: row for row in fills}
    assert set(row['order_id'] for row in costs) <= set(by_id)
    for report in reports:
        minute_fills = [row for row in fills if row['minute'] == report['minute']]
        statuses = Counter(row['status'] for row in minute_fills)
        assert len(minute_fills) == report['orders']
        assert statuses['refused'] == report['refused']
        assert statuses['full'] == report['full']
        assert statuses['partial'] == report['partial']
        assert statuses['unfilled'] == report['unfilled']
        assert len(minute_fills) - statuses['refused'] == report['accepted']
        assert sum(bool(row['next_open']) for row in costs if row['minute'] == report['minute']) == report['proxy_joined']
    for row in fills:
        decision, arrival = timestamp_ns(row['decision_time']), timestamp_ns(row['arrival_time'])
        assert arrival - decision == (int(row['venue_delay_ms']) + int(row['network_delay_ms'])) * 1_000_000
        if row['status'] == 'refused':
            assert row['refusal'] and not row['filled_size']
            continue
        assert not row['refusal']
        assert 0 <= decision - timestamp_ns(row['decision_quote_time']) <= NS
        assert 0 <= arrival - timestamp_ns(row['arrival_quote_time']) <= NS
        assert D(row['filled_size']) + D(row['remaining_size']) == D(row['requested_size'])
        levels = [(D(p), D(q)) for p, q in (part.split('@') for part in row['execution_levels'].split(';') if part)]
        assert len(levels) == int(row['levels_consumed'])
        assert sum((qty for _, qty in levels), D(0)) == D(row['filled_size'])
        if levels:
            notional = sum((price * qty for price, qty in levels), D(0))
            assert abs(D(row['vwap']) - notional / D(row['filled_size'])) < D('1e-18')
            assert all(price <= D(row['limit_price']) if row['side'] == 'buy' else price >= D(row['limit_price']) for price, _ in levels)
            assert [p for p, _ in levels] == sorted((p for p, _ in levels), reverse=row['side'] == 'sell')
    for row in costs:
        sign = D(1) if row['side'] == 'buy' else D(-1)
        mid, vwap = D(row['decision_mid']), D(row['simulated_vwap'])
        assert row['filled_size'] == by_id[row['order_id']]['filled_size']
        assert vwap == D(by_id[row['order_id']]['vwap']) and D(row['fee_bps']) == 0
        assert abs(D(row['signed_cost_bps']) - sign * (vwap / mid - 1) * 10000) < D('1e-18')
        if row['next_open']:
            boundary = timestamp_ns(row['next_open_time'])
            assert boundary == timestamp_ns(row['minute']) + 60 * NS
            assert candle_opens[boundary // 1_000_000] == D(row['next_open'])
            assert abs(D(row['proxy_signed_cost_bps']) - sign * (D(row['next_open']) / mid - 1) * 10000) < D('1e-18')
            before, after = timestamp_ns(row['proxy_quote_time']), timestamp_ns(row['proxy_quote_next_event_time'])
            assert before <= boundary < after and after - before <= NS
            assert abs(D(row['actual_minus_proxy_bps']) - sign * (vwap - D(row['next_open'])) / mid * 10000) < D('1e-18')
        else:
            assert row['proxy_refusal']
    for item in manifest['feed']['files']:
        if item['status'] == 'available':
            assert hashlib.sha256((HERE / item['file']).read_bytes()).hexdigest() == item['sha256']
    candle = manifest['candles']
    if candle['status'] == 'available':
        assert hashlib.sha256((HERE / candle['file']).read_bytes()).hexdigest() == candle['sha256']
    recomputed_summary = [{k: str(v) for k, v in row.items()} for row in summarize_costs(costs)]
    assert summary == recomputed_summary
    print(f'Export checks passed: {len(reports)} minutes, {len(fills)} order rows, {len(costs)} cost rows, {len(summary)} summary rows')
    return True


if __name__ == '__main__':
    verify()
