"""Summarize saved public source reports and preserve unclassified Lighter fields."""
import csv
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlparse

HERE = Path(__file__).resolve().parent
WORKSPACE = HERE.parent.parent


def write_csv(path, rows):
    if not rows:
        raise ValueError(f'no rows for {path}')
    with path.open('w', newline='', encoding='utf-8') as output:
        writer = csv.DictWriter(output, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def build():
    binance = json.loads((HERE / 'binance/coverage-report.json').read_text())
    lighter = json.loads((HERE / 'lighter/coverage-manifest.json').read_text())
    candidates = {}
    for response in lighter['files']:
        data = (WORKSPACE / response['path']).read_bytes()
        if hashlib.sha256(data).hexdigest() != response['sha256']:
            raise ValueError('lighter_response_digest_mismatch')
        payload = json.loads(data)
        if len(payload['fundings']) != response['response_rows']:
            raise ValueError('lighter_response_count_mismatch')
        for item in payload['fundings']:
            timestamp = item['timestamp']
            if type(timestamp) is not int or not all(isinstance(item[key], str) for key in ('rate', 'direction', 'value')):
                raise ValueError('unexpected_lighter_raw_types')
            if not (1609459200 <= timestamp < 1767225600):
                continue
            row = {'timestamp_original_seconds': timestamp,
                   'timestamp_utc': datetime.fromtimestamp(timestamp, timezone.utc).isoformat().replace('+00:00', 'Z'),
                   'raw_rate': item['rate'], 'raw_direction': item['direction'], 'raw_value': item['value'],
                   'meaning': 'unverified_candidate_not_a_certified_settlement', 'source_response': response['path'],
                   'source_sha256': response['sha256']}
            prior = candidates.get(timestamp)
            if prior and any(prior[k] != row[k] for k in ('raw_rate', 'raw_direction', 'raw_value')):
                raise ValueError('conflicting_lighter_overlap')
            if prior is None:
                candidates[timestamp] = row
    rows = [candidates[k] for k in sorted(candidates)]
    if len(rows) != lighter['candidate_distinct_rows']:
        raise ValueError('lighter_unique_count_mismatch')
    write_csv(HERE / 'lighter/candidate-raw-history.csv', rows)
    empty_windows = []
    for response in lighter['files']:
        if response['response_rows'] == 0:
            params = parse_qs(urlparse(response['url']).query)
            empty_windows.append({'query_start_seconds': params['start_timestamp'][0],
                                  'query_end_seconds': params['end_timestamp'][0],
                                  'status': 'empty_response_not_proof_of_missing_settlements',
                                  'source_response': response['path'], 'source_sha256': response['sha256']})
    if empty_windows:
        write_csv(HERE / 'lighter/empty-query-windows.csv', empty_windows)
    coverage = binance['coverage']
    source_rows = [
        {'venue': 'Binance USD-M', 'instrument': 'BTCUSDT perpetual', 'record_semantics': 'source_archive_calc_time_and_signed_rate',
         'requested_start': binance['requested_start'], 'requested_end_exclusive': binance['requested_end_exclusive'],
         'status': coverage['status'], 'observed_rows': coverage['records'], 'first_original_time': coverage['first_settlement'],
         'last_original_time': coverage['last_settlement'], 'observed_cadence_hours': coverage['cadence_hours'],
         'interior_missing_intervals': coverage['interior_missing_intervals'], 'positive_count': coverage['positive_count'],
         'negative_count': coverage['negative_count'], 'zero_count': coverage['zero_count'],
         'funding_pnl_ready': False, 'limitations': binance['coverage_scope'] + ' Settlement marks are unavailable; REST API probe blocked.'},
        {'venue': 'Lighter', 'instrument': 'BTC perpetual market 1', 'record_semantics': 'unverified_API_history_candidates',
         'requested_start': lighter['query']['start_inclusive'], 'requested_end_exclusive': lighter['query']['end_exclusive'],
         'status': 'unverified_settlement_semantics', 'observed_rows': len(rows),
         'first_original_time': lighter['candidate_first_timestamp_utc'], 'last_original_time': lighter['candidate_last_timestamp_utc'],
         'observed_cadence_hours': 'unknown', 'interior_missing_intervals': 'unknown',
         'positive_count': 'unknown', 'negative_count': 'unknown', 'zero_count': 'unknown',
         'funding_pnl_ready': False, 'limitations': lighter['unresolved_semantics'] + ' ' + lighter['coverage_limitations']}
    ]
    write_csv(HERE / 'funding-inventory.csv', source_rows)
    print(f'Prepared {len(source_rows)} venue rows and {len(rows)} raw Lighter candidate rows; unverified semantics preserved.')
    return source_rows, rows


if __name__ == '__main__':
    build()
