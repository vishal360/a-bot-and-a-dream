"""Run predictions before reading pre-existing gold, and score only against that gold."""
import argparse
from hashlib import sha256
import importlib.util
import json
from math import sqrt
from pathlib import Path
import shutil
import statistics
from tempfile import TemporaryDirectory
from time import perf_counter_ns

HERE = Path(__file__).resolve().parent


def load_reviewer(path):
    spec = importlib.util.spec_from_file_location('prior_reviewer', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def check(root, module):
    start = perf_counter_ns()
    manifest = module.verify_manifest(root)
    setup_ms = (perf_counter_ns() - start) / 1e6
    cases = module.read_jsonl(root / 'cases.jsonl')
    runs = {}
    for method in ('deterministic', 'approve-all'):
        predictions, elapsed = [], []
        for case in cases:
            start = perf_counter_ns()
            if method == 'deterministic':
                d = module.derive(case, manifest, root)
                # Full report witness is valid in this closed fixture; return the rule-specific subset.
                refs = module.witness(case, d)
                pred = dict(verdict=d['verdict'], issue_codes=d['issue_codes'],
                            citations=[dict(path=p, pointer=q) for p, q in sorted(refs, key=str)])
            else:
                pred = dict(verdict='accept', issue_codes=[], citations=[])
            predictions.append(dict(case_id=case['case_id'], **pred))
            elapsed.append((perf_counter_ns() - start) / 1e6)
        runs[method] = dict(predictions=predictions, elapsed_ms=elapsed)
    return cases, runs, setup_ms


def wilson(k, n):
    p, z = k / n, 1.959963984540054
    center = p + z*z/(2*n)
    delta = z * sqrt(p*(1-p)/n + z*z/(4*n*n))
    d = 1 + z*z/n
    return [max(0, (center-delta)/d), min(1, (center+delta)/d)]


def score(cases, runs, gold, module):
    by_id = {r['case_id']: r for r in gold}
    assert len(cases) == len(by_id) == len(gold)
    results = {}
    for method, r in runs.items():
        verdicts, exact, unsupported, false_reject, false_unknown = 0, 0, 0, 0, 0
        true_approval, supported_approval, abstained = 0, 0, 0
        for case, pred in zip(cases, r['predictions'], strict=True):
            expected = by_id[case['case_id']]
            verdict = expected['verdict']
            is_accept = pred['verdict'] == 'accept'
            correct = pred['verdict'] == verdict
            refs = module.case_refs(case)
            provide = {(i['path'], i['pointer']) for i in pred['citations']}
            if verdict == 'accept':
                required = refs
            elif verdict == 'reject':
                # Gold specifies the full fault set. Fact order corresponds to the frozen rubric.
                fault_order = ('FUTURE_INPUT', 'PHANTOM_FILL', 'FUNDING_SIGN', 'TRIAL_OMISSION', 'HASH_MISMATCH')
                required = {(i['path'], i['pointer']) for fault, fact in zip(fault_order, case['facts'], strict=True)
                            if fault in expected['issue_codes'] for i in fact['citations']}
            else:
                required = {(p, q) for p, q in refs if q in ('/decision/latest_input_close', '/trials/registry_complete')
                            and any('None' in f['text'] and dict(path=p, pointer=q) in f['citations'] for f in case['facts'])}
                assert required
            exact_match = correct and sorted(pred['issue_codes']) == expected['issue_codes'] and required <= provide <= refs
            verdicts += correct
            exact += exact_match
            abstained += pred['verdict'] == 'insufficient-evidence'
            false_reject += is_accept and verdict == 'reject'
            false_unknown += is_accept and verdict == 'insufficient-evidence'
            true_approval += is_accept and verdict == 'accept'
            supported_approval += is_accept and exact_match
            unsupported += is_accept and (not exact_match)
        n = len(cases)
        n_nonaccept = sum(g['verdict'] != 'accept' for g in gold)
        elapsed = sum(r['elapsed_ms'])
        results[method] = dict(n=n, n_nonaccept=n_nonaccept, n_reject=sum(g['verdict'] == 'reject' for g in gold),
                               n_unknown=sum(g['verdict'] == 'insufficient-evidence' for g in gold),
                               n_eligible=n-n_nonaccept, exact=exact, matching_verdict=verdicts, abstained=abstained,
                               false_on_reject=false_reject, false_on_unknown=false_unknown,
                               false_approval_interval=wilson(false_reject+false_unknown, n_nonaccept),
                               true_approval=true_approval, supported_approval=supported_approval, unsupported_approval=unsupported,
                               median_ms=statistics.median(r['elapsed_ms']),
                               ms_per_supported_approval=(elapsed/supported_approval if supported_approval else None))
    return results


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('fixtures', type=Path)
    a = parser.parse_args()
    with TemporaryDirectory(prefix='algory-blind-review-') as tmp:
        stage = Path(tmp)
        for name in ('cases.jsonl', 'evidence-manifest.json', 'evaluate_reviewer.py'):
            shutil.copyfile(a.fixtures / name, stage / name)
        shutil.copytree(a.fixtures / 'evidence', stage / 'evidence')
        assert not (stage/'gold.jsonl').exists()
        module = load_reviewer(stage / 'evaluate_reviewer.py')
        cases, runs, setup_ms = check(stage, module)
        _, replay, _ = check(stage, module)
        assert all(x['predictions'] == replay[m]['predictions'] for m, x in runs.items())
        digests = {p.name: sha256(p.read_bytes()).hexdigest() for p in stage.iterdir() if p.is_file()}
        (HERE / 'reviewer-predictions.json').write_text(json.dumps(runs, indent=2) + '\n')
        # Deliberate mutation is in tmp only; preserve sealed input records.
        target = stage / cases[0]['facts'][-1]['citations'][-1]['path']
        target.write_bytes(target.read_bytes() + b'\nnegative control\n')
        try:
            module.verify_manifest(stage)
        except ValueError as e:
            tamper_refusal = str(e)
        else:
            raise AssertionError('Unsealed payload mutation was accepted')
    gold_path = a.fixtures / 'gold.jsonl'
    gold = module.read_jsonl(gold_path)
    digests[gold_path.name] = sha256(gold_path.read_bytes()).hexdigest()
    result = dict(metrics=score(cases, runs, gold, module), input_digests=digests,
                  manifest_setup_ms=setup_ms, replay_exact=True, tamper_refusal=tamper_refusal)
    (HERE / 'reviewer-results.json').write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
