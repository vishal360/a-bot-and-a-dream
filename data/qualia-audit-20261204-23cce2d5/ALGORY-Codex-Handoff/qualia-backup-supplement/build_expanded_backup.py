"""Extend the existing verified handoff with an offline research evidence supplement."""
import asyncio
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

import qualia
from tqdm import tqdm

from build_handoff import OUT, PROJECT, ROOT, file_index, sha256

TABLES = [
    ('C-29e26aeb9f2c', 3, 'Depth replay coverage by minute'),
    ('C-b1116020012a', 1, 'IOC cost grid by side, size and delay'),
    ('C-ffa707c39033', 1, 'Binance hourly archive checks by month'),
    ('C-6cfce2ac63c5', 1, 'Historical descriptive signal inventory by year'),
    ('C-cf845775493d', 1, 'Development placebo matching'),
    ('C-f3e7c3f25004', 2, 'Funding settlement coverage'),
    ('C-5b5bdf8a2353', 1, 'Synthetic paired cost stresses'),
    ('C-54a3bf48b884', 1, 'Funding timestamp offsets from eight-hour grid'),
    ('C-63c03dc2bbb8', 1, 'Synthetic trade floor and volatility forecast checks'),
    ('C-bff3f54c906f', 1, 'Reviewer and recovery fixture measurements'),
    ('C-042ef8389b77', 1, 'Synthetic replay and funding comparisons'),
    ('C-203f0900fa4e', 1, 'Archive storage at the observed single-hour byte rate'),
    ('C-b0e7c7a6d20f', 1, 'Offline batch preparation parity and CPU timings'),
    ('C-857cf0523871', 1, 'Carbon 4 horizon trade expectations and power'),
    ('C-58d4ae93137d', 1, 'Carbon 4 initial discriminator checks (superseded)'),
    ('C-fb3bb0359550', 1, 'Carbon 4 calibrated discriminator checks'),
]


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False, allow_nan=False) + '\n')


async def export_tables(folder):
    folder.mkdir()
    index = []
    for claim, revision, label in tqdm(TABLES, desc='Evidence snapshots'):
        entry = {'claim_id': claim, 'title': label, 'revision': revision}
        try:
            table = await qualia.table(table_id=claim).read(revision=revision)
            assert table['claim_id'] == claim and table['revision'] == revision
            assert len(table['rows']) == table['row_count']
            columns = [column['name'] for column in table['columns']]
            rows = [{column: row[column] for column in columns if column in row} for row in table['rows']]
            entry.update(file=f'{claim}.json', row_count=len(rows), columns=columns)
            write_json(folder / entry['file'], {**entry, 'rows': rows})
        except Exception as error:
            entry = {'claim_id': claim, 'title': label, 'revision': revision,
                     'status': 'snapshot unavailable', 'error_type': type(error).__name__}
        index.append(entry)
    index.append({'claim_id': 'C-e50b2f203925', 'status': 'omitted',
                  'reason': 'Earlier reviewer case table stays out to preserve blind benchmark custody.'})
    write_json(folder / 'index.json', index)
    return sum('file' in entry for entry in index)


def claim_locations(stage, supplement):
    names = ['Trading Research.md', 'QUALIA_STRATEGY_RESEARCH.md']
    names += subprocess.check_output(['find', 'algory-direction-review', 'algory-qualia-results', '-type', 'f', '-name', '*.md'],
                                     cwd=stage, text=True).splitlines()
    locations = {}
    for name in sorted(names):
        if name.startswith('algory-direction-review/upstream/'):
            continue
        for match in set(re.findall(r'\[\[claim:(C-[0-9a-f]+)(?=[:\]])', (stage / name).read_text())):
            locations.setdefault(match, []).append(name)
    write_json(supplement / 'claim-locations.json', dict(sorted(locations.items())))


