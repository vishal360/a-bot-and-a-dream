"""Run the offline Bun test in a fresh process, keeping the unmodified log."""
import argparse
import json
from pathlib import Path
import subprocess
import time


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('stage', choices=['negative', 'patched', 'clean'])
    parser.add_argument('scratch', type=Path)
    parser.add_argument('bun', type=Path)
    args = parser.parse_args()
    out = Path(__file__).resolve().parent
    command = [str(args.bun.resolve()), 'test', './tests/research-holdouts.test.ts']
    if args.stage == 'negative':
        command += ['--test-name-pattern', 'plan-only critic']
    start = time.perf_counter()
    result = subprocess.run(command, cwd=args.scratch, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=90)
    log = result.stdout.decode(errors='replace')
    receipt = {'stage': args.stage, 'args': ['bun', *command[1:]], 'exit_code': result.returncode,
               'wall_seconds': time.perf_counter() - start}
    (out / f'{args.stage}.log').write_text(log)
    (out / f'{args.stage}.json').write_text(json.dumps(receipt, indent=2) + '\n')
    print(log, receipt)
    if args.stage == 'negative':
        assert result.returncode == 1 and 'Received: undefined' in log and 'Expected: 27' in log
    else:
        assert result.returncode == 0


if __name__ == '__main__':
    main()
