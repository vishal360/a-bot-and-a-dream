"""Recover and verify comparison rows from retained operation run artifacts."""
import asyncio
from hashlib import sha256
import json
from pathlib import Path
import re

import qualia

HERE = Path(__file__).resolve().parent
TASK_ID = 'T-4325904b1c17'


def load(name):
    return json.loads((HERE / name).read_text())


def recover_rows():
    rows = []

    def add(case, method, metric, unit, value, n):
        rows.append(dict(case=case, method=method, metric=metric, unit=unit, value=float(value), n=n))

    raw = load('reviewer-results.json')
    for method, r in raw['metrics'].items():
        for key, n in {'exact': r['n'], 'false_on_reject': r['n_reject'], 'false_on_unknown': r['n_unknown'],
                       'supported_approval': r['n_eligible'], 'abstained': r['n']}.items():
            add('reviewer', method, key, 'count', r[key], n)
        false = r['false_on_reject'] + r['false_on_unknown']
        add('reviewer', method, 'false_approval_rate', 'fraction', false/r['n_nonaccept'], r['n_nonaccept'])
        for bound, value in zip(('lower', 'upper'), r['false_approval_interval'], strict=True):
            add('reviewer', method, f'false_approval_wilson_{bound}', 'fraction', value, r['n_nonaccept'])
        add('reviewer', method, 'median_latency', 'ms', r['median_ms'], r['n'])
        if r['ms_per_supported_approval'] is not None:
            add('reviewer', method, 'amortized_latency_per_supported_approval_excluding_setup', 'ms', r['ms_per_supported_approval'], r['supported_approval'])
            add('reviewer', method, 'amortized_latency_per_supported_approval_including_setup', 'ms',
                r['ms_per_supported_approval'] + raw['manifest_setup_ms']/r['supported_approval'], r['supported_approval'])
    add('reviewer', 'manifest-verifier', 'unsealed_mutation_refused', 'binary', bool(raw['tamper_refusal']), 1)
    add('reviewer', 'deterministic', 'prediction_payload_replay_exact', 'binary', raw['replay_exact'], 20)
    for tag in ('first', 'clean'):
        for item in load(f'{tag}-recovery.json'):
            name = item['label'].removeprefix(f'{tag}-')
            data = (HERE / (item['label'] + '.log')).read_bytes()
            assert sha256(data).hexdigest() == item['log_sha256']
            matches = re.findall(r'^\s*(\d+) (?:pass(?:ed)?|fail(?:ed)?|skip(?:ped)?)\b', data.decode(), re.M)
            if name == 'browser':
                passed, = map(int, matches)
                remainder = 0
            else:
                passed, *remainder_parts = map(int, matches)
                remainder = sum(remainder_parts)
            assert item['exit_code'] == 0
            add(name, tag, 'tests_passed', 'count', passed, passed+remainder)
            add(name, tag, 'suite_elapsed', 's', item['seconds'], passed+remainder)
    r = load('workbench-restore.json')
    case = 'workbench-evidence-relocation'
    add(case, 'byte-copy', 'projection_opened', 'binary', r['copy_exit_code'] == 0, 1)
    add(case, 'byte-copy', 'persistent_bytes_match', 'binary', r['copy_bytes_match'], 1)
    add(case, 'byte-copy', 'copy_and_verify_elapsed', 'ms', r['copy_and_verify_ms'], 1)
    add(case, 'same-device-rename', 'projection_opened', 'binary', r['move_projection_matches'], 1)
    add(case, 'same-device-rename', 'resume_closure_matches', 'binary', r['resume_matches'], 1)
    add(case, 'wrong-hash-pin', 'mismatched_item_withheld', 'binary', 'digest-mismatch' in json.dumps(r['mismatched_pin']['output']), 1)
    return rows


async def main():
    rows = recover_rows()
    ids = [':'.join([TASK_ID, r['case'], r['method'], r['metric']]) for r in rows]
    table = qualia.table('algory-direction-operations', title='Reviewer and recovery fixture measurements')
    receipt = await table.write(rows, row_ids=ids)
    print(receipt)


if __name__ == '__main__':
    asyncio.run(main())
