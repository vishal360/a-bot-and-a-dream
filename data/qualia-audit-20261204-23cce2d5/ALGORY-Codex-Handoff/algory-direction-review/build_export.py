"""Create and verify a source-only, reproducible review export from observed files."""
import gzip
import hashlib
import io
import json
from pathlib import Path
import platform
import subprocess
import tarfile

HERE = Path(__file__).resolve().parent
SHA = '1429675713a9afb08bd8ed291252715b0875d5ca'
REPORTS = [
    'review.md',
    'roadmap-delta.md',
    'critic.md',
    'architecture.md',
    'operations.md',
    'replay.md',
    'statistics.md',
    'carbon4-master-playbook.md',
    'carbon4-independent-review.md',
]
ALLOWED = {'.md', '.json', '.csv', '.log', '.ts', '.py', '.txt', '.sha256', '.jsonl', '.patch', '.sh'}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def git(*args):
    return subprocess.check_output(['git', '-C', str(HERE / 'upstream'), *args], text=True).strip()


def reproducible_tar(files):
    buffer = io.BytesIO()
    with gzip.GzipFile(filename='', fileobj=buffer, mode='wb', mtime=0) as zipped:
        with tarfile.open(fileobj=zipped, mode='w') as tar:
            for name, data in sorted(files.items()):
                member = tarfile.TarInfo(name)
                member.size = len(data)
                member.mode = 0o644
                tar.addfile(member, io.BytesIO(data))
    return buffer.getvalue()


