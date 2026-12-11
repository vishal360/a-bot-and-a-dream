"""Rebuild the CPU-only pilot from downloaded sources; no trading strategy is scored."""
import csv
import hashlib
import json
from decimal import Decimal
from pathlib import Path

from depth_replay import (DECISION_SECONDS, NETWORK_DELAYS_MS, NS, SIDES, SIZES,
                          VENUE_DELAY_MS, format_ns, replay_minute, timestamp_ns, write_csv)
from proxy_join import join_proxy

HERE = Path(__file__).resolve().parent
EXPECTED = 'c73de5003e4a859686d85418315aaca52e9c48ce230f87d1a1b7b05d3fd1b981'
BASE_MINUTE = '2026-05-01T00:00:00Z'


def refused_source(minute, reason):
    start = timestamp_ns(minute)
    rows = []
    for sec in DECISION_SECONDS:
        for network in NETWORK_DELAYS_MS:
            for side in SIDES:
                for size in SIZES:
                    decision = start + sec * NS
                    rows.append({'minute': minute, 'order_id': f'{minute}-{len(rows):03}',
                                 'decision_time': format_ns(decision),
                                 'arrival_time': format_ns(decision + (VENUE_DELAY_MS + network) * 1_000_000),
                                 'side': side, 'requested_size': str(size), 'venue_delay_ms': VENUE_DELAY_MS,
                                 'network_delay_ms': network, 'limit_price': '', 'refusal': reason,
                                 'decision_quote_time': '', 'arrival_quote_time': '', 'filled_size': '',
                                 'remaining_size': '', 'vwap': '', 'status': 'refused', 'levels_consumed': '', 'execution_levels': ''})
    report = {'minute': minute, 'sha256': '', 'messages': 0, 'history_minutes': 0, 'first_receive': '',
              'last_receive': '', 'snapshots': 0, 'updates': 0, 'invalid_events': 0, 'invalid_reason': reason,
              'observation_gaps': 0, 'orders': len(rows), 'accepted': 0, 'full': 0, 'partial': 0,
              'unfilled': 0, 'refused': len(rows), 'refusals': {reason: len(rows)}, 'proxy_joined': 0}
    return report, rows, []


def summarize_costs(costs):
    groups = {}
    for row in costs:
        key = (row['side'], row['requested_size'], row['network_delay_ms'])
        groups.setdefault(key, []).append(row)
    summaries = []
    for (side, size, network), rows in sorted(groups.items()):
        paired = [row for row in rows if row['proxy_signed_cost_bps']]
        mean = lambda xs: sum(xs, Decimal(0)) / len(xs) if xs else None
        summaries.append({'side': side, 'requested_size': size, 'network_delay_ms': network,
                          'observations': len(rows),
                          'mean_filled_size': str(mean([Decimal(row['filled_size']) for row in rows])),
                          'mean_actual_cost_bps': str(mean([Decimal(row['signed_cost_bps']) for row in rows])),
                          'proxy_pairs': len(paired),
                          'paired_mean_actual_cost_bps': str(mean([Decimal(row['signed_cost_bps']) for row in paired])) if paired else '',
                          'paired_mean_proxy_cost_bps': str(mean([Decimal(row['proxy_signed_cost_bps']) for row in paired])) if paired else '',
                          'paired_mean_actual_minus_proxy_bps': str(mean([Decimal(row['actual_minus_proxy_bps']) for row in paired])) if paired else ''})
    return summaries


