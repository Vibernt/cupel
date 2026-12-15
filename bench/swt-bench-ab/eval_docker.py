#!/usr/bin/env python3
"""
Official logic-star-ai/swt-bench Docker evaluation wrapper using prebuilt
`linux/amd64` SWE-bench containers (`ghcr.io/epoch-research/swe-bench.eval.x86_64.*:latest`
pulled first from Epoch AI's public GHCR mirror to avoid Docker Hub 429 limits,
with Docker Hub `swebench/sweb.eval.x86_64.*:latest` fallback and local retagging).

Why this wrapper exists:
- Building legacy 2019-2023 Python repos from scratch under 2026's pip 25+ fails
  on repos lacking PEP 660 `build_editable` hooks (e.g., pylint-dev__pylint-7993).
- Prebuilt `swebench/sweb.eval.x86_64.<id>:latest` images already have
  `/opt/miniconda3/envs/testbed` and `/testbed` installed with vintage pip.
- This script imports unmodified `logic-star-ai/swt-bench` (`src.main`,
  `src.run_evaluation`, `src.grading`, `src.report`) and ONLY overrides image
  naming, platform (`linux/amd64`, running natively on x86_64 or via Colima/Docker
  Rosetta emulation on Apple Silicon arm64), and image pulling. Zero grading,
  patch-application, test-execution, or coverage-computation logic is modified.
"""

from __future__ import annotations

import os
import subprocess
import sys
import threading
import time
from pathlib import Path

SWT_REPO = Path(
    os.environ.get("SWT_BENCH_REPO", "/private/tmp/cupel-swt-bench/swt-bench-repo")
).resolve()

if not SWT_REPO.exists():
    raise SystemExit(f"SWT-bench repo not found at {SWT_REPO}")

# Match `cd swt-bench && python -m src.main`
os.chdir(SWT_REPO)
sys.path.insert(0, str(SWT_REPO))
sys.path.insert(0, str(SWT_REPO / "src"))

import docker  # noqa: E402
from src import docker_build, exec_spec as exec_spec_mod  # noqa: E402
from src import main as swt_main  # noqa: E402


def swebench_image_key(instance_id: str) -> str:
    # Official SWE-bench Docker Hub naming: replace `__` with `_1776_`, lowercase
    slug = instance_id.replace("__", "_1776_").lower()
    return f"swebench/sweb.eval.x86_64.{slug}:latest"


def epoch_ghcr_image_key(instance_id: str) -> str:
    # Epoch AI's official public GHCR mirror (no Docker Hub 429 pull cap)
    return f"ghcr.io/epoch-research/swe-bench.eval.x86_64.{instance_id.lower()}:latest"


_pull_locks_guard = threading.Lock()
_pull_locks: dict[str, threading.Lock] = {}


def _get_pull_lock(image_name: str) -> threading.Lock:
    with _pull_locks_guard:
        lock = _pull_locks.get(image_name)
        if lock is None:
            lock = threading.Lock()
            _pull_locks[image_name] = lock
        return lock


def _ensure_prebuilt_image(
    exec_spec: exec_spec_mod.ExecSpec,
    force_rebuild: bool = False,
    build_mode: str = "api",
) -> None:
    image_name = exec_spec.instance_image_key
    ghcr_name = epoch_ghcr_image_key(exec_spec.instance_id)
    lock = _get_pull_lock(image_name)
    with lock:
        client = docker.from_env()
        try:
            client.images.get(image_name)
            return
        except docker.errors.ImageNotFound:
            pass

        # Reuse GHCR image if already pulled locally
        try:
            img = client.images.get(ghcr_name)
            img.tag(image_name)
            return
        except docker.errors.ImageNotFound:
            pass

        last_err = None
        # Try Epoch AI public GHCR mirror first (no Docker Hub 429 limit), fall back to Docker Hub
        for candidate in (ghcr_name, image_name):
            for attempt in range(1, 4):
                proc = subprocess.run(
                    ["docker", "pull", "--platform", "linux/amd64", candidate],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    env=os.environ.copy(),
                )
                if proc.returncode == 0:
                    if candidate != image_name:
                        client.images.get(candidate).tag(image_name)
                    return
                last_err = proc.stdout.strip()
                # Don't retry manifest-not-found on the same registry; fall through immediately
                if "not found" in last_err.lower() or "manifest unknown" in last_err.lower():
                    break
                if attempt < 3:
                    time.sleep(5 * attempt)

        raise RuntimeError(
            f"Failed to pull prebuilt image for {exec_spec.instance_id} after retries:\n{last_err}"
        )


# Override ONLY image naming, platform, and image acquisition (pull instead of build).
exec_spec_mod.ExecSpec.instance_image_key = property(
    lambda self: swebench_image_key(self.instance_id)
)
exec_spec_mod.ExecSpec.platform = property(lambda self: "linux/amd64")
docker_build.build_instance_image_from_exec_spec = _ensure_prebuilt_image


def main() -> None:
    parser = swt_main.ArgumentParser()
    parser.add_argument("--dataset_name", default="princeton-nlp/SWE-bench_Lite", type=str)
    parser.add_argument("--is_swt", type=swt_main.str2bool, default=False)
    parser.add_argument("--filter_swt", action="store_true")
    parser.add_argument("--split", type=str, default="test")
    parser.add_argument("--instance_ids", nargs="+", type=str)
    parser.add_argument("--predictions_path", type=str, required=True)
    parser.add_argument("--max_workers", type=int, default=4)
    parser.add_argument("--open_file_limit", type=int, default=4096)
    parser.add_argument(
        "--patch_types",
        nargs="+",
        choices=["fuzzy", "custom", "vanilla"],
        default=["vanilla"],
        type=str,
    )
    parser.add_argument("--compute_coverage", type=swt_main.str2bool, default=True)
    parser.add_argument("--build_mode", choices=["cli", "api"], default="api")
    parser.add_argument("--timeout", type=int, default=900)
    parser.add_argument("--force_rebuild", type=swt_main.str2bool, default=False)
    parser.add_argument(
        "--cache_level",
        type=str,
        choices=["none", "base", "env", "instance"],
        default="instance",
    )
    parser.add_argument("--clean", type=swt_main.str2bool, default=False)
    parser.add_argument("--run_id", type=str, required=True)
    parser.add_argument("--skip_eval", type=swt_main.str2bool, default=False)
    parser.add_argument(
        "--exec_mode",
        type=str,
        choices=["unit_test", "reproduction_script"],
        default="unit_test",
    )
    parser.add_argument("--reproduction_script_name", type=str, default=None)
    args = parser.parse_args()
    swt_main.run(**vars(args))


if __name__ == "__main__":
    main()
