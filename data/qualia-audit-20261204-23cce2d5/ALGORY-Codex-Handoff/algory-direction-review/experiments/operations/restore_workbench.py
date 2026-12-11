"""Copy a closed seeded synthetic workbench and reproduce its dated evidence projection."""
import argparse
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import os
import shutil
import subprocess
from tempfile import TemporaryDirectory
from time import perf_counter

HERE = Path(__file__).resolve().parent


def digest(data):
    return sha256(data).hexdigest()


def manifest(root):
    return {str(Path(d, f).relative_to(root)): digest(Path(d, f).read_bytes())
            for d, _, files in os.walk(root) for f in sorted(files) if not f.endswith(('-wal', '-shm'))}


def main():
    p = argparse.ArgumentParser()
    p.add_argument('workbench', type=Path)
    p.add_argument('bun', type=Path)
    a = p.parse_args()
    with TemporaryDirectory(prefix='algory-ops-export-') as temp:
        root = Path(temp)
        env = dict(PATH=os.defpath, HOME=temp, TMPDIR=temp, TZ='UTC')
        source, restored = root/'source', root/'new'/'restored'
        restored.parent.mkdir()

        def cli(cmd, path, *args, check=True):
            argv = [str(a.bun), 'src/cli.ts', cmd, '--lab-dir', str(path), *args]
            result = subprocess.run(argv, cwd=a.workbench, env=env, capture_output=True, timeout=25, check=check)
            return result.returncode, json.loads(result.stdout)

        cli('init', source)
        _, before = cli('run', source, '--run', 'sealed-demo', '--hypothesis', 'synthetic-drift-demo', '--seed', '7')
        assert before['synthetic'] and not before['approval'] and before['registry']['status'] == 'completed'
        args = ['--run', 'sealed-demo', '--as-of', datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')]
        for item in before['artifacts']:
            args += ['--expect', f"{item['kind']}={item['sha256']}"]
        _, evidence = cli('evidence', source, *args)
        assert evidence['synthetic'] and not evidence['approval']
        source_digests = manifest(source)
        # Copy a closed lab as a whole; fail if any uncheckpointed WAL exists.
        for d, _, files in os.walk(source):
            assert not any(f.endswith('-wal') and Path(d, f).stat().st_size > 0 for f in files)
        start = perf_counter()
        shutil.copytree(source, restored, ignore=shutil.ignore_patterns('*-wal', '*-shm'))
        clone_digests = manifest(restored)
        copy_rc, copy_projection = cli('evidence', restored, *args, check=False)
        duration_ms = (perf_counter() - start) * 1000
        assert source_digests == clone_digests
        source_inode = (source/'trials.sqlite').stat().st_ino
        copy_inode = (restored/'trials.sqlite').stat().st_ino
        assert source_inode != copy_inode
        # Same filesystem rename is an identity-preserving diagnostic, not a backup.
        moved = root/'new'/'moved'
        source.rename(moved)
        assert (moved/'trials.sqlite').stat().st_ino == source_inode
        _, moved_projection = cli('evidence', moved, *args)
        assert evidence == moved_projection
        _, rerun = cli('resume', moved, '--run', 'sealed-demo')
        assert before['artifacts'] == rerun['artifacts'] and before['registry'] == rerun['registry']
        bad = args.copy()
        bad[-1] = bad[-1].split('=')[0] + '=' + '0' * 64
        rc, negative = cli('evidence', moved, *bad, check=False)
        output = dict(seal=before['registry'], source_files=source_digests, clone_files=clone_digests,
                      artifacts=rerun['artifacts'], projection=evidence,
                      projection_sha256=digest(json.dumps(evidence, sort_keys=True).encode()),
                      copy_and_verify_ms=duration_ms, copy_exit_code=copy_rc, copy_output=copy_projection,
                      copy_metadata_differs=source_inode != copy_inode,
                      mismatched_pin=dict(exit_code=rc, output=negative), move_projection_matches=True,
                      resume_matches=True, copy_bytes_match=True)
        (HERE/'workbench-restore.json').write_text(json.dumps(output, indent=2)+'\n')
        print(json.dumps({k:v for k,v in output.items() if k not in {'projection','source_files','clone_files','mismatched_pin'}}, indent=2))
        assert copy_rc != 0 and 'trials.sqlite' in copy_projection.get('error', '')
        assert rc != 0 or negative != moved_projection


if __name__ == '__main__':
    main()