def write_manifest(entries, fetched):
    metadata = HERE / 'data/lighter-market-1-metadata.json'
    manifest = {
        'scope': 'CPU-only exploratory order-book replay; no strategy scoring',
        'market': 'Lighter market ID 1; current public metadata identifies BTC perpetual, historical mapping not independently verified',
        'feed': {'endpoint': 'https://api.tardis.dev/v1/data-feeds/lighter', 'filters': {'channel': 'order_book', 'symbols': ['1']},
                 'documentation': ['https://docs.tardis.dev/api/http-api-reference', 'https://docs.tardis.dev/historical-data-details/lighter',
                                   'https://docs.lighter.xyz/api/websocket.md', 'https://docs.tardis.dev/faq/order-books'],
                 'files': entries},
        'candles': {**fetched['candles'], 'documentation': 'https://apidocs.lighter.xyz/reference/candles',
                    'meaning': 'Next minute bar open is a trade-price proxy, not an executable price at the boundary; actual trade time is not established.'},
        'metadata': {'url': 'https://mainnet.zklighter.elliot.ai/api/v1/orderBooks?market_id=1',
                     'file': str(metadata.relative_to(HERE)), 'sha256': hashlib.sha256(metadata.read_bytes()).hexdigest() if metadata.exists() else None,
                     'caution': 'Current metadata; historical settings unverified. Decimal precision is interpreted as an inferred grid.'},
        'schedule': {'seconds_utc': list(DECISION_SECONDS), 'sides': list(SIDES), 'sizes_base': [str(x) for x in SIZES],
                     'venue_delay_ms': VENUE_DELAY_MS, 'extra_one_way_network_delay_ms': list(NETWORK_DELAYS_MS),
                     'limit': 'Decision mid +/- 1%, buy rounded down and sell rounded up to inferred 0.1 price precision.',
                     'fee_bps': 0, 'fee_and_delay_source': 'https://docs.lighter.xyz/developers/reference/account-types',
                     'fee_and_delay_caution': 'Current Standard regular taker schedule is a scenario, not verified historical terms; queueing and other latency omitted.'},
        'rules': {'book': 'First valid snapshot then atomic absolute level replacements; zero deletes; preserve source receive order and tie order.',
                  'integrity': 'Refuse missing snapshot, nonce discontinuity, crossed/empty book, malformed data, wrong channel, out-of-order receive time; invalidity persists without a fresh independent snapshot.',
                  'freshness': 'Last receive no more than 1 second old; refuse across an inter-event gap greater than 1 second and beyond final observed receive time.',
                  'history': 'Carry a snapshot across consecutive downloaded minutes only, requiring a continuous nonce chain; never bridge a missing source minute.',
                  'ioc': 'Independent instantaneous sweeps of displayed arrival depth up to limit, partial remainder canceled; no impact, competition, position, account constraints, or counterfactual book depletion.',
                  'cost_bps': '10000 * side_sign * (simulated_vwap / decision_mid - 1), buy +1 and sell -1; fee zero.',
                  'proxy': 'Join only if exact next-minute candle exists and continuous nonce-verified source observations bracket the boundary within 1 second. Report proxy and actual separately; paired difference is 10000 * side_sign * (actual_vwap - next_open) / decision_mid.',
                  'clock': 'Tardis local receive times are a proxy for book availability, not exchange execution timestamps; upstream market-data age is not verified and no actual fill is claimed.',
                  'native_delta_caveat': 'Zero-size deletion follows the requested rule and Tardis normalized L2 guidance; the native feed rule was not independently established from the cited venue documentation.'},
        'run_limit': 'Stop after this first verified result; no GPUs. Hard cap is earlier of four hours and 3 credits.'}
    (HERE / 'source-assumptions-manifest.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')


def run_pilot():
    baseline = (HERE / 'data/lighter-2026-05-01-minute0.jsonl').read_bytes()
    if hashlib.sha256(baseline).hexdigest() != EXPECTED:
        raise ValueError('verified_baseline_sha_mismatch')
    test, _, _ = replay_minute(baseline, BASE_MINUTE)
    if test['snapshots'] != 1 or test['invalid_events'] or not test['accepted']:
        raise ValueError('verified_baseline_replay_failed')
    fetched = json.loads((HERE / 'fetch-results.json').read_text())
    entries = [{'minute': BASE_MINUTE, 'status': 'available', 'file': 'data/lighter-2026-05-01-minute0.jsonl',
                'sha256': EXPECTED, 'request_from': '2026-05-01', 'request_offset_minutes': 0}]
    entries.extend(fetched['feed_attempts'])
    candles = {}
    if fetched['candles']['status'] == 'available':
        candles = json.loads((HERE / fetched['candles']['file']).read_text(), parse_float=Decimal)
    reports, all_fills, all_costs, history = [], [], [], []
    slices = []
    for entry in entries:
        if entry['status'] == 'available':
            payload = (HERE / entry['file']).read_bytes()
            if hashlib.sha256(payload).hexdigest() != entry['sha256']:
                raise ValueError(f"source_digest_mismatch: {entry['minute']}")
            slices.append((payload, entry['minute']))
    for entry in entries:
        minute = entry['minute']
        if entry['status'] != 'available':
            report, fills, costs = refused_source(minute, f"source_{entry['status']}")
            history = []
        else:
            payload = (HERE / entry['file']).read_bytes()
            try:
                report, fills, costs = replay_minute(payload, minute, history=history)
                history.append((payload, minute))
            except (ValueError, KeyError, TypeError) as exc:
                report, fills, costs = refused_source(minute, f'replay_error:{exc}')
                history = []
        join_proxy(costs, candles, slices)
        report['proxy_joined'] = sum(bool(row['next_open']) for row in costs)
        report['availability'] = entry['status']
        reports.append(report)
        all_fills.extend(fills)
        all_costs.extend(costs)
        print(f"{minute}: {report['accepted']}/{report['orders']} accepted, {report['refused']} refused, {report['proxy_joined']} proxy joins")
    write_csv(HERE / 'depth-fills.csv', all_fills, list(all_fills[0]))
    if all_costs:
        write_csv(HERE / 'depth-costs.csv', all_costs, list(all_costs[0]))
        summary = summarize_costs(all_costs)
        write_csv(HERE / 'depth-cost-summary.csv', summary, list(summary[0]))
    (HERE / 'minute-coverage.json').write_text(json.dumps(reports, indent=2) + '\n', encoding='utf-8')
    write_manifest(entries, fetched)
    return reports, all_fills, all_costs


if __name__ == '__main__':
    run_pilot()
