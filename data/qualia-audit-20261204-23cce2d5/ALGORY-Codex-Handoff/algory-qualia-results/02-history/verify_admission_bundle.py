"""Recompute descriptive artifacts and check admission hashes; no returns are evaluated."""
import csv
import hashlib
import json
from pathlib import Path
from collections import Counter

from history_signals import RULES, generate_signals, read_bars
from history_placebos import SEEDS, long_runs, make_placebo
from prepare_history import DEV_START, DEV_END, year_summaries

HERE = Path(__file__).resolve().parent


def csv_rows(name):
    with (HERE / name).open(newline='', encoding='utf-8') as source:
        return list(csv.DictReader(source))


def verify():
    manifest = json.loads((HERE / 'scoring-admission-manifest.json').read_text())
    assert manifest['status'] == 'PROPOSED_FOR_ADMISSION_NOT_ADMITTED'
    for name, digest in manifest['artifact_sha256'].items():
        assert hashlib.sha256((HERE / name).read_bytes()).hexdigest() == digest, f'digest mismatch: {name}'
    candidate = json.loads((HERE / 'candidate-specifications.json').read_text())
    assert [s['id'] for s in candidate['strategies']] == list(RULES)
    assert candidate['placebos']['seeds'] == list(SEEDS)
    bars = read_bars(HERE / 'data/btcusdt-1h.csv')
    signals = generate_signals(bars)
    exported = csv_rows('signal-positions.csv')
    assert len(signals) == len(exported)
    assert all({k: str(v) for k, v in expected.items()} == actual for expected, actual in zip(signals, exported))
    expected_summary = [{k: str(v) for k, v in row.items()} for row in year_summaries(signals)]
    assert csv_rows('yearly-signal-summary.csv') == expected_summary
    dev = [r for r in signals if DEV_START <= r['open_time_ms'] < DEV_END]
    original = [r['breakout_position'] for r in dev]
    placebo_rows = csv_rows('dev-placebo-positions.csv')
    assert len(dev) == len(placebo_rows)
    assert [int(r['open_time_ms']) for r in placebo_rows] == [r['open_time_ms'] for r in dev]
    assert [int(r['breakout_position']) for r in placebo_rows] == original
    expected_lengths = Counter(b-a for a, b in long_runs(original))
    for seed in SEEDS:
        positions = [int(row[f'seed_{seed}']) for row in placebo_rows]
        assert positions == make_placebo(original, seed)
        assert sum(positions) == sum(original)
        assert Counter(b-a for a, b in long_runs(positions)) == expected_lengths
        assert positions[0] == original[0] and positions[-1] == original[-1]
    matching = csv_rows('dev-placebo-matching.csv')
    assert len(matching) == len(SEEDS) + 1
    assert all(r['holding_profile_matches_breakout'] == r['exposure_matches_breakout'] == r['run_count_matches_breakout'] == 'True' for r in matching)
    print(f'Admission checks passed: {len(signals)} causal rows, {len(SEEDS)} matched development schedules, {len(manifest["artifact_sha256"])} locked hashes; no returns evaluated.')
    return True


if __name__ == '__main__':
    verify()
