"""Export predetermined synthetic cost stresses and optionally capture their table."""
import argparse
import asyncio
import csv
import json
from pathlib import Path

from cost_threshold import compute, net_excess

HERE = Path(__file__).resolve().parent


def build():
    fixture = json.loads((HERE / 'cost-stress-fixtures.json').read_text())
    records = []
    for case in fixture['cases']:
        calculation = compute(case, fixture['reference_capital_usdt'])
        for cost in fixture['cost_stress_bps_per_side']:
            row = {'scenario': case['id'], 'input_scope': 'synthetic_assumption',
                   **{key: str(value) if value is not None else '' for key, value in calculation.items()},
                   'one_way_cost_bps': cost, 'net_excess_bps': str(net_excess(calculation, cost))}
            records.append(row)
    path = HERE / 'synthetic-cost-stresses.csv'
    with path.open('w', newline='', encoding='utf-8') as output:
        writer = csv.DictWriter(output, fieldnames=list(records[0]))
        writer.writeheader()
        writer.writerows(records)
    print(f'Wrote {len(records)} synthetic stress rows; no historical return inputs used.')
    return records


async def record_evidence(records):
    import qualia
    text_fields = {'scenario', 'input_scope', 'classification'}
    data = [{key: (value if key in text_fields else float(value) if value else None)
             for key, value in row.items()} for row in records]
    table = qualia.table('algory-synthetic-cost-stresses-03', title='Synthetic paired cost stresses', replace_own=True)
    receipt = await table.write(data, row_ids=[f"{r['scenario']}-{r['one_way_cost_bps']}" for r in records])
    print('Evidence table:', receipt)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--record-evidence', action='store_true')
    args = parser.parse_args()
    records = build()
    if args.record_evidence:
        asyncio.run(record_evidence(records))


if __name__ == '__main__':
    main()
