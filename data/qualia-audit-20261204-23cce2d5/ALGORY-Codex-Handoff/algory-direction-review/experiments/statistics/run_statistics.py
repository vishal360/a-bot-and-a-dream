"""Run the frozen synthetic C/F experiments and optionally capture their rows."""
import argparse
import asyncio
import csv
import hashlib
import json
from pathlib import Path

import forecast
import trade_floor

TASK = 'T-387435d4b0af'
TABLE = 'algory-direction-statistics'
HERE = Path(__file__).resolve().parent


def run():
    settings = json.loads((HERE / 'protocol.json').read_text())
    rows = []

    def add(case, method, metric, unit, value, n):
        rows.append(dict(case=case, method=method, metric=metric, unit=unit, value=float(value), n=int(n)))

    trade_floor.run(settings['C'], add)
    forecast.run(settings['F'], add)
    return rows


async def capture(rows, ids):
    import qualia

    table = qualia.table(TABLE, title='Synthetic trade-floor and volatility forecast checks')
    receipt = await table.write(rows, row_ids=ids)
    print('Table receipt:', {k: v for k, v in receipt.items() if k not in {'row_ids', 'rows'}})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--capture', action='store_true')
    args = parser.parse_args()
    rows = run()
    ids = [':'.join((TASK, row['case'], row['method'], row['metric'])) for row in rows]
    assert len(set(ids)) == len(ids)
    with args.out.open('w', newline='') as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    print('Rows:', len(rows), 'SHA-256:', hashlib.sha256(args.out.read_bytes()).hexdigest())
    if args.capture:
        asyncio.run(capture(rows, ids))


if __name__ == '__main__':
    main()
