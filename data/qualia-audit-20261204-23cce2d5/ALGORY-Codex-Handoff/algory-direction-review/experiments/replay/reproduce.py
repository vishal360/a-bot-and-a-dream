"""Run each fixture twice in fresh processes and hash all result files."""
import hashlib
import json
import platform
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
BUN = ROOT / '.tools/node_modules/@oven/bun-linux-x64/bin/bun'
FILES = ('inputs.json', 'algory.json', 'comparison.json', 'continuity.json', 'funding.json')


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def command(args):
    start = time.perf_counter()
    subprocess.run(args, check=True, timeout=20)
    return round(1000 * (time.perf_counter() - start), 3)


def main(output):
    out = Path(output).resolve()
    out.mkdir(parents=True, exist_ok=False)
    runtimes, hashes = {}, {}
    for run in ('original', 'rerun'):
        work = out / run
        fixture = [out / 'original' / 'inputs.json'] if run == 'rerun' else []
        runtimes[run] = {
            'golden_ms': command([BUN, HERE / 'golden.ts', work, *fixture]),
            'oracle_ms': command([sys.executable, '-B', HERE / 'oracle.py', work]),
            'continuity_ms': command([BUN, HERE / 'continuity.ts', work / 'continuity.json']),
            'funding_ms': command([BUN, HERE / 'funding.ts', work / 'funding.json']),
        }
        hashes[run] = {name: digest(work / name) for name in FILES}
    assert hashes['original'] == hashes['rerun'], 'non-reproducible bytes'
    metadata = {
        'bun': subprocess.check_output([BUN, '--version'], text=True, timeout=10).strip(),
        'python': platform.python_version(),
        'git': subprocess.check_output(['git', '-C', ROOT / 'upstream', 'rev-parse', 'HEAD'], text=True, timeout=10).strip(),
        'inputs_and_results': hashes['original'], 'runtimes_ms': runtimes,
        'harness': {name: digest(HERE / name) for name in ('golden.ts', 'oracle.py', 'continuity.ts', 'funding.ts', 'protocol.md', 'reproduce.py')},
    }
    (out / 'manifest.json').write_text(json.dumps(metadata, indent=2) + '\n')
    print(json.dumps(metadata, indent=2))


if __name__ == '__main__':
    main(sys.argv[1])
