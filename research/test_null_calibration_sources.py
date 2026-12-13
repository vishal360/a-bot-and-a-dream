"""Check the Stage A source inventory and both null calibration workflow triggers."""
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import unittest

from test_protocol_pins import ROOT, audit, digest, load_ledger

PLAN = 'research/stage_a_null_calibration_plan.json'
PINS = 'research/stage_a_null_calibration_source_pins.json'
WORKFLOW = '.github/workflows/null-calibration.yml'
GATE = 'src/btc-stage-a.ts'
HARNESS = 'scripts/stage-a-null-calibration.ts'
GENERATOR = 'scripts/stage-a-null-dgp.ts'
IMPORT = re.compile(r'''\b(?:from\s*|import\s*(?:\(\s*)?)['"`](\.{1,2}/[^'"`]+)['"`]''')


def closure(entry, root=ROOT):
    """Follow literal relative imports, including type imports and re-exports. Fail on unresolved paths."""
    pending, seen = [entry], set()
    while pending:
        name = pending.pop()
        if name in seen:
            continue
        seen.add(name)
        path = root / name
        for specifier in IMPORT.findall(path.read_text(encoding='utf-8')):
            base = (path.parent / specifier).resolve()
            candidates = [base, Path(str(base) + '.ts'), base / 'index.ts']
            if base.suffix == '.js':
                candidates.insert(0, base.with_suffix('.ts'))
            target = next((item for item in candidates if item.is_file()), None)
            if target is None:
                raise ValueError(f'Unresolved import {specifier} in {name}')
            pending.append(target.relative_to(root).as_posix())
    return seen


def sources():
    return closure(GATE) | closure(HARNESS) | closure(GENERATOR)


def paths(event):
    lines = (ROOT / WORKFLOW).read_text(encoding='utf-8').splitlines()
    block = lines[lines.index(f'  {event}:') + 1:]
    result = []
    in_paths = False
    for line in block:
        if line.strip() and not line.startswith('    '):
            break
        if line.strip() and not line.startswith('      '):
            in_paths = line == '    paths:'
        if in_paths and line.startswith('      - '):
            result.append(line[8:].strip())
    return result


def matches(pattern, name):
    # The workflow uses literal paths and single-star globs within a path component.
    return re.fullmatch(re.escape(pattern).replace(r'\*', '[^/]*'), name) is not None


class NullCalibrationSourceTests(unittest.TestCase):
    def test_import_forms(self):
        with TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            (root / 'lib').mkdir()
            (root / 'root.ts').write_text("import type { T } from './lib'; export { x } from './x'; import('./y');")
            (root / 'lib/index.ts').write_text("import '../root';")
            (root / 'x.ts').touch()
            (root / 'y.ts').touch()
            self.assertEqual(closure('root.ts', root), {'root.ts', 'lib/index.ts', 'x.ts', 'y.ts'})

    def test_supplement_covers_exactly_unregistered_sources(self):
        pins = json.loads((ROOT / PINS).read_bytes())
        self.assertEqual(pins['schema'], 'algory-stage-a-null-calibration-source-pins-v1')
        self.assertEqual(pins['recordedAt'], '2026-12-13')
        registered = json.loads((ROOT / PLAN).read_bytes())['sourceLfPins']
        self.assertEqual(set(pins['sourceLfPins']), sources() - registered.keys())
        self.assertEqual(pins['planLfSha256'], digest(ROOT / PLAN, 'lf'))
        constant = re.search(r"export const PLAN_LF_SHA256 = '([0-9a-f]{64})'", (ROOT / HARNESS).read_text(encoding='utf-8'))
        self.assertEqual(pins['planLfSha256'], constant.group(1))
        self.assertEqual(audit([ROOT / PLAN, ROOT / PINS], load_ledger(), ROOT), [])

    def test_both_path_filters_cover_all_inputs(self):
        self.assertFalse(matches('src/*.ts', 'src/strategies/types.ts'))
        required = sources() | {PLAN, PINS, WORKFLOW}
        for name in (PLAN, PINS):
            required.update(json.loads((ROOT / name).read_bytes())['sourceLfPins'])
        self.assertEqual(paths('push'), paths('pull_request'))
        for event in ('push', 'pull_request'):
            patterns = paths(event)
            missing = sorted(name for name in required if not any(matches(p, name) for p in patterns))
            self.assertEqual(missing, [], event)


if __name__ == '__main__':
    unittest.main()
