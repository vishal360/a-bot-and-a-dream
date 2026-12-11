"""Execute scoped fixture tests in a disposable dependency-installed source copy."""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
from time import perf_counter

HERE = Path(__file__).resolve().parent


def run(label, cmd, cwd, environment):
    print(f'[{label}] {cmd}', flush=True)
    start = perf_counter()
    log = HERE / f'{label}.log'
    result = subprocess.run(cmd, cwd=cwd, env=environment, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True, timeout=180)
    with log.open('x') as out:
        out.write(result.stdout)
    print(result.stdout, end='', flush=True)
    status = result.returncode
    return dict(label=label, command=cmd, exit_code=status,
                seconds=perf_counter()-start, log_sha256=sha256(log.read_bytes()).hexdigest())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('build', type=Path)
    parser.add_argument('bun_bin', type=Path)
    parser.add_argument('browsers', type=Path)
    parser.add_argument('tag')
    a = parser.parse_args()
    if (a.build / 'data').exists() or (a.build / '.git').exists():
        raise ValueError('Expected source-only disposable build')
    shutil.copyfile(HERE / 'playwright.chromium.ts', a.build / 'playwright.chromium.ts')
    with TemporaryDirectory(prefix='algory-ops-fixtures-') as temp:
        env = dict(PATH=f"{a.bun_bin}:{os.environ['PATH']}", HOME=temp, TMPDIR=temp,
                   PLAYWRIGHT_BROWSERS_PATH=str(a.browsers), CI='1', TZ='UTC')
        tests = [('bench', ['bun', 'test', 'test/jobs.test.ts', 'test/jobs-cancellation.test.ts', 'test/sqlite-saver.test.ts', '--timeout', '30000'], a.build / 'research/workbench'),
                 ('restore', ['bun', 'test', 'tests/verify-terminal-restore.test.ts', 'tests/backup-verification.test.ts'], a.build),
                 ('browser', ['bun', 'node_modules/@playwright/test/cli.js', 'test', '-c', 'playwright.chromium.ts', '--output', str(a.build / 'test-results')], a.build)]
        results = [run(f'{a.tag}-{name}', cmd, cwd, env) for name, cmd, cwd in tests]
    with (HERE / f'{a.tag}-recovery.json').open('x') as out:
        json.dump(results, out, indent=2)


if __name__ == '__main__':
    main()
