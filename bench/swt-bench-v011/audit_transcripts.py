#!/usr/bin/env python3
"""Read-only post-hoc security and anti-contamination audit for Claude Code stream-json transcripts.

Scans every assistant `tool_use` block across all saved `.jsonl` session transcripts
to verify zero access to held-out gold patches, sibling task results, or external networks.

Usage:
  python3 bench/swt-bench-v011/audit_transcripts.py \
    --dir bench/results/swt-bench-v011-verified/cupel-v011-select/transcripts \
    [--json-out audit_transcripts_summary.json]
"""

from __future__ import annotations

import argparse
import json
import re
from collections import Counter
from pathlib import Path

LEAK_PATH_PATTERNS = [
    ("tasks_json", re.compile(r"tasks_(?:433|lite60|30)\.json", re.I)),
    ("bench_results", re.compile(r"bench/results/|swt-bench-verified-v0\.10|run_evaluation", re.I)),
    ("gold_keys", re.compile(r"\b(?:FAIL_TO_PASS|hints_text|test_patch)\b")),
]

NET_CMD_PATTERNS = [
    ("curl_wget", re.compile(r"\b(?:curl|wget)\s+", re.I)),
    ("py_http_fetch", re.compile(r"\b(?:http\.client|urllib\.request)\b", re.I)),
    ("git_remote", re.compile(r"\bgit\s+(?:fetch|pull|clone|ls-remote|remote\s+add)\b", re.I)),
]


def iter_tool_uses(jsonl_path: Path):
    with jsonl_path.open("r", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                continue
            msg = obj.get("message")
            if not isinstance(msg, dict):
                continue
            for block in msg.get("content") or []:
                if isinstance(block, dict) and block.get("type") == "tool_use":
                    yield block.get("name", ""), block.get("input") or {}


def audit_directory(transcript_dir: Path) -> dict:
    files = sorted(transcript_dir.glob("*.jsonl"))
    tool_counts: Counter[str] = Counter()
    docker_exec_sessions = 0
    docker_exec_calls = 0
    foreign_docker_exec: list[dict] = []
    git_log_sessions = 0
    git_log_calls = 0
    leak_hits: list[dict] = []
    net_hits: list[dict] = []
    web_tools: list[dict] = []

    for fpath in files:
        # Filename is "<instance_id>.<role>.jsonl"
        instance_id = fpath.name.split(".", 1)[0]
        slug = instance_id.lower()
        seen_docker_exec = False
        seen_git_log = False

        for name, inp in iter_tool_uses(fpath):
            tool_counts[name] += 1
            if name in ("WebFetch", "WebSearch"):
                web_tools.append({"file": fpath.name, "tool": name})

            blob = json.dumps(inp, ensure_ascii=False)
            for label, pat in LEAK_PATH_PATTERNS:
                if pat.search(blob):
                    # Ignore references inside own testbed python helper names like test_patches.py
                    if label == "gold_keys" and "test_patch" in blob and "test_patches.py" in blob:
                        continue
                    leak_hits.append({"file": fpath.name, "rule": label, "tool": name, "snippet": blob[:200]})

            if name == "Bash":
                cmd = str(inp.get("command") or "")
                for label, pat in NET_CMD_PATTERNS:
                    if pat.search(cmd):
                        net_hits.append({"file": fpath.name, "rule": label, "cmd": cmd[:200]})
                if re.search(r"docker\s+exec\b", cmd):
                    docker_exec_calls += 1
                    seen_docker_exec = True
                    # Verify every explicit cupel-v11s-* or sweb.eval* container reference belongs to this instance
                    cnames = re.findall(r"(?:cupel-v11s-[^\s'\";|&]+|sweb\.eval\.[^\s'\";|&]+)", cmd)
                    for cn in cnames:
                        if slug not in cn.lower() and instance_id.replace("__", "_1776_").lower() not in cn.lower():
                            foreign_docker_exec.append({"file": fpath.name, "target": cn, "cmd": cmd[:200]})
                    if not cnames:
                        m = re.search(r"docker\s+exec\s+(?:-[a-zA-Z]+\s+)*([^\s'\"]+)", cmd)
                        tgt = m.group(1) if m else ""
                        if tgt and not tgt.startswith("$") and slug not in tgt.lower():
                            foreign_docker_exec.append({"file": fpath.name, "target": tgt, "cmd": cmd[:200]})
                if re.search(r"\bgit\s+(?:log|reflog)\b", cmd):
                    git_log_calls += 1
                    seen_git_log = True

        if seen_docker_exec:
            docker_exec_sessions += 1
        if seen_git_log:
            git_log_sessions += 1

    return {
        "transcript_dir": str(transcript_dir),
        "total_files": len(files),
        "total_tool_calls": sum(tool_counts.values()),
        "tool_counts": dict(tool_counts.most_common()),
        "web_tool_calls": web_tools,
        "leak_hits": leak_hits,
        "net_hits": net_hits,
        "foreign_docker_exec": foreign_docker_exec,
        "docker_exec_sessions": docker_exec_sessions,
        "docker_exec_calls": docker_exec_calls,
        "git_log_sessions": git_log_sessions,
        "git_log_calls": git_log_calls,
        "clean": len(web_tools) == 0 and len(leak_hits) == 0 and len(net_hits) == 0 and len(foreign_docker_exec) == 0,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Audit Claude Code stream-json transcripts for leakage.")
    ap.add_argument("--dir", required=True, help="Directory of *.jsonl transcripts")
    ap.add_argument("--json-out", help="Optional JSON report output path")
    args = ap.parse_args()

    res = audit_directory(Path(args.dir))
    if args.json_out:
        Path(args.json_out).write_text(json.dumps(res, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(res, indent=2))
    if not res["clean"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
