"""Capture structured measurements from the saved original clean run."""
import asyncio
import json
import sys
from pathlib import Path

import qualia


async def main(directory):
    rows = []

    def add(case, method, metric, unit, value, n=1):
        rows.append({'case': case, 'method': method, 'metric': metric, 'unit': unit,
                     'value': float(value), 'n': n})

    continuity = json.loads((directory / 'continuity.json').read_text())
    for case, output in continuity.items():
        for row in output['decisions']:
            label = f"{case}:{row['stage']}"
            for method in ('strict', 'gapAware', 'parallel', 'tradeDependent', 'releaseContinuous', 'markKnown'):
                add(label, method, 'eligible', 'indicator', row[method])
    comparison = json.loads((directory / 'comparison.json').read_text())
    actual = json.loads((directory / 'algory.json').read_text())
    for case, output in comparison.items():
        for name, key in [('raw_level_oracle', 'raw_cap_exact'), ('available_level_oracle', 'available_cap_exact')]:
            add(case, name, 'exact_match_to_algory', 'indicator', output[key], len(output['oracle']['trace']))
        for name, result in [('raw_level_oracle', output['oracle']['terminal']),
                             ('available_level_oracle', output['available_cap_oracle']['terminal']),
                             ('algory', [actual[case]['fundedLong']['terminal']['positionAtoms'], actual[case]['fundedLong']['terminal']['cashMicros']])]:
            add(case, name, 'terminal_position', 'BTC atoms (1e-5)', result[0])
            add(case, name, 'terminal_cash', 'micro-USDC', result[1])
    funding = json.loads((directory / 'funding.json').read_text())
    for name, error in funding['admission'].items():
        add(name, 'funding_history_validator', 'accepted', 'indicator', error is None)
    for row in funding['boundaryCases']:
        add(f"fill_offset_ms:{row['offsetMs']}", 'paper_ledger', 'funding_payment', 'micro-USDC', row['paymentMicros'])
        add(f"fill_offset_ms:{row['offsetMs']}", 'paper_ledger', 'free_cash', 'micro-USDC', row['cashMicros'])
    for row in funding['directionCases']:
        add(f"{row['payer']}:{row['quantityAtoms']}", 'paper_ledger', 'funding_payment', 'micro-USDC', row['paymentMicros'])
    for row in funding['proxyCases']:
        for metric, unit, field in [('valuation_error', 'micro-USDC', 'valuationErrorMicros'),
                                    ('funding_error', 'micro-USDC', 'hypotheticalMarkScaledFundingErrorMicros'),
                                    ('price_proxy_error', 'basis points', 'basisErrorBps')]:
            add(row['name'], 'candle_close_minus_mark', metric, unit, row[field])
    table = qualia.table('algory-direction-replay', title='Synthetic replay and funding comparisons')
    ids = [f"T-bc0f084795e5:{r['case']}:{r['method']}:{r['metric']}" for r in rows]
    receipt = await table.write(rows, row_ids=ids)
    print(receipt)
    print('rows:', len(rows))


if __name__ == '__main__':
    asyncio.run(main(Path(sys.argv[1])))
