#!/usr/bin/env python3
"""Auxiliary Post-Fix CoveredKill Evaluator (file-level, <=14 sampled mutants).

Measures file-level module fault sensitivity (`Post-Fix CoveredKill = K/(K+T+S)`
and Timeout Rate) across the whole `test_files[0]` module *after* applying the official
gold code fix inside each task's isolated `--network none` SWE-bench Docker container.

Zero gold leakage into test generation: this script runs strictly POST-EVALUATION
on completed `predictions.jsonl` artifacts alongside official `S` and `Delta C`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

ORACLE_PATH = Path(__file__).resolve().parent / "cupel_stdlib_oracle.py"


def swebench_image(instance_id: str) -> str:
    slug = instance_id.replace("__", "_1776_").lower()
    return f"swebench/sweb.eval.x86_64.{slug}:latest"


def extract_diff_files(patch_text: str) -> list[str]:
    files = []
    for line in (patch_text or "").splitlines():
        if line.startswith("+++ b/"):
            p = line[6:].strip()
            if p and p != "/dev/null" and p not in files:
                files.append(p)
    return files


def eval_one(task: dict, pred_patch: str, max_mutants: int, timeout_sec: int) -> dict:
    iid = task["instance_id"]
    repo = task["repo"]
    gold_patch = task.get("patch", "")
    test_files = [f for f in extract_diff_files(pred_patch) if f.endswith(".py")]
    src_files = [f for f in extract_diff_files(gold_patch) if f.endswith(".py")]

    if not pred_patch.strip() or not test_files or not src_files:
        return {
            "instance_id": iid,
            "repo": repo,
            "ok": False,
            "reason": "empty_patch_or_no_py_files",
            "evaluated": 0,
            "killed": 0,
            "timeouts": 0,
            "survived": 0,
            "no_coverage": 0,
        }

    cname = f"cupel-pfsk-{re.sub(r'[^a-zA-Z0-9_.-]', '-', iid)}-{os.getpid()}"
    t0 = time.time()
    with tempfile.TemporaryDirectory(prefix="cupel-pfsk-") as tmp:
        tmp_p = Path(tmp)
        (tmp_p / "gold.diff").write_text(gold_patch, encoding="utf-8")
        (tmp_p / "pred.diff").write_text(pred_patch, encoding="utf-8")
        try:
            subprocess.run(["docker", "rm", "-f", cname], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            start = subprocess.run(
                [
                    "docker", "run", "-d", "--rm",
                    "--platform", "linux/amd64",
                    "--network", "none",
                    "--name", cname,
                    swebench_image(iid),
                    "sleep", str(timeout_sec + 120),
                ],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=60,
            )
            if start.returncode != 0:
                return {"instance_id": iid, "repo": repo, "ok": False, "reason": f"docker_run_failed: {start.stderr.strip()[:160]}"}

            subprocess.run(["docker", "cp", str(ORACLE_PATH), f"{cname}:/tmp/cupel_stdlib_oracle.py"], check=True, stdout=subprocess.DEVNULL)
            subprocess.run(["docker", "cp", str(tmp_p / "gold.diff"), f"{cname}:/tmp/gold.diff"], check=True, stdout=subprocess.DEVNULL)
            subprocess.run(["docker", "cp", str(tmp_p / "pred.diff"), f"{cname}:/tmp/pred.diff"], check=True, stdout=subprocess.DEVNULL)

            cmd = (
                "set -e; cd /testbed; "
                "git apply --whitespace=nowarn /tmp/gold.diff; "
                "git apply --whitespace=nowarn /tmp/pred.diff; "
                "source /opt/miniconda3/etc/profile.d/conda.sh && conda activate testbed; "
                f"python /tmp/cupel_stdlib_oracle.py --repo '{repo}' --test '{test_files[0]}' "
                f"--source '{src_files[0]}' --max-mutants {max_mutants} --json-out /tmp/pfsk.json"
            )
            proc = subprocess.run(
                ["docker", "exec", cname, "bash", "-lc", cmd],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=timeout_sec,
            )
            cp = subprocess.run(["docker", "cp", f"{cname}:/tmp/pfsk.json", str(tmp_p / "pfsk.json")], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if cp.returncode != 0 or not (tmp_p / "pfsk.json").exists():
                return {
                    "instance_id": iid, "repo": repo, "ok": False,
                    "reason": f"oracle_no_json rc={proc.returncode}: {(proc.stdout + proc.stderr).strip()[-180:]}",
                    "wall_sec": round(time.time() - t0, 2),
                }
            res = json.loads((tmp_p / "pfsk.json").read_text(encoding="utf-8"))
            res["instance_id"] = iid
            res["wall_sec"] = round(time.time() - t0, 2)
            return res
        except subprocess.TimeoutExpired:
            return {"instance_id": iid, "repo": repo, "ok": False, "reason": "timeout", "wall_sec": round(time.time() - t0, 2)}
        finally:
            subprocess.run(["docker", "rm", "-f", cname], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def main() -> None:
    ap = argparse.ArgumentParser(description="Compute auxiliary Post-Fix CoveredKill (file-level, <=14 sampled mutants) on gold-fixed repos.")
    ap.add_argument("--tasks", required=True, help="Path to tasks JSON (e.g., bench/swt-bench-ab/tasks_30.json)")
    ap.add_argument("--predictions", required=True, help="Path to predictions.jsonl")
    ap.add_argument("--out", required=True, help="Output JSONL path")
    ap.add_argument("--workers", type=int, default=4)
    ap.add_argument("--max-mutants", type=int, default=14)
    ap.add_argument("--timeout", type=int, default=240)
    args = ap.parse_args()

    oracle_sha = hashlib.sha256(ORACLE_PATH.read_bytes()).hexdigest()
    tasks = {t["instance_id"]: t for t in json.loads(Path(args.tasks).read_text(encoding="utf-8"))}
    preds = [json.loads(l) for l in Path(args.predictions).read_text(encoding="utf-8").splitlines() if l.strip()]
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    done = {}
    if out_path.exists():
        for l in out_path.read_text(encoding="utf-8").splitlines():
            if l.strip():
                r = json.loads(l)
                done[r["instance_id"]] = r

    pending = [p for p in preds if p["instance_id"] in tasks and p["instance_id"] not in done]
    print(f"[PFSK] oracle_sha={oracle_sha[:12]} | total={len(preds)} | resumed={len(done)} | pending={len(pending)} | network=none")

    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(eval_one, tasks[p["instance_id"]], p.get("model_patch", ""), args.max_mutants, args.timeout): p["instance_id"] for p in pending}
        for fut in as_completed(futs):
            row = fut.result()
            row["oracle_sha256"] = oracle_sha
            with out_path.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(row) + "\n")
            done[row["instance_id"]] = row
            print(f"[PFSK] {row['instance_id']} ok={row.get('ok')} eval={row.get('evaluated', 0)} kill={row.get('killed', 0)} to={row.get('timeouts', 0)} surv={row.get('survived', 0)}")

    ok_rows = [r for r in done.values() if r.get("ok") and r.get("evaluated", 0) > 0]
    k = sum(r.get("killed", 0) for r in ok_rows)
    t = sum(r.get("timeouts", 0) for r in ok_rows)
    s = sum(r.get("survived", 0) for r in ok_rows)
    ev = k + t + s
    sk = round(100.0 * k / ev, 2) if ev else 0.0
    print(f"\n[PFSK SUMMARY] measured={len(ok_rows)}/{len(done)} | K={k} T={t} S={s} | PostFix CoveredKill={sk}%")


if __name__ == "__main__":
    main()