def main():
    assert git('rev-parse', 'HEAD') == SHA and not git('status', '--porcelain')
    tracked = git('ls-files', '*LICENSE*', '*COPYING*').splitlines()
    names = subprocess.check_output(['find', 'experiments', '-type', 'f', '-print0'], cwd=HERE).decode().split('\0')
    item_names = REPORTS + ['research-brief.md', 'plan-capacity.patch', 'carbon4-critical-fixes.patch', 'build_export.py']
    item_names += [name for name in names if name and Path(name).suffix in ALLOWED and not any(p.startswith('.') or p in {'node_modules', '__pycache__'} for p in Path(name).parts)]
    files = {name: (HERE / name).read_bytes() for name in sorted(item_names)}
    manifest = {
        'schema': 'algory-direction-review-v2-carbon4', 'repo_revision': SHA,
        'repo_url': 'https://github.com/vishal360/a-bot-and-a-dream.git', 'checkout': 'anonymous detached; git status clean',
        'reviewer_models': {'lead': 'Carbon 4 (re-audit) + Qualia Auto (initial pass)',
                           'carbon4_code_and_math_audit': 'Carbon 4',
                           'carbon4_blind_independent_review': 'Carbon 4 (fresh blind context)',
                           'architecture': 'Qualia Auto', 'replay': 'Qualia Auto',
                           'statistics': 'Qualia Auto', 'operations': 'Qualia Auto', 'critic': 'Qualia Auto (fresh blind context)',
                           'requested_model_arms_unrun': ['Fable 5.2'],
                           'reason': 'Carbon 4 re-review executed directly across lead and fresh blind sessions; no external paid API dispatch.'},
        'environment': {'system': platform.system(), 'architecture': platform.machine(), 'python': platform.python_version(),
                        'node': '22.23.5', 'bun_for_plan': '1.4.2', 'accelerator': None, 'metered_compute_and_provider_usd': 0},
        'rights': {'repository_reported_license_files': tracked, 'repository': 'Public review checkout; no broad reuse grant inferred. The repository and its data are not included in the export.',
                   'fixtures': 'Generated inputs; no reserved returns, nonpublic captures, or prospective holdout retrieved/scored. Use no trading or testnet requests.',
                   'third_party': 'See architecture license and artifact columns; no third-party package, model weights or raw venue data included.'},
        'task_linkage': {
            'architecture': {'task_id': 'T-262ce508e7ef', 'report': 'architecture.md', 'artifact_prefix': 'experiments/architecture/',
                             'receipt': 'experiments/architecture/results/benchmark-results.json', 'seed': 20261204,
                             'command': 'python experiments/architecture/benchmark.py', 'table': 'C-b0e7c7a6d20f'},
            'A_B_D': {'task_id': 'T-bc0f084795e5', 'report': 'replay.md', 'artifact_prefix': 'experiments/replay/',
                      'receipt': 'experiments/replay/reproduced/manifest.json', 'seed': None,
                      'command': 'python -B experiments/replay/reproduce.py <new-output-directory>', 'table': 'C-042ef8389b77'},
            'C_F': {'task_id': 'T-387435d4b0af', 'report': 'statistics.md', 'artifact_prefix': 'experiments/statistics/',
                    'receipt': 'experiments/statistics/manifest.json', 'protocol': 'experiments/statistics/protocol.json', 'table': 'C-63c03dc2bbb8'},
            'E_G': {'task_id': 'T-4325904b1c17', 'report': 'operations.md', 'artifact_prefix': 'experiments/operations/',
                    'receipts': ['experiments/operations/reviewer-results.json', 'experiments/operations/clean-recovery.json',
                                 'experiments/operations/workbench-restore.json'],
                    'seed_workbench_restore': 7, 'table': 'C-bff3f54c906f', 'model_arms': 'not executed',
                    'restore_scope': 'new directory and same-device move tested; no independent host'},
            'critic': {'task_id': 'T-8107eb3141ad', 'report': 'critic.md', 'artifact_prefix': 'experiments/critic/'},
            'plan': {'task_id': 'T-ec1e85cba21f', 'report': 'review.md', 'artifact_prefix': 'experiments/plan/', 'seed': None,
                     'run': ['python experiments/plan/verify_sizing.py', 'python experiments/plan/run_plan_test.py clean <patched-clean-copy> <bun>'],
                     'patch_files': ['scripts/critique-btc-plan.ts', 'tests/research-holdouts.test.ts', 'docs/BTC_PREREGISTRATION_DRAFT.md'],
                     'patch_failures': ['Shell wrapper did not support time syntax; /usr/bin/time absent.',
                                        'Expected field-missing regression on original source.',
                                        'First broader patched run omitted two public research fixtures from the isolated source archive. Clean copy included them.']},
            'carbon4_audit_and_playbook': {
                'task_id': 'T-26e4359e1f8c',
                'playbook_task_id': 'T-724dbd921ce7',
                'blind_review_task_id': 'T-221da4edf943',
                'report': 'carbon4-master-playbook.md',
                'receipts': [
                    'experiments/carbon4/run-1.json',
                    'experiments/carbon4/run-2.json',
                    'experiments/carbon4/blind-preread.md',
                    'experiments/carbon4/blind-math-verification.json',
                    'experiments/carbon4/patch-verification.log',
                    'carbon4-independent-review.md',
                    'carbon4-critical-fixes.patch',
                ],
                'artifact_prefix': 'experiments/carbon4/',
                'seed': 20261204,
                'tables': ['C-fb3bb0359550', 'C-857cf0523871'],
                'command': 'python -B experiments/carbon4/run_discriminators.py --out /tmp/c4-check.json',
            },
        },
        'unavailable': ['final Azure exact 25-hour capture verdict/raw archives', 'account-level venue settlement, effective routing and end-to-end order latency',
                        'one- and two-provider blind review performance', 'scored real trades, qualified forward paper, authorized testnet and funded evidence'],
    }
    index = {name: {'sha256': digest(data), 'bytes': len(data)} for name, data in files.items()}
    for task in manifest['task_linkage'].values():
        if 'artifact_prefix' in task:
            task['artifacts'] = [name for name in index if name.startswith(task['artifact_prefix'])]
            assert task['artifacts'], task
        references = list(task.get('receipts', [])) + [task[key] for key in ('receipt', 'protocol', 'report') if key in task]
        assert all(ref in index for ref in references), references
    manifest['files'] = index
    manifest_bytes = (json.dumps(manifest, indent=2, sort_keys=True) + '\n').encode()
    (HERE / 'experiment-manifest.json').write_bytes(manifest_bytes)
    files['experiment-manifest.json'] = manifest_bytes
    archive = reproducible_tar(files)
    (HERE / 'algory-review-export.tar.gz').write_bytes(archive)
    with tarfile.open(HERE / 'algory-review-export.tar.gz', mode='r:gz') as tar:
        assert set(tar.getnames()) == set(files)
        for name, data in files.items():
            assert digest(tar.extractfile(name).read()) == digest(data), name
    print(f'{len(files)} export files; sha256 {digest(archive)}')


if __name__ == '__main__':
    main()
