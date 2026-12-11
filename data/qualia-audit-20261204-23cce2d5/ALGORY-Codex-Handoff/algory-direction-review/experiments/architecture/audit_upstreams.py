"""Inspect public GitHub Git/API metadata and selected source bytes; never execute them."""
import concurrent.futures
import hashlib
import json
import re
import subprocess
from urllib.parse import quote

from tqdm import tqdm

# Check each proposed integration boundary without importing or executing it.
DECLARATION = re.compile(r"(?:pub\s+(?:mod|use|fn|struct)|async\s+def|def|class|license\s*=|project\()\s*")
SOURCES = {
    "NautilusTrader": ("nautechsystems/nautilus_trader", "refs/tags/v2.0.0rc9", ["nautilus_trader/adapters/lighter/__init__.py", "crates/adapters/lighter/src/lib.rs", "pyproject.toml"]),
    "Hummingbot": ("hummingbot/hummingbot", "HEAD", ["hummingbot/connector/derivative/lighter_perpetual/lighter_perpetual_derivative.py", "test/hummingbot/connector/derivative/lighter_perpetual/test_lighter_perpetual_derivative.py"]),
    "Freqtrade": ("freqtrade/freqtrade", "HEAD", ["freqtrade/optimize/analysis/lookahead.py"]),
    "Vibe-Trading": ("HKUDS/Vibe-Trading", "HEAD", ["agent/src/swarm/task_store.py"]),
    "Fincept": ("Fincept-Corporation/FinceptTerminal", "HEAD", ["fincept-qt/scripts/agents/README.md", "fincept-qt/CMakeLists.txt"]),
    "OpenBB": ("OpenBB-finance/OpenBB", "HEAD", ["openbb_platform/core/openbb_core/provider/abstract/provider.py", "openbb_platform/core/pyproject.toml"]),
    "Jesse": ("jesse-ai/jesse", "HEAD", ["jesse/modes/backtest_mode.py", "jesse/modes/backtest_mode/__init__.py", "pyproject.toml"]),
    "TradingAgents": ("TauricResearch/TradingAgents", "refs/tags/v0.7.1", ["tradingagents/graph/setup.py"]),
    "Bijective TRA": ("BijectiveLabs/bitra", "HEAD", ["src/trading_research_agents/evaluation/baselines.py"]),
    "TimesFM": ("google-research/timesfm", "HEAD", ["README.md", "src/timesfm/timesfm_2p5/timesfm_2p5_torch.py"]),
    "ML4T book": ("stefan-jansen/machine-learning-for-trading", "HEAD", ["18_transaction_costs/README.md"]),
    "ML4T diagnostics": ("ml4t/diagnostic", "HEAD", ["pyproject.toml"]),
    "Awesome Quant": ("wilsonfreitas/awesome-quant", "HEAD", ["README.md"]),
    "Qlib": ("microsoft/qlib", "HEAD", ["qlib/backtest/executor.py"]),
    "RD-Agent": ("microsoft/RD-Agent", "HEAD", ["rdagent/scenarios/qlib/experiment/factor_experiment.py", "rdagent/scenarios/qlib/README.md", "pyproject.toml"]),
    "Lighter Python SDK": ("elliottech/lighter-python", "HEAD", ["lighter/signer_client.py"]),
    "Lighter Agent Kit": ("elliottech/lighter-agent-kit", "HEAD", ["references/schemas-read.md"]),
}


def fetch(url):
    command = ["curl", "--fail", "--location", "--silent", "--show-error", "--max-time", "12", url]
    return subprocess.check_output(command, stderr=subprocess.PIPE)


def inspect_project(item):
    name, (repo, desired_ref, paths) = item
    result = {"project": name, "repository": f"https://github.com/{repo}", "requested_ref": desired_ref}
    try:
        remote = f"https://github.com/{repo}.git"
        lines = subprocess.check_output(["git", "ls-remote", remote, desired_ref, desired_ref + "^{}"],
                                        timeout=18, stderr=subprocess.PIPE).decode().splitlines()
        if not lines and desired_ref != "HEAD":
            result["requested_ref_missing"] = True
            lines = subprocess.check_output(["git", "ls-remote", remote, "HEAD"], timeout=18,
                                            stderr=subprocess.PIPE).decode().splitlines()
        revision, resolved_ref = sorted(line.split() for line in lines)[0] if len(lines) == 1 else next(
            line.split() for line in lines if line.endswith("^{}")
        )
        result.update(commit=revision, resolved_ref=resolved_ref)
    except (ValueError, StopIteration, subprocess.SubprocessError) as error:
        result["git_probe_error"] = f"{type(error).__name__}: {getattr(error, 'stderr', b'')!r}"
        return result

    license_url = f"https://api.github.com/repos/{repo}/license?ref={revision}"
    try:
        metadata = json.loads(fetch(license_url))
        result.update(license=metadata["license"]["spdx_id"], license_path=metadata["path"],
                      license_url=f"https://github.com/{repo}/blob/{revision}/{metadata['path']}")
    except (KeyError, TypeError, ValueError, subprocess.SubprocessError) as error:
        result["license_probe_error"] = f"{type(error).__name__}: {getattr(error, 'stderr', b'')!r}"

    result["source_probes"] = []
    for path in paths:
        raw_url = f"https://raw.githubusercontent.com/{repo}/{revision}/{quote(path)}"
        try:
            source = fetch(raw_url)
        except subprocess.SubprocessError as error:
            result["source_probes"].append({"path": path, "error": f"{type(error).__name__}: {error.stderr!r}"})
            continue
        declarations = [number for number, line in enumerate(source.decode(errors="replace").splitlines(), 1)
                        if DECLARATION.match(line.lstrip())][:20]
        result["source_probes"].append({"path": path, "sha256": hashlib.sha256(source).hexdigest(),
                                         "bytes": len(source), "url": f"https://github.com/{repo}/blob/{revision}/{path}",
                                         "declaration_lines": declarations})
    return result


if __name__ == "__main__":
    from pathlib import Path

    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        rows = list(tqdm(pool.map(inspect_project, SOURCES.items()), total=len(SOURCES), desc="Public sources"))
    output = Path(__file__).with_name("upstream-source-audit.json")
    output.write_text(json.dumps(rows, indent=2) + "\n")
    for row in rows:
        print(row["project"], row.get("commit", row.get("git_probe_error")), row.get("license"),
              [probe["path"] for probe in row.get("source_probes", []) if "sha256" in probe])
