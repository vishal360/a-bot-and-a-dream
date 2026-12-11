"""Re-derive storage sensitivity from the published one-hour archive, not raw market data."""
import argparse
import asyncio
from decimal import Decimal
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]


async def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--capture', action='store_true')
    args = parser.parse_args()
    docs = ROOT / 'upstream/docs'
    runbook = (docs / 'BTC_OPERATOR_RUNBOOK.md').read_text()
    bytes_in_hour = int(re.search(r'The archive occupied ([0-9,]+) bytes', runbook)[1].replace(',', ''))
    recorder = (ROOT / 'upstream/scripts/record-btc-archive.ts').read_text()
    cap_hours = int(re.search(r'--utc-hours 1\.\.(\d+)', recorder)[1])
    cap_mib = int(re.search(r'--max-mib 64\.\.(\d+)', recorder)[1])
    rule = (ROOT / 'upstream/src/btc-hourly-breakout.ts').read_text()
    warmup_hours = max(int(re.search(rf'{side}Lookback: (\d+)', rule)[1]) for side in ('entry', 'exit'))
    cap_bytes = cap_mib * 2**20
    table = []
    for hours in (25, cap_hours, warmup_hours + 1 + 2 * 30):
        table.append(dict(hours=hours, ideal_closed_round_trips=max(0, hours - warmup_hours - 1) // 2,
                          extrapolated_archive_bytes=bytes_in_hour * hours, archive_cap_bytes=cap_bytes))
    source_open = {i for i, line in enumerate((docs / 'BTC_ROADMAP.md').read_text().splitlines(), 1) if line.startswith('- [ ] ')}
    covered_open = set(map(int, re.findall(r'^\| (\d+) ', (ROOT / 'roadmap-delta.md').read_text(), flags=re.M)))
    assert source_open == covered_open, (source_open - covered_open, covered_open - source_open)
    result = dict(scope='one published exact UTC hour; linear storage scenario excludes buffers and overhead',
                  exact_hour_observation_bytes=bytes_in_hour, cap_hours=cap_hours,
                  cap_at_observed_rate_hours=str(round(Decimal(cap_bytes) / Decimal(bytes_in_hour), 4)),
                  cases=table, roadmap_open_items=len(source_open))
    print(json.dumps(result, indent=2))
    (Path(__file__).parent / 'sizing-results.json').write_text(json.dumps(result, indent=2) + '\n')
    if args.capture:
        import qualia
        print(await qualia.table('algory-direction-recorder-sizing', title='Archive storage at the observed single-hour byte rate').write(
            table, row_ids=[f"h{row['hours']}" for row in table]))


if __name__ == '__main__':
    asyncio.run(main())
