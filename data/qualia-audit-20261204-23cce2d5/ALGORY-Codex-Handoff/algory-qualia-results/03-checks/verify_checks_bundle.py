"""Verify delivered public funding inputs, synthetic stresses and reviewer artifacts."""
import csv
import hashlib
import json
import subprocess
import sys
import tarfile
from pathlib import Path

from cost_threshold import compute, net_excess

HERE = Path(__file__).resolve().parent
WORKSPACE = HERE.parent.parent


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def csv_rows(path):
    with path.open(newline='', encoding='utf-8') as handle:
        return list(csv.DictReader(handle))


def verify():
    manifest = json.loads((HERE / 'checks-manifest.json').read_text())
    for name, digest in manifest['artifact_sha256'].items():
        assert sha(HERE / name) == digest, f'mismatch: {name}'
    subprocess.run([sys.executable, '-B', str(HERE / 'binance/verify_funding.py')], check=True)
    lighter = json.loads((HERE / 'lighter/coverage-manifest.json').read_text())
    original = {}
    for response in lighter['files']:
        path = WORKSPACE / response['path']
        assert sha(path) == response['sha256']
        body = json.loads(path.read_text())
        assert len(body['fundings']) == response['response_rows']
        for item in body['fundings']:
            timestamp = item['timestamp']
            if 1609459200 <= timestamp < 1767225600:
                if timestamp in original:
                    assert original[timestamp] == item
                original[timestamp] = item
    candidate = csv_rows(HERE / 'lighter/candidate-raw-history.csv')
    assert len(candidate) == lighter['candidate_distinct_rows'] == len(original)
    assert [int(row['timestamp_original_seconds']) for row in candidate] == sorted(original)
    for row in candidate:
        item = original[int(row['timestamp_original_seconds'])]
        assert (row['raw_rate'], row['raw_direction'], row['raw_value']) == (item['rate'], item['direction'], item['value'])
        assert row['meaning'] == 'unverified_candidate_not_a_certified_settlement'
        assert sha(WORKSPACE / row['source_response']) == row['source_sha256']
    fixtures = json.loads((HERE / 'cost-stress-fixtures.json').read_text())
    expected = []
    for case in fixtures['cases']:
        result = compute(case, fixtures['reference_capital_usdt'])
        for cost in fixtures['cost_stress_bps_per_side']:
            expected.append({'scenario': case['id'], 'input_scope': 'synthetic_assumption',
                             **{key: str(value) if value is not None else '' for key, value in result.items()},
                             'one_way_cost_bps': cost, 'net_excess_bps': str(net_excess(result, cost))})
    assert csv_rows(HERE / 'synthetic-cost-stresses.csv') == expected
    sys.path.insert(0, str(HERE / 'reviewer'))
    from evaluate_reviewer import validate_all
    cases, labels, _, _ = validate_all(HERE / 'reviewer')
    with tarfile.open(HERE / 'reviewer-input.tar.gz', 'r:gz') as archive:
        names = set(archive.getnames())
        assert 'cases.jsonl' in names and 'evidence-manifest.json' in names and 'README.md' in names
        assert not any('gold' in name or 'generator' in name or 'generate_reviewer' in name or 'evaluate_reviewer' in name for name in names)
        assert archive.extractfile('cases.jsonl').read() == (HERE / 'reviewer/cases.jsonl').read_bytes()
        for name, digest in json.loads((HERE / 'reviewer/evidence-manifest.json').read_text()).items():
            assert hashlib.sha256(archive.extractfile(name).read()).hexdigest() == digest
    with tarfile.open(HERE / 'reviewer-gold.tar.gz', 'r:gz') as archive:
        assert archive.extractfile('gold.jsonl').read() == (HERE / 'reviewer/gold.jsonl').read_bytes()
    print(f'Verified {len(manifest["artifact_sha256"])} file digests, {len(candidate)} unclassified Lighter rows, {len(expected)} synthetic stresses and {len(cases)} reviewer cases; no historical returns evaluated.')
    return True


if __name__ == '__main__':
    verify()
