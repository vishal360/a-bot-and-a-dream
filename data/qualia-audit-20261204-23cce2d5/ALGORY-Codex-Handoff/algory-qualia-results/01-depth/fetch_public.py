"""Fetch bounded public minute slices and candles after the verified baseline gate."""
import gzip
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from depth_replay import replay_minute

HERE = Path(__file__).resolve().parent
DATA = HERE / 'data'
LIMIT = 2_000_000
EXPECTED = 'c73de5003e4a859686d85418315aaca52e9c48ce230f87d1a1b7b05d3fd1b981'
BASE = 'https://api.tardis.dev/v1/data-feeds/lighter'
FILTERS = json.dumps([{'channel': 'order_book', 'symbols': ['1']}], separators=(',', ':'))


def fetch(url, destination):
    try:
        with urlopen(Request(url, headers={'Accept-Encoding': 'gzip'}), timeout=20) as response:
            if response.headers.get('Content-Encoding', '').lower() == 'gzip':
                with gzip.GzipFile(fileobj=response) as stream:
                    payload = stream.read(LIMIT + 1)
            else:
                payload = response.read(LIMIT + 1)
            if not payload or len(payload) > LIMIT:
                return {'status': 'refused_size_or_empty', 'http_status': response.status, 'url': url}
            destination.write_bytes(payload)
            return {'status': 'available', 'http_status': response.status, 'url': url,
                    'sha256': hashlib.sha256(payload).hexdigest(), 'bytes': len(payload), 'file': str(destination.relative_to(HERE))}
    except HTTPError as exc:
        return {'status': 'http_error', 'http_status': exc.code, 'url': url}
    except (URLError, TimeoutError, OSError, EOFError) as exc:
        return {'status': 'network_error', 'http_status': 0, 'url': url, 'error': str(exc)}


def main():
    baseline = (DATA / 'lighter-2026-05-01-minute0.jsonl').read_bytes()
    if hashlib.sha256(baseline).hexdigest() != EXPECTED:
        raise ValueError('verified_baseline_sha_mismatch')
    report, _, _ = replay_minute(baseline, '2026-05-01T00:00:00Z')
    if report['invalid_events'] or report['snapshots'] != 1 or not report['accepted']:
        raise ValueError('verified_baseline_replay_failed')
    records = []
    for offset in (1, 2, 3):
        query = urlencode({'from': '2026-05-01', 'offset': offset, 'filters': FILTERS})
        minute = f'2026-05-01T00:0{offset}:00Z'
        result = fetch(f'{BASE}?{query}', DATA / f'lighter-2026-05-01-minute{offset}.jsonl')
        result['minute'] = minute
        records.append(result)
        print(f"{minute}: {result['status']} HTTP {result['http_status']}", flush=True)
    candle_url = 'https://mainnet.zklighter.elliot.ai/api/v1/candles?' + urlencode({
        'market_id': 1, 'resolution': '1m', 'start_timestamp': 1777593600,
        'end_timestamp': 1777593900, 'count_back': 5})
    candle = fetch(candle_url, DATA / 'lighter-btc-2026-05-01-candles.json')
    print(f"candle: {candle['status']} HTTP {candle['http_status']}", flush=True)
    result = {'checked_utc': datetime.now(timezone.utc).isoformat(), 'feed_attempts': records, 'candles': candle}
    (HERE / 'fetch-results.json').write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