def verification_events(supplement):
    events = [
        ('Review export reproducibility', 'bg-1bedb2af-b63d-54db-ac70-bc7587ec0374.log',
         r'93 export files; sha256 [0-9a-f]{64}|V2_BYTE_IDENTICAL_OK'),
        ('Uploaded review archive comparison', 'bg-53e950f8-8165-5ed0-80b6-72d36741cdc4.log',
         r'[0-9a-f]{64}  sources/codex-check/algory-review-export\.tar\.gz'),
        ('Initial handoff archive extraction', 'bg-340f974b-4deb-524c-bd5b-e84300051868.log',
         r'Archive verified by fresh extraction: 602 files; SHA-256 [0-9a-f]{64}'),
    ]
    output = {}
    for label, filename, pattern in events:
        path = ROOT / '.bg-logs' / filename
        matching = [line for line in path.read_text().splitlines() if re.fullmatch(pattern, line)] if path.is_file() else []
        output[label] = matching or ['No matching user-facing event excerpt available.']
    write_json(supplement / 'verification-event-excerpts.json', output)


def reconcile_claims(supplement):
    references = json.loads((supplement / 'claim-locations.json').read_text())
    tables = {row['claim_id']: row for row in json.loads((supplement / 'tables/index.json').read_text())}
    assert len(tables) == 17 and tables['C-e50b2f203925']['status'] == 'omitted'
    notes = {}
    for filename in ('FINDINGS.md', 'RESOLVED-EVIDENCE.md'):
        for claim in re.findall(r'^\| (C-[0-9a-f]+) \|', (supplement / filename).read_text(), re.M):
            notes[claim] = filename
    records = {}
    for claim, paths in references.items():
        item = {'mentioned_in': paths}
        if claim in tables:
            row = tables[claim]
            item['status'] = 'static table snapshot' if 'file' in row else row['status']
            item['record'] = 'tables/index.json'
        elif claim in notes:
            item.update(status='offline claim summary with provenance', record=notes[claim])
        else:
            item.update(status='reference only, no separate verified snapshot added')
        records[claim] = item
    write_json(supplement / 'claim-coverage.json', records)
    print(f'Claim coverage: {len(records)} referenced IDs, {sum(item["status"].startswith("reference only") for item in records.values())} reference-only')


def main(rar):
    base = OUT / f'{PROJECT}.rar'
    destination = OUT / 'Trading-Research-Offline-Backup.rar'
    assert not destination.exists()
    assert sha256(base) == '5070b953468e8caef6005323cf658bd7ce9e85e44342f33fcf80e9966e85a6e1'
    with tempfile.TemporaryDirectory(prefix='algory-expanded-') as temporary:
        work = Path(temporary)
        subprocess.run([rar, 'x', '-idq', str(base)], cwd=work, check=True)
        stage = work / PROJECT
        original = file_index(stage)
        baseline = json.loads((stage / 'handoff-manifest.json').read_text())['sha256_by_path']
        assert {k: v for k, v in original.items() if k != 'handoff-manifest.json'} == baseline
        supplement = stage / 'qualia-backup-supplement'
        shutil.copytree(OUT / 'backup-supplement', supplement)
        shutil.copy2(__file__, supplement / 'build_expanded_backup.py')
        snapshots = asyncio.run(export_tables(supplement / 'tables'))
        if not snapshots:
            raise RuntimeError('No evidence tables could be exported')
        claim_locations(stage, supplement)
        verification_events(supplement)
        reconcile_claims(supplement)
        index = file_index(stage)
        assert all(index[path] == digest for path, digest in original.items())
        manifest = stage / 'expanded-backup-manifest.json'
        write_json(manifest, {'sha256_by_path': index, 'table_snapshots': snapshots,
                              'note': 'This manifest covers every other regular file in this edition.'})
        index[manifest.name] = sha256(manifest)
        archive = work / destination.name
        subprocess.run([rar, 'a', '-idq', '-m5', str(archive), PROJECT], cwd=work, check=True)
        subprocess.run([rar, 't', '-idq', str(archive)], check=True)
        restored = work / 'extracted'
        restored.mkdir()
        subprocess.run([rar, 'x', '-idq', str(archive)], cwd=restored, check=True)
        assert file_index(restored / PROJECT) == index
        shutil.copy2(archive, destination)
        assert sha256(destination) == sha256(archive)
        print(f'Expanded RAR verified by fresh extraction: {len(index)} files, {snapshots} evidence table snapshots; SHA-256 {sha256(destination)}')


if __name__ == '__main__':
    main(str(Path(sys.argv[1]).resolve(strict=True)))
