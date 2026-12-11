"""Benchmark equivalent batch preparation paths feeding the pinned offline statistics CLI."""
import argparse
import asyncio
import csv
import hashlib
import json
import os
import platform
import random
import resource
import statistics
import subprocess
import sys
import time
from importlib.metadata import version
from pathlib import Path

HERE = Path(__file__).resolve().parent
WORKER = HERE.parents[1] / "upstream/research/btc_trial_statistics.py"
TASK = "T-262ce508e7ef"
FIELDS = ("timeMs", "candidateMicros", "flatMicros", "fundedHoldMicros")
SEED = 20261204
PERIOD = 3_600_000
CAPITAL = 100_000_000_000
METHODS = ("python-csv", "duckdb")
ENV = dict(os.environ, OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1", MKL_NUM_THREADS="1")


def dump(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()


def sha(value):
    return hashlib.sha256(value).hexdigest()


def write_fixture(path, count, *, with_gap=False):
    """A fixed seeded integral accounting tape; no market data or strategy signals."""
    rng = random.Random(SEED)
    candidate = funded = CAPITAL
    with path.open("w", newline="") as handle:
        writer = csv.writer(handle, lineterminator="\n")
        writer.writerow(FIELDS)
        for index in range(count):
            if index:
                shock = rng.randint(-100_000, 100_000)
                candidate += (35_000 if (index // 17) % 2 else -35_000) + shock
                funded += shock - (9000 if index % 8 == 0 else 0)
            if not (with_gap and index == count // 2):
                writer.writerow((index * PERIOD, candidate, CAPITAL, funded))


def prepare(method, path):
    if method == "python-csv":
        with path.open(newline="") as handle:
            reader = csv.reader(handle)
            header = tuple(next(reader))
            if header != FIELDS:
                raise ValueError("Unexpected CSV header")
            values = [tuple(map(int, row)) for row in reader]
    else:
        import duckdb

        # A fixed typed schema avoids inference and one thread matches the CPU budget.
        col_types = ", ".join(f"'{field}':'BIGINT'" for field in FIELDS)
        query = f"SELECT * FROM read_csv(?, header=true, columns={{{col_types}}}, parallel=false)"
        with duckdb.connect(config={"threads": 1, "preserve_insertion_order": True}) as db:
            values = db.execute(query, [str(path)]).fetchall()
    payload = {
        "schema": "algory-btc-trial-statistics-v1", "capitalMicros": CAPITAL,
        "periodMs": PERIOD, "closedRoundTrips": 50,
        "bootstrap": {"confidenceBps": 9000, "meanBlockPeriods": 12, "replications": 400,
                      "seed": SEED, "minimumPeriods": 100, "minimumTrades": 20},
        "points": [dict(zip(FIELDS, row, strict=True)) for row in values],
    }
    return dump(payload)


def call(program, *args, payload=None):
    start_cpu = resource.getrusage(resource.RUSAGE_CHILDREN)
    start = time.perf_counter_ns()
    result = subprocess.run([sys.executable, str(program), *map(str, args)], input=payload,
                            capture_output=True, env=ENV, timeout=40)
    wall = (time.perf_counter_ns() - start) / 1e6
    end_cpu = resource.getrusage(resource.RUSAGE_CHILDREN)
    cpu = (end_cpu.ru_utime + end_cpu.ru_stime - start_cpu.ru_utime - start_cpu.ru_stime) * 1000
    return result, wall, cpu


def trial(method, path, *, reject):
    t0 = time.perf_counter_ns()
    read, read_ms, read_cpu_ms = call(__file__, "--prepare", method, path)
    read.check_returncode()
    scored, worker_ms, worker_cpu_ms = call(WORKER, payload=read.stdout)
    total_ms = (time.perf_counter_ns() - t0) / 1e6
    if reject:
        assert scored.returncode == 2 and not scored.stdout and b"chronological at the declared cadence" in scored.stderr
        result = scored.stderr
    else:
        scored.check_returncode()
        result = scored.stdout
        info = json.loads(result)
        assert info["status"] == "estimated" and info["inputSha256"] == sha(read.stdout)
    return {"prepare_ms": read_ms, "worker_ms": worker_ms, "total_ms": total_ms,
            "prepare_cpu_ms": read_cpu_ms, "worker_cpu_ms": worker_cpu_ms,
            "request_sha256": sha(read.stdout), "result_sha256": sha(result),
            "exit_code": scored.returncode, "stderr": scored.stderr.decode()}


def benchmark(directory, counts, repeats):
    directory.mkdir(parents=True, exist_ok=True)
    result = {"seed": SEED, "repeats": repeats, "worker_sha256": sha(WORKER.read_bytes()),
              "python": sys.version.split()[0], "architecture": platform.machine(),
              "cpu_affinity_count": len(os.sched_getaffinity(0)),
              "packages": {package: version(package) for package in ("arch", "duckdb", "numpy", "pandas", "scipy")},
              "negative_controls": [], "cases": []}
    bad_input = directory / "gap-control.csv"
    write_fixture(bad_input, 256, with_gap=True)
    controls = [trial(method, bad_input, reject=True) | {"method": method} for method in METHODS]
    assert controls[0]["result_sha256"] == controls[1]["result_sha256"]
    result["negative_controls"] = controls
    for count in counts:
        path = directory / f"equity-{count}.csv"
        write_fixture(path, count)
        case = {"case": f"equity-{count}", "rows": count, "fixture_sha256": sha(path.read_bytes()), "runs": []}
        for rep in range(repeats):
            for method in METHODS if rep % 2 == 0 else METHODS[::-1]:
                case["runs"].append(trial(method, path, reject=False) | {"method": method, "rep": rep})
            print(f"{count} equity points: finished pair {rep + 1}/{repeats}", flush=True)
        for key in ("request_sha256", "result_sha256"):
            assert len({run[key] for run in case["runs"]}) == 1, f"Cross-method or fresh-process divergence: {key}"
        result["cases"].append(case)
    (directory / "benchmark-results.json").write_text(json.dumps(result, indent=2) + "\n")
    return result


async def publish(result):
    import qualia

    rows = []
    for case in result["cases"]:
        for method in METHODS:
            runs = [run for run in case["runs"] if run["method"] == method]
            for metric in ("total_ms", "prepare_ms", "worker_ms", "prepare_cpu_ms", "worker_cpu_ms"):
                times = [run[metric] for run in runs]
                for reduction in ("median", "min", "max"):
                    reducer = {"median": statistics.median, "min": min, "max": max}[reduction]
                    rows.append(dict(case=case["case"], method=method, metric=f"{reduction}_{metric}",
                                     unit="ms", value=float(reducer(times)), n=len(times)))
            rows.append(dict(case=case["case"], method=method, metric="result_digest_matches", unit="runs",
                             value=float(len(runs)), n=len(runs)))
    for control in result["negative_controls"]:
        rows.append(dict(case="deletion-control", method=control["method"], metric="expected_refusal",
                         unit="runs", value=float(control["exit_code"] == 2), n=1))
    receipt = await qualia.table("algory-direction-architecture", title="Offline batch preparation parity and CPU timings").write(
        rows, row_ids=[f"{TASK}:{row['case']}:{row['method']}:{row['metric']}" for row in rows]
    )
    print(receipt, flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prepare", nargs=2, metavar=("METHOD", "CSV"))
    parser.add_argument("--smoke", action="store_true")
    parser.add_argument("--publish", action="store_true")
    parser.add_argument("--publish-existing", action="store_true")
    arguments = parser.parse_args()
    if arguments.publish_existing:
        saved = HERE / "results/benchmark-results.json"
        print(f"Publishing saved observations from {saved}", flush=True)
        asyncio.run(publish(json.loads(saved.read_text())))
    elif arguments.prepare:
        method, filename = arguments.prepare
        if method not in METHODS:
            parser.error("unknown preparation method")
        sys.stdout.buffer.write(prepare(method, Path(filename)))
    else:
        output = HERE / ("smoke" if arguments.smoke else "results")
        observed = benchmark(output, (256,) if arguments.smoke else (256, 9000), 1 if arguments.smoke else 7)
        if arguments.publish:
            asyncio.run(publish(observed))
