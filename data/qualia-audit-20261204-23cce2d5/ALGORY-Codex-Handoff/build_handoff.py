"""Assemble the shareable ALGORY handoff and verify the extracted RAR."""
import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile

from tqdm import tqdm

ROOT = Path(__file__).resolve().parents[1]
OUT = Path(__file__).resolve().parent
SHA = '1429675713a9afb08bd8ed291252715b0875d5ca'
PROJECT = 'ALGORY-Codex-Handoff'
REVIEW = ROOT / 'algory-direction-review'
EARLIER = ROOT / 'algory-qualia-results'
CHAT = ROOT / 'sources/codex-check/Trading Research (1).md'


def sha256(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def file_index(directory):
    names = subprocess.check_output(['find', str(directory), '-type', 'f', '-print0']).decode().split('\0')
    files = sorted(Path(name) for name in names if name)
    return {str(path.relative_to(directory)): sha256(path) for path in tqdm(files, desc='Hash files')}


def copy(source, destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, destination)


def include_earlier(relative):
    if any(part in {'raw', 'data', '__pycache__'} or part.startswith('.') for part in relative.parts):
        return False
    if relative.parts[:2] == ('03-checks', 'reviewer'):
        return False  # Preserve blind reviewer custody rather than transferring labels or case payloads.
    if relative.name in {'candidate-raw-history.csv', 'signal-positions.csv'}:
        return False
    return relative.suffix in {'.md', '.py', '.ipynb', '.json', '.csv', '.txt'}


def copy_earlier(stage):
    omitted = []
    names = subprocess.check_output(['find', 'algory-qualia-results', '-type', 'f', '-print0'], cwd=ROOT).decode().split('\0')
    for name in tqdm(sorted(filter(None, names)), desc='Earlier research'):
        source = ROOT / name
        rel = source.relative_to(EARLIER)
        if not include_earlier(rel):
            omitted.append(str(rel))
            continue
        destination = stage / name
        if source.suffix == '.ipynb':
            notebook = json.loads(source.read_text())
            for cell in notebook['cells']:
                cell.get('metadata', {}).pop('execution', None)
                if cell['cell_type'] == 'code':
                    cell['outputs'] = []
                    cell['execution_count'] = None
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_text(json.dumps(notebook, indent=1, ensure_ascii=False) + '\n')
        else:
            copy(source, destination)
    return omitted


def copy_review(stage):
    manifest = json.loads((REVIEW / 'experiment-manifest.json').read_text())
    assert manifest['repo_revision'] == SHA
    dest = stage / 'algory-direction-review'
    for name, metadata in tqdm(manifest['files'].items(), desc='Verified review'):
        source = REVIEW / name
        assert sha256(source) == metadata['sha256'], name
        copy(source, dest / name)
    for name in ('experiment-manifest.json', 'algory-review-export.tar.gz'):
        copy(REVIEW / name, dest / name)


def copy_source(stage):
    repo = REVIEW / 'upstream'
    git = ['git', '-C', str(repo)]
    assert subprocess.check_output(git + ['rev-parse', 'HEAD'], text=True).strip() == SHA
    assert not subprocess.check_output(git + ['status', '--porcelain'])
    pinned_tree = subprocess.check_output(git + ['archive', '--format=tar', SHA])
    omitted = []
    destination = stage / 'algory-direction-review/upstream'
    with tarfile.open(fileobj=io.BytesIO(pinned_tree), mode='r:') as archive:
        for member in tqdm(archive.getmembers(), desc='Pinned public source'):
            if member.isdir():
                continue
            rel = Path(member.name)
            assert not rel.is_absolute() and '..' not in rel.parts
            if (not member.isfile() or rel.name.startswith('.env') or
                rel.suffix.lower() in {'.sqlite', '.db', '.pem', '.key', '.p12', '.pfx', '.zip', '.tgz', '.gz', '.csv', '.parquet', '.jsonl'} or
                rel.parts[:2] == ('data', 'verified-evidence')):
                omitted.append(member.name)
                continue
            output = destination / rel
            output.parent.mkdir(parents=True, exist_ok=True)
            with archive.extractfile(member) as source, output.open('wb') as target:
                shutil.copyfileobj(source, target)
            output.chmod(member.mode & 0o777)
    return omitted


def main():
    rar = Path(sys.argv[1]).resolve(strict=True)
    final = OUT / f'{PROJECT}.rar'
    assert not final.exists(), final
    with tempfile.TemporaryDirectory(prefix='algory-handoff-') as work:
        workdir = Path(work)
        stage = workdir / PROJECT
        stage.mkdir()
        copy(CHAT, stage / 'Trading Research.md')
        for name in ('QUALIA_STRATEGY_RESEARCH.md', 'qualia_lighter_starter.ipynb'):
            copy(ROOT / name, stage / name)
        for name in ('README.md', 'build_handoff.py'):
            copy(OUT / name, stage / name)
        copy_review(stage)
        omitted_earlier = copy_earlier(stage)
        omitted_upstream = copy_source(stage)
        for patch in ('plan-capacity.patch', 'carbon4-critical-fixes.patch'):
            subprocess.run(['git', 'apply', '--check', str(stage / 'algory-direction-review' / patch)],
                           cwd=stage / 'algory-direction-review/upstream', check=True)
        index = file_index(stage)
        manifest = stage / 'handoff-manifest.json'
        manifest.write_text(json.dumps({'upstream_revision': SHA, 'sha256_by_path': index,
                                        'excluded_earlier_paths': omitted_earlier,
                                        'excluded_upstream_paths': omitted_upstream}, indent=2) + '\n')
        index[manifest.name] = sha256(manifest)
        temporary = workdir / final.name
        subprocess.run([str(rar), 'a', '-idq', '-m5', str(temporary), PROJECT], cwd=workdir, check=True)
        with temporary.open('rb') as stream:
            assert stream.read(8) == b'Rar!\x1a\x07\x01\x00'
        subprocess.run([str(rar), 't', '-idq', str(temporary)], check=True)
        restored = workdir / 'restored'
        restored.mkdir()
        subprocess.run([str(rar), 'x', '-idq', str(temporary)], cwd=restored, check=True)
        assert file_index(restored / PROJECT) == index
        print(f'Archive verified by fresh extraction: {len(index)} files; SHA-256 {sha256(temporary)}')
        copy(temporary, final)


if __name__ == '__main__':
    main()
