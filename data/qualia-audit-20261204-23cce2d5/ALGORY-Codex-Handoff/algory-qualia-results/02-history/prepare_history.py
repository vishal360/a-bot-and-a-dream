"""Build causal signal and matched-placebo artifacts only; never compute returns."""
import argparse
import asyncio
import csv
import hashlib
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from history_signals import HOUR_MS, RULES, generate_signals, read_bars
from history_placebos import SEEDS, long_runs, make_placebo

HERE = Path(__file__).resolve().parent
DEV_START = 1609459200000  # 2021-01-01 00:00 UTC
DEV_END = 1704067200000    # 2024-01-01 00:00 UTC, exclusive


def write_csv(path, records):
    if not records:
        raise ValueError(f'cannot write empty records: {path}')
    with path.open('w', newline='', encoding='utf-8') as out:
        writer = csv.DictWriter(out, fieldnames=list(records[0]))
        writer.writeheader()
        writer.writerows(records)


def year_summaries(signals):
    groups, previous = {}, {rule: 0 for rule in RULES}
    for row in signals:
        year = datetime.fromtimestamp(row['open_time_ms'] // 1000, timezone.utc).year
        for rule in RULES:
            key = year, rule
            if key not in groups:
                groups[key] = {'year': year, 'rule': rule, 'hours': 0, 'long_hours': 0,
                               'entry_signals': 0, 'exit_signals': 0, 'executed_entries': 0,
                               'executed_exits': 0, 'turnover_sides': 0, 'exposure_fraction': 0.0}
            record = groups[key]
            current = row[f'{rule}_position']
            record['hours'] += 1
            record['long_hours'] += current
            record['entry_signals'] += row[f'{rule}_entry_signal']
            record['exit_signals'] += row[f'{rule}_exit_signal']
            record['executed_entries'] += int(current > previous[rule])
            record['executed_exits'] += int(current < previous[rule])
            record['turnover_sides'] += abs(current - previous[rule])
            previous[rule] = current
    for record in groups.values():
        record['exposure_fraction'] = record['long_hours'] / record['hours']
    return sorted(groups.values(), key=lambda r: (r['year'], r['rule']))


def build():
    manifest = json.loads((HERE / 'source-manifest.json').read_text())
    data = HERE / 'data' / 'btcusdt-1h.csv'
    if hashlib.sha256(data.read_bytes()).hexdigest() != manifest['canonical_sha256']:
        raise ValueError('canonical_source_digest_mismatch')
    if manifest['failed_months'] != 0 or manifest['observed_hours'] != 43824:
        raise ValueError('incomplete_source_archive')
    bars = read_bars(data)
    signals = generate_signals(bars)
    if len(signals) != 43824 or signals[0]['open_time_ms'] != DEV_START or signals[-1]['open_time_ms'] != 1767222000000:
        raise ValueError('unexpected_history_boundaries')
    write_csv(HERE / 'signal-positions.csv', signals)
    summaries = year_summaries(signals)
    write_csv(HERE / 'yearly-signal-summary.csv', summaries)
    dev = [row for row in signals if DEV_START <= row['open_time_ms'] < DEV_END]
    original = [row['breakout_position'] for row in dev]
    base_runs = long_runs(original)
    base_lengths = Counter(b-a for a, b in base_runs)
    placebos = {seed: make_placebo(original, seed) for seed in SEEDS}
    schedules, trades, diagnostics = [], [], []
    for i, row in enumerate(dev):
        schedules.append({'open_time_ms': row['open_time_ms'], 'breakout_position': original[i],
                          **{f'seed_{seed}': placebos[seed][i] for seed in SEEDS}})
    for name, positions in [('breakout', original)] + [(str(seed), placebos[seed]) for seed in SEEDS]:
        runs = long_runs(positions)
        lengths = Counter(b-a for a, b in runs)
        first_censored, last_censored = bool(positions[0]), bool(positions[-1])
        for a, b in runs:
            trades.append({'schedule': name, 'start_open_ms': dev[a]['open_time_ms'],
                           'end_open_ms_exclusive': dev[b-1]['open_time_ms'] + HOUR_MS,
                           'long_hours': b-a, 'initial_censored': int(a == 0 and first_censored),
                           'terminal_censored': int(b == len(dev) and last_censored)})
        diagnostics.append({'schedule': name, 'hours': len(positions), 'long_hours': sum(positions),
                            'long_runs': len(runs), 'entry_transitions': sum(p == 1 and (i == 0 or positions[i-1] == 0) for i, p in enumerate(positions)),
                            'exit_transitions': sum(p == 0 and i > 0 and positions[i-1] == 1 for i, p in enumerate(positions)),
                            'initial_long': int(first_censored), 'terminal_long': int(last_censored),
                            'holding_profile_matches_breakout': lengths == base_lengths,
                            'exposure_matches_breakout': sum(positions) == sum(original),
                            'run_count_matches_breakout': len(runs) == len(base_runs)})
    write_csv(HERE / 'dev-placebo-positions.csv', schedules)
    if trades:
        write_csv(HERE / 'dev-placebo-trades.csv', trades)
    write_csv(HERE / 'dev-placebo-matching.csv', diagnostics)
    (HERE / 'seed-list.json').write_text(json.dumps({'seeds': list(SEEDS), 'rng': 'Python random.Random; record Python version in admission manifest'}, indent=2) + '\n')
    print(f'Prepared {len(signals)} signals, {len(summaries)} year/rule summaries and {len(placebos)} matched development schedules; no returns computed.', flush=True)
    return summaries, diagnostics


async def record_evidence(summaries, diagnostics):
    import qualia
    table = qualia.table('algory-history-signal-descriptives', title='Historical signal descriptions by year', replace_own=True)
    print('Signal table:', await table.write(summaries, row_ids=[f"{r['year']}-{r['rule']}" for r in summaries]))
    placebo_table = qualia.table('algory-history-placebo-matching', title='Development placebo matching', replace_own=True)
    print('Placebo table:', await placebo_table.write(diagnostics, row_ids=[r['schedule'] for r in diagnostics]))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--record-evidence', action='store_true')
    args = parser.parse_args()
    summaries, diagnostics = build()
    if args.record_evidence:
        asyncio.run(record_evidence(summaries, diagnostics))


if __name__ == '__main__':
    main()
