"""Hash the public funding inventory, synthetic stresses, and reviewer handoff."""
import hashlib
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
WORKSPACE = HERE.parent.parent
FIXED = (
    'README.md', 'cost-model-assumptions.md', 'funding-inventory.csv',
    'cost-stress-fixtures.json', 'synthetic-cost-stresses.csv', 'cost_threshold.py',
    'build_cost_stresses.py', 'test_cost_threshold.py', 'build_funding_inventory.py',
    'build_checks_manifest.py', 'verify_checks_bundle.py',
    'binance/collect_funding.py', 'binance/verify_funding.py', 'binance/check_timestamp_offsets.py',
    'binance/test_collect_funding.py', 'binance/coverage-report.json', 'binance/data/btcusdt-funding.csv',
    'lighter/collect_funding.py', 'lighter/coverage-manifest.json', 'lighter/pilot-manifest.json',
    'lighter/candidate-raw-history.csv', 'lighter/empty-query-windows.csv',
    'reviewer/cases.jsonl', 'reviewer/gold.jsonl', 'reviewer/evidence-manifest.json', 'reviewer/README.md',
    'reviewer/generate_reviewer_fixtures.py', 'reviewer/evaluate_reviewer.py', 'reviewer/test_reviewer_fixtures.py',
    'reviewer/record_reviewer_evidence.py', 'reviewer/run_reviewer_tests.py',
    'reviewer-input.tar.gz', 'reviewer-gold.tar.gz')


def within_bundle(workspace_path):
    absolute = (WORKSPACE / workspace_path).resolve()
    if not absolute.is_relative_to(HERE):
        raise ValueError('source_path_outside_bundle')
    return absolute.relative_to(HERE).as_posix()


def build():
    binance = json.loads((HERE / 'binance/coverage-report.json').read_text())
    lighter = json.loads((HERE / 'lighter/coverage-manifest.json').read_text())
    evidence = json.loads((HERE / 'reviewer/evidence-manifest.json').read_text())
    files = set(FIXED)
    for month in binance['months']:
        files.update((within_bundle(month['archive_path']), within_bundle(month['checksum_path'])))
    files.add(within_bundle(binance['api_probe']['path']))
    for response in lighter['files']:
        files.add(within_bundle(response['path']))
    files.update('reviewer/' + name for name in evidence)
    hashes = {name: hashlib.sha256((HERE / name).read_bytes()).hexdigest() for name in sorted(files)}
    result = {
        'scope': 'Public 2021–2025 BTC perpetual funding inventory, synthetic fixed-path costs, and synthetic reviewer fixtures; no strategy P&L or reviewer-model evaluation.',
        'artifact_sha256': hashes,
        'cpu_only_compute_credit_cap': 1,
        'sources': {'Binance USD-M BTCUSDT': 'binance/coverage-report.json', 'Lighter BTC market 1': 'lighter/coverage-manifest.json'},
        'timestamp_warning': 'Preserve original Binance calc_time; millisecond offsets can change event ordering. Actual settlement-vs-fill ordering is unresolved.',
        'funding_warning': 'Binance settlement marks unavailable, and funding-history API is location-restricted. Lighter rate/sign/timestamp semantics are unverified; no settlement/cashflow assertion.',
        'scoring_gate': 'Historical candidate results must remain unscored until ALGORY admits the actual engine, inputs and configurations; this document does not grant admission.',
        'reviewer_security': 'Use reviewer-input.tar.gz as model input; retain reviewer-gold.tar.gz and reviewer/gold.jsonl outside the reviewer context. Fixture hashes are not signatures.',
        'notebook': 'The notebook is delivered separately from this manifest and portable archive.'}
    (HERE / 'checks-manifest.json').write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    print(f'Pinned {len(hashes)} source and handoff artifacts; no strategy scores were computed.')
    return result


if __name__ == '__main__':
    build()
