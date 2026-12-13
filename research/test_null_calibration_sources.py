"""Check the Stage A source inventory and both null calibration workflow triggers."""
import json
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
import unittest

from test_protocol_pins import ROOT, audit, digest, load_ledger

PLAN = 'research/stage_a_null_calibration_plan.json'
PINS = 'research/stage_a_null_calibration_source_pins.json'
WORKFLOW = '.github/workflows/null-calibration.yml'
GATE = 'src/btc-stage-a.ts'
HARNESS = 'scripts/stage-a-null-calibration.ts'
GENERATOR = 'scripts/stage-a-null-dgp.ts'
# Use the project compiler to distinguish literal imports from comments and strings.
# Read sources as text without executing any imported module.
IMPORT_GRAPH = r"""
const ts = require('typescript'), fs = require('node:fs'), path = require('node:path');
const [root, ...pending] = process.argv.slice(1);
const seen = new Set();
while (pending.length) {
  const name = pending.pop();
  if (seen.has(name)) continue;
  seen.add(name);
  const file = path.join(root, name);
  for (const { fileName: spec } of ts.preProcessFile(fs.readFileSync(file, 'utf8'), true, true).importedFiles) {
    if (!spec.startsWith('./') && !spec.startsWith('../')) continue;
    const base = path.resolve(path.dirname(file), spec);
    const options = [base, base + '.ts', path.join(base, 'index.ts')];
    if (base.endsWith('.js')) options.unshift(base.slice(0, -3) + '.ts');
    const target = options.find(p => fs.statSync(p, { throwIfNoEntry: false })?.isFile());
    if (!target) throw new Error(`Unresolved import ${spec} in ${name}`);
    const rel = path.relative(root, fs.realpathSync(target)).split(path.sep).join('/');
    if (rel.startsWith('../') || path.isAbsolute(rel)) throw new Error('Import outside source root');
    pending.push(rel);
  }
}
process.stdout.write(JSON.stringify([...seen]));
"""


def closure(*entries, root=ROOT):
    command = ['node', '-e', IMPORT_GRAPH, str(root.resolve()), *entries]
    return set(json.loads(subprocess.check_output(command, cwd=ROOT, timeout=30)))


def sources():
    return closure(GATE, HARNESS, GENERATOR)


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
            (root / 'root.ts').write_text("import type { T } from /* note */ './lib'; export { x } from './x'; import('./y'); // import './missing';")
            (root / 'lib/index.ts').write_text("import '../root';")
            (root / 'x.ts').touch()
            (root / 'y.ts').touch()
            self.assertEqual(closure('root.ts', root=root), {'root.ts', 'lib/index.ts', 'x.ts', 'y.ts'})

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
        required = sources() | {PLAN, PINS, WORKFLOW, 'research/stage_a_null_calibration_decision.json',
                                'research/pyproject.toml', 'research/uv.lock'}
        for name in (PLAN, PINS):
            required.update(json.loads((ROOT / name).read_bytes())['sourceLfPins'])
        self.assertEqual(paths('push'), paths('pull_request'))
        for event in ('push', 'pull_request'):
            patterns = paths(event)
            missing = sorted(name for name in required if not any(matches(p, name) for p in patterns))
            self.assertEqual(missing, [], event)


if __name__ == '__main__':
    unittest.main()
