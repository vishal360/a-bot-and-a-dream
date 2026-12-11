"""Project exact causal Lighter book points with independent hourly witnesses."""
from bisect import bisect_left
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sys

from btc_execution_cost_envelope import DEADLINE, DELAYS
from collect_lighter_free_depth import bind_file, canonical, retained
from verify_btc_funding_coverage import require
from verify_lighter_book_state_parity import MAX_AGE_NS, MILLISECOND_NS, parquet_events, replay
from verify_lighter_depth_range import HOUR, clock_rows, database_rows

DEADLINE_NS = DEADLINE * 1000
HOUR_MS = HOUR // MILLISECOND_NS


def reference_hour(t):
    return (t - 1) // HOUR_MS * HOUR_MS


def execution_hour(t):
    return t // HOUR_MS * HOUR_MS


def point_key(clocks, lineage, i):
    if i < 0 or lineage[i][1] is None:
        return None
    publication, _, nonce = lineage[i]
    return clocks[i], publication // MILLISECOND_NS, nonce


def clock_selection(rows, start, references, executions):
    end = start + HOUR
    clocks, lineage, _ = clock_rows(rows, start, end)
    refs, posts = {}, {}
    for decision in references:
        ns = decision * MILLISECOND_NS
        i = bisect_left(clocks, ns) - 1
        key = point_key(clocks, lineage, i)
        refs[str(decision)] = key if key and ns - key[1] * MILLISECOND_NS <= MAX_AGE_NS else None
    for decision in executions:
        ns = decision * MILLISECOND_NS
        deadline = ns + DEADLINE_NS
        for delay in DELAYS:
            left = bisect_left(clocks, ns + delay * MILLISECOND_NS)
            right = bisect_left(clocks, deadline, lo=left)
            posts[f"{decision}/{delay}"] = next((point_key(clocks, lineage, i) for i in range(left, right)
                                                if lineage[i][1] is not None and lineage[i][0] > ns), None)
    head = point_key(clocks, lineage, 0) if clocks[0] == start and rows[0][2] == "snapshot" else None
    tail = point_key(clocks, lineage, len(clocks) - 1)
    return refs, posts, head, tail


def hour_job(task):
    import duckdb

    root, source, start_ms, references, executions, checkpoint, scope_pin = task
    label = f"{source['date']}T{source['hour']:02d}"
    directory = root / label
    require(retained(directory, source["date"], source["hour"]) == source, "Source differs from the pinned hour")
    identity = {"scopeSha256": scope_pin, "hourStartMs": start_ms, "sourceSha256": source.get("sha256")}
    cache = checkpoint / f"{label}.json"
    if cache.exists():
        require(cache.resolve() == cache.absolute() and 0 < cache.stat().st_size <= 1024 * 1024, "Unsafe quote checkpoint")
        saved = json.loads(cache.read_bytes())
        require(saved["identity"] == identity and saved["projectionSha256"] == hashlib.sha256(canonical(saved["projection"])).hexdigest(),
                "Quote checkpoint differs")
        return saved["projection"]

    projection = {"hourStartMs": start_ms, "references": {}, "executions": {}, "openingCheckpoint": None, "tail": None}
    if source["status"] == "available":
        file = directory / source["file"]
        start_ns = start_ms * MILLISECOND_NS
        end_ns = start_ns + HOUR
        with duckdb.connect(":memory:", config={"autoload_known_extensions": "false", "autoinstall_known_extensions": "false",
                                                "threads": "1", "memory_limit": "256MB"}) as query:
            rows = database_rows(query, file)
            if rows:
                refs, posts, head, tail = clock_selection(rows, start_ns, references, executions)
                boundary = {x for x in (head, tail) if x is not None}
                wanted = {x for x in (*refs.values(), *posts.values(), *boundary) if x is not None}
                states, provenance = {}, {}
                if wanted:
                    states, _ = replay(parquet_events(query, file, end_ns), wanted, start_ns, end_ns, by_receipt=True,
                                       provenance=provenance, full_book_keys=boundary)

                def quote(key):
                    if key not in states:
                        return None
                    clock, pub, book = states[key]
                    return {"hourStartMs": start_ms, "receiptNs": str(clock), "publicationMs": pub, "nativeNonce": key[2],
                            **provenance[key], "bids": [[str(p), str(q)] for p, q in book[0]],
                            "asks": [[str(p), str(q)] for p, q in book[1]]}

                projection.update(references={t: quote(key) for t, key in refs.items()}, executions={t: quote(key) for t, key in posts.items()},
                                  openingCheckpoint=quote(head), tail=quote(tail))
        require(retained(directory, source["date"], source["hour"]) == source, "Source changed during quote projection")
    bind_file(cache, {"identity": identity, "projection": projection, "projectionSha256": hashlib.sha256(canonical(projection)).hexdigest()})
    return projection


def project(root, inventory, plan, plan_pin, checkpoint_root, jobs):
    import duckdb

    require(1 <= jobs <= 8 and root.resolve() == root.absolute(), "Unsafe archive path or worker count")
    mapping = {}
    for item in inventory["hours"]:
        start = datetime.fromisoformat(item["date"]).replace(tzinfo=timezone.utc, hour=item["hour"])
        start_ms = int(start.timestamp()) * 1000
        require(start_ms not in mapping, "Duplicate archive hour")
        mapping[start_ms] = item
    require(list(mapping) == list(range(plan["fromMs"], plan["toMs"], HOUR_MS)), "Pinned archive calendar differs")
    references, executions = {}, {}
    hours = set()
    for t in plan["probeTimesMs"]:
        ref, exe = reference_hour(t), execution_hour(t)
        if plan["fromMs"] <= t < plan["toMs"]:
            references.setdefault(ref, []).append(t)
            executions.setdefault(exe, []).append(t)
            hours.update((ref, exe))
    assets = ("lighter_book_ioc_quote_projection.py", "verify_lighter_book_state_parity.py", "verify_lighter_depth_range.py",
              "verify_lighter_alternate_archive.py", "collect_lighter_free_depth.py", "verify_btc_funding_coverage.py",
              "verify_tardis_btc_ioc_pilot.py", "btc_execution_cost_envelope.py")
    scope = {"planSha256": plan_pin, "code": {name: hashlib.sha256(Path(__file__).with_name(name).read_bytes()).hexdigest() for name in assets},
             "python": list(sys.version_info[:3]), "duckdb": duckdb.__version__}
    scope_pin = hashlib.sha256(canonical(scope)).hexdigest()
    directory = (checkpoint_root / scope_pin).absolute()
    require(directory.resolve() == directory, "Checkpoint path resolves through an alias")
    directory.mkdir(parents=True, exist_ok=True)
    require(bind_file(directory / "plan.json", scope) == scope_pin, "Quote projection scope differs")
    tasks = [(root.absolute(), mapping[h], h, references.get(h, []), executions.get(h, []), directory, scope_pin)
             for h in sorted(hours) if h in mapping]
    with ProcessPoolExecutor(max_workers=jobs) as workers:
        projected = list(workers.map(hour_job, tasks))
    return {"schema": "algory-lighter-book-ioc-quotes-v1", "planSha256": plan_pin, "scopeSha256": scope_pin, "hours": projected}
