#!/usr/bin/env python3
"""
Benchmark-side Docker-in-loop live Cupel oracle for vintage Python 3.6-3.12 containers.
Uses Python 3.6+ stdlib ONLY (no third-party dependencies, no PEP 585/604 syntax).

Runs inside each task's official prebuilt SWE-bench container (conda `testbed` env):
1. Executes the target test file with a file-scoped `sys.settrace` sitecustomize hook
   (near-zero overhead: ignores all frames outside the target source file).
2. Records baseline passing vs failing tests and exact covered lines of `<source>`.
3. Generates single-line syntactic faults on covered lines via stdlib `ast` with
   Cupel's stratified round-robin sampling across fault operator classes.
4. Evaluates faults strictly against baseline-passing test behavior, strictly
   separating `timeout` from `killed` (`strictKillRate = K / (K + T + S)`), and
   always restores the original source file bytes in `finally:`.
5. Emits compact Cupel `--agent` pointer output (<= 300 tokens) + structured JSON
   telemetry to `--telemetry-out`.
"""

import argparse
import ast
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time


SITECUSTOMIZE_CODE = r'''
import atexit
import json
import os
import sys

_target = os.environ.get("CUPEL_TRACE_TARGET", "")
_out = os.environ.get("CUPEL_TRACE_OUT", "")
_hit = set()

if _target and _out:
    _target_norm = os.path.realpath(_target)
    _target_suffix = os.environ.get("CUPEL_TRACE_SUFFIX", "")

    def _line_tracer(frame, event, arg):
        if event == "line":
            _hit.add(frame.f_lineno)
        return _line_tracer

    def _call_tracer(frame, event, arg):
        if event == "call":
            fn = frame.f_code.co_filename
            if fn == _target_norm or fn == _target or (_target_suffix and fn.replace("\\", "/").endswith(_target_suffix)):
                _hit.add(frame.f_lineno)
                return _line_tracer
        return None

    def _dump():
        try:
            existing = set()
            if os.path.exists(_out):
                try:
                    with open(_out, "r") as fh:
                        existing = set(json.load(fh))
                except Exception:
                    pass
            existing.update(_hit)
            with open(_out, "w") as fh:
                json.dump(sorted(existing), fh)
        except Exception:
            pass

    sys.settrace(_call_tracer)
    atexit.register(_dump)
'''


def to_django_label(test_arg):
    arg = test_arg.strip()
    if arg.endswith(".py"):
        arg = arg[:-3]
        if arg.startswith("tests/"):
            arg = arg[len("tests/"):]
        arg = arg.replace("/", ".")
    return arg


def build_test_cmd(repo, test_arg, fast_stop=False):
    if repo == "django/django":
        label = to_django_label(test_arg)
        cmd = [sys.executable, "tests/runtests.py", "--verbosity", "2", "--settings=test_sqlite", "--parallel", "1"]
        if fast_stop:
            cmd.append("--failfast")
        cmd.append(label)
        return cmd
    if repo == "sympy/sympy":
        # Invoke sympy's test runner directly in-process for speed and settrace visibility
        return [
            sys.executable,
            "-W",
            "ignore::UserWarning",
            "-W",
            "ignore::SyntaxWarning",
            "bin/test",
            "-C",
            "--verbose",
            test_arg,
        ]
    # pytest works directly inside conda testbed for all other 10 repos (including sphinx!)
    cmd = [sys.executable, "-m", "pytest", "-rA", "--tb=no", "--color=no", "-p", "no:cacheprovider"]
    if fast_stop:
        cmd.append("-x")
    cmd.append(test_arg)
    return cmd


def parse_test_outcomes(repo, output):
    """Parse (passed_set, failed_set) from pytest, Django runtests.py, or SymPy bin/test output."""
    output = re.sub(r"\x1b\[[0-9;]*[a-zA-Z]", "", output or "")
    passed = set()
    failed = set()
    if repo == "django/django":
        # Django verbosity 2 lines: `test_foo (app.tests.Cls) ... ok` or `... FAIL` / `... ERROR`
        for line in output.splitlines():
            m = re.match(r"^(test_\S+\s+\([^)]+\))\s+\.\.\.\s+(ok|FAIL|ERROR|skipped)", line.strip())
            if m:
                tid, status = m.group(1), m.group(2)
                if status == "ok":
                    passed.add(tid)
                elif status in ("FAIL", "ERROR"):
                    failed.add(tid)
        # Fallback for multi-line docstrings: `... ok` / `... FAIL`
        if not passed and not failed:
            m_ran = re.search(r"Ran\s+(\d+)\s+test", output)
            n_ran = int(m_ran.group(1)) if m_ran else 0
            m_fail = re.search(r"failures=(\d+)", output)
            m_err = re.search(r"errors=(\d+)", output)
            n_bad = (int(m_fail.group(1)) if m_fail else 0) + (int(m_err.group(1)) if m_err else 0)
            for i in range(max(0, n_ran - n_bad)):
                passed.add("django_pass_%d" % i)
            for i in range(n_bad):
                failed.add("django_fail_%d" % i)
        return passed, failed

    if repo == "sympy/sympy":
        # SymPy verbose output: `test_name ok` / `test_name F` / `test_name E`
        for line in output.splitlines():
            m = re.match(r"^(test_\w+)\s+(ok|F|E|X|f|s)\s*$", line.strip())
            if m:
                tid, st = m.group(1), m.group(2)
                if st == "ok":
                    passed.add(tid)
                elif st in ("F", "E"):
                    failed.add(tid)
        return passed, failed

    # pytest -rA summary lines: `PASSED path::test` / `FAILED path::test` / `ERROR path::test`
    for line in output.splitlines():
        s = line.strip()
        if s.startswith("PASSED "):
            passed.add(s[7:].split(" - ", 1)[0].strip())
        elif s.startswith("FAILED "):
            failed.add(s[7:].split(" - ", 1)[0].strip())
        elif s.startswith("ERROR "):
            failed.add(s[6:].split(" - ", 1)[0].strip())
    return passed, failed


def run_tests(cmd, cwd, timeout_sec, env=None):
    t0 = time.time()
    try:
        proc = subprocess.run(
            cmd,
            cwd=cwd,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            timeout=timeout_sec,
        )
        out = proc.stdout.decode("utf-8", errors="replace")
        return proc.returncode, out, False, time.time() - t0
    except subprocess.TimeoutExpired:
        return -1, "", True, time.time() - t0


def compress_ranges(lines):
    if not lines:
        return "none"
    nums = sorted(set(lines))
    ranges = []
    start = prev = nums[0]
    for n in nums[1:]:
        if n == prev + 1:
            prev = n
        else:
            ranges.append(str(start) if start == prev else "%d-%d" % (start, prev))
            start = prev = n
    ranges.append(str(start) if start == prev else "%d-%d" % (start, prev))
    return ",".join(ranges[:12]) + (",..." if len(ranges) > 12 else "")


def collect_coverable_lines(tree):
    lines = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.stmt) and hasattr(node, "lineno"):
            # Skip docstrings
            if isinstance(node, ast.Expr) and isinstance(getattr(node, "value", None), (ast.Str, ast.Constant)):
                val = getattr(node.value, "value", getattr(node.value, "s", None))
                if isinstance(val, str):
                    continue
            lines.add(node.lineno)
    return lines


def replace_first_token(line_text, col_hint, old_tok, new_tok):
    """Safely replace one operator/literal token near col_hint on a single line."""
    # Never mutate comments
    code_part = line_text
    idx = line_text.find(old_tok, max(0, col_hint - 2))
    if idx < 0:
        idx = line_text.find(old_tok)
    if idx < 0:
        return None
    # Guard against matching inside an identifier for word tokens
    if old_tok[0].isalpha():
        before = line_text[idx - 1] if idx > 0 else " "
        after = line_text[idx + len(old_tok)] if idx + len(old_tok) < len(line_text) else " "
        if before.isalnum() or before == "_" or after.isalnum() or after == "_":
            return None
    return code_part[:idx] + new_tok + code_part[idx + len(old_tok):]


CMP_FLIPS = [
    (ast.Eq, "==", "!=", "cmp-eq"),
    (ast.NotEq, "!=", "==", "cmp-neq"),
    (ast.Lt, "<", "<=", "cmp-lt"),
    (ast.LtE, "<=", "<", "cmp-lte"),
    (ast.Gt, ">", ">=", "cmp-gt"),
    (ast.GtE, ">=", ">", "cmp-gte"),
    (ast.Is, "is", "is not", "cmp-is"),
    (ast.IsNot, "is not", "is", "cmp-isnot"),
    (ast.In, "in", "not in", "cmp-in"),
    (ast.NotIn, "not in", "in", "cmp-notin"),
]

ARITH_FLIPS = [
    (ast.Add, "+", "-", "arith-add"),
    (ast.Sub, "-", "+", "arith-sub"),
    (ast.Mult, "*", "/", "arith-mul"),
    (ast.Div, "/", "*", "arith-div"),
]


def generate_stratified_mutants(source_text, rel_path, covered_lines, max_mutants):
    """Generate syntax-verified single-line mutants on covered lines, stratified by operator class."""
    try:
        tree = ast.parse(source_text)
    except SyntaxError:
        return [], 0, 0

    coverable = collect_coverable_lines(tree)
    lines = source_text.splitlines(True)
    buckets = {"cmp": [], "bool": [], "arith": [], "const": [], "return": []}
    seen_keys = set()

    def add_candidate(cls_name, lineno, col, op_name, orig_tok, mut_tok, new_line):
        if lineno < 1 or lineno > len(lines):
            return
        if new_line is None or new_line == lines[lineno - 1]:
            return
        key = (lineno, op_name, new_line)
        if key in seen_keys:
            return
        # Quick syntax check before queueing
        cand_src = "".join(lines[:lineno - 1] + [new_line] + lines[lineno:])
        try:
            ast.parse(cand_src)
        except SyntaxError:
            return
        seen_keys.add(key)
        buckets[cls_name].append({
            "source": rel_path,
            "line": lineno,
            "col": col + 1,
            "op": op_name,
            "orig": orig_tok,
            "mut": mut_tok,
            "new_line": new_line,
            "src": cand_src,
        })

    for node in ast.walk(tree):
        lineno = getattr(node, "lineno", None)
        if lineno is None or lineno not in covered_lines:
            continue
        col = getattr(node, "col_offset", 0)
        line_text = lines[lineno - 1]

        if isinstance(node, ast.Compare) and len(node.ops) == 1:
            op = node.ops[0]
            for op_cls, old_t, new_t, op_name in CMP_FLIPS:
                if isinstance(op, op_cls):
                    nl = replace_first_token(line_text, col, old_t, new_t)
                    add_candidate("cmp", lineno, col, op_name, old_t, new_t, nl)
                    break

        elif isinstance(node, ast.BoolOp):
            if isinstance(node.op, ast.And):
                nl = replace_first_token(line_text, col, "and", "or")
                add_candidate("bool", lineno, col, "bool-and", "and", "or", nl)
            elif isinstance(node.op, ast.Or):
                nl = replace_first_token(line_text, col, "or", "and")
                add_candidate("bool", lineno, col, "bool-or", "or", "and", nl)

        elif isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
            nl = replace_first_token(line_text, col, "not ", "")
            add_candidate("bool", lineno, col, "bool-not", "not x", "x", nl)

        elif isinstance(node, ast.BinOp):
            for op_cls, old_t, new_t, op_name in ARITH_FLIPS:
                if isinstance(node.op, op_cls):
                    # Avoid mutating string concatenation on obvious string literals
                    if op_cls is ast.Add and ('"' in line_text or "'" in line_text):
                        continue
                    nl = replace_first_token(line_text, col, old_t, new_t)
                    add_candidate("arith", lineno, col, op_name, old_t, new_t, nl)
                    break

        elif isinstance(node, ast.Return) and node.value is not None:
            # Skip already `return None`
            stripped = line_text.strip()
            if stripped.startswith("return ") and stripped != "return None":
                indent = line_text[:len(line_text) - len(line_text.lstrip())]
                ending = "\n" if line_text.endswith("\n") else ""
                add_candidate("return", lineno, col, "ret-none", stripped[:28], "return None", indent + "return None" + ending)

        elif isinstance(node, (ast.NameConstant, ast.Constant)):
            val = getattr(node, "value", None)
            if val is True:
                nl = replace_first_token(line_text, col, "True", "False")
                add_candidate("const", lineno, col, "const-true", "True", "False", nl)
            elif val is False:
                nl = replace_first_token(line_text, col, "False", "True")
                add_candidate("const", lineno, col, "const-false", "False", "True", nl)

    # Sort each bucket deterministically by line, then interleave across file span
    # (so large files are sampled across all covered regions, not just the top lines)
    for k in buckets:
        arr = sorted(buckets[k], key=lambda m: (m["line"], m["col"], m["op"]))
        if len(arr) > 4:
            # Deterministic spread: pick evenly spaced indices across the bucket first
            n = len(arr)
            order_idx = []
            seen_i = set()
            for step in (max(1, n // 4), max(1, n // 8), 1):
                for pos in range(0, n, step):
                    if pos not in seen_i:
                        seen_i.add(pos)
                        order_idx.append(pos)
            arr = [arr[i] for i in order_idx]
        buckets[k] = arr

    # Stratified round-robin selection across operator classes (Cupel v0.11.0 stdlib oracle)
    selected = []
    order = ["cmp", "bool", "return", "arith", "const"]
    idxs = {k: 0 for k in order}
    total_available = sum(len(buckets[k]) for k in order)
    while len(selected) < max_mutants:
        progressed = False
        for k in order:
            if idxs[k] < len(buckets[k]) and len(selected) < max_mutants:
                selected.append(buckets[k][idxs[k]])
                idxs[k] += 1
                progressed = True
        if not progressed:
            break

    return selected, len(coverable), total_available


def parse_focus_lines(spec):
    lines = set()
    if not spec:
        return lines
    for part in str(spec).split(","):
        p = part.strip()
        if not p:
            continue
        if "-" in p:
            a, b = p.split("-", 1)
            try:
                lo, hi = int(a), int(b)
                for n in range(min(lo, hi), max(lo, hi) + 1):
                    lines.add(n)
            except ValueError:
                pass
        else:
            try:
                lines.add(int(p))
            except ValueError:
                pass
    return lines


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True)
    ap.add_argument("--test", required=True)
    ap.add_argument("--source", default="")
    ap.add_argument("--outcomes-only", action="store_true")
    ap.add_argument("--focus-lines", default="")
    ap.add_argument("--max-mutants", type=int, default=14)
    ap.add_argument("--max-seconds", type=float, default=35.0)
    ap.add_argument("--per-mutant-timeout", type=float, default=12.0)
    ap.add_argument("--telemetry-out", "--json-out", dest="telemetry_out", default="/tmp/cupel-oracle-last.json")
    args = ap.parse_args()

    t_start = time.time()
    root = "/testbed"

    if args.outcomes_only:
        cmd = build_test_cmd(args.repo, args.test, fast_stop=False)
        rc, out, to, sec = run_tests(cmd, root, timeout_sec=210.0, env=os.environ.copy())
        passed, failed = parse_test_outcomes(args.repo, out)
        outcomes = {}
        for tid in sorted(passed):
            outcomes[tid] = "PASS"
        for tid in sorted(failed):
            outcomes[tid] = "FAIL"
        payload = {
            "ok": not to,
            "rc": rc,
            "timed_out": to,
            "wall_sec": round(sec, 2),
            "passed": len(passed),
            "failed": len(failed),
            "outcomes": outcomes,
        }
        with open(args.telemetry_out, "w") as fh:
            json.dump(payload, fh)
        print("cupel-stdlib-oracle outcomes | rc=%d pass=%d fail=%d to=%s wall=%.1fs" % (rc, len(passed), len(failed), str(to).lower(), sec))
        return

    src_rel = args.source.lstrip("./")
    src_abs = os.path.join(root, src_rel)
    if not os.path.isfile(src_abs):
        msg = "cupel-stdlib-oracle error: source file not found: %s" % src_rel
        print(msg)
        with open(args.telemetry_out, "w") as fh:
            json.dump({"ok": False, "error": msg, "source": src_rel, "test": args.test}, fh)
        sys.exit(0)

    with open(src_abs, "rb") as fh:
        orig_bytes = fh.read()
    orig_text = orig_bytes.decode("utf-8", errors="replace")

    # 1. Baseline run with file-scoped sys.settrace sitecustomize hook
    trace_dir = tempfile.mkdtemp(prefix="cupel-trace-")
    trace_out = os.path.join(trace_dir, "lines.json")
    try:
        with open(os.path.join(trace_dir, "sitecustomize.py"), "w") as fh:
            fh.write(SITECUSTOMIZE_CODE)
        env = os.environ.copy()
        env["PYTHONPATH"] = trace_dir + (":" + env["PYTHONPATH"] if env.get("PYTHONPATH") else "")
        env["CUPEL_TRACE_TARGET"] = src_abs
        env["CUPEL_TRACE_SUFFIX"] = "/" + src_rel
        env["CUPEL_TRACE_OUT"] = trace_out

        base_cmd = build_test_cmd(args.repo, args.test, fast_stop=False)
        rc, base_out, base_to, base_sec = run_tests(base_cmd, root, timeout_sec=60.0, env=env)
        if base_to:
            msg = "cupel-stdlib-oracle error: baseline test run timed out (>60s) on %s" % args.test
            print(msg)
            with open(args.telemetry_out, "w") as fh:
                json.dump({"ok": False, "error": msg, "source": src_rel, "test": args.test}, fh)
            sys.exit(0)

        covered_lines = set()
        if os.path.exists(trace_out):
            try:
                with open(trace_out, "r") as fh:
                    covered_lines = set(json.load(fh))
            except Exception:
                pass
    finally:
        shutil.rmtree(trace_dir, ignore_errors=True)

    base_passed, base_failed = parse_test_outcomes(args.repo, base_out)
    focus_lines = parse_focus_lines(args.focus_lines)
    focus_covered = (covered_lines & focus_lines) if focus_lines else set()
    if focus_lines:
        focus_near = set()
        for ln in focus_lines:
            for d in range(-4, 5):
                focus_near.add(ln + d)
        mut_target_lines = focus_covered or (covered_lines & focus_near) or covered_lines
    else:
        mut_target_lines = covered_lines
    mutants, n_coverable, total_avail = generate_stratified_mutants(
        orig_text, src_rel, mut_target_lines, args.max_mutants
    )
    cov_hit = len(covered_lines)
    cov_pct = min(100.0, round(100.0 * cov_hit / n_coverable, 1)) if n_coverable > 0 else 0.0
    focus_cov_pct = round(100.0 * len(focus_covered) / len(focus_lines), 1) if focus_lines else None

    killed = 0
    timeouts = 0
    survived = []
    evaluated = 0
    sampled = total_avail > len(mutants)

    # 2. Guarded mutation runs (strictly against baseline-passing test set when P_base > 0)
    # If P_base == 0, skip mutating buggy failing tests (v0.10.0 anti-overspec boundary),
    # and report exact coverage so agent knows whether its repro test hits the target lines.
    if base_passed and mutants:
        mut_cmd = build_test_cmd(args.repo, args.test, fast_stop=False)
        per_timeout = max(args.per_mutant_timeout, min(20.0, base_sec * 3.0 + 4.0))
        deadline = t_start + args.max_seconds + base_sec
        try:
            for m in mutants:
                if time.time() > deadline:
                    sampled = True
                    break
                with open(src_abs, "wb") as fh:
                    fh.write(m["src"].encode("utf-8"))
                mrc, mout, mto, _ = run_tests(mut_cmd, root, timeout_sec=per_timeout)
                evaluated += 1
                if mto:
                    timeouts += 1
                else:
                    mp, mf = parse_test_outcomes(args.repo, mout)
                    # Strictly killed ONLY if a previously passing test now fails (or disappears/errors)
                    new_fails = (mf - base_failed) | (base_passed - mp)
                    if new_fails or (mrc != 0 and not mp and not mf):
                        killed += 1
                    else:
                        survived.append(m)
        finally:
            # Always restore exact original bytes!
            with open(src_abs, "wb") as fh:
                fh.write(orig_bytes)

    strict_kill = round(100.0 * killed / evaluated, 1) if evaluated > 0 else None
    wall_sec = round(time.time() - t_start, 2)

    # 3. Emit exact Cupel --agent compact format (<= 300 tokens)
    out_lines = []
    sk_str = ("%.1f%%" % strict_kill) if strict_kill is not None else "n/a"
    out_lines.append(
        "cupel-stdlib-oracle v0.11.0 (docker-live) | %s | cov %.1f%% (%d/%d lines) | base pass=%d fail=%d | strictKill %d/%d (%s) | timeout=%d surv=%d"
        % (src_rel, cov_pct, cov_hit, n_coverable, len(base_passed), len(base_failed), killed, evaluated, sk_str, timeouts, len(survived))
    )
    out_lines.append("covered-lines: %s" % compress_ranges(covered_lines))
    if not covered_lines:
        out_lines.append("hint: test file did not execute any lines in %s (check imports, fixtures, or target source path)" % src_rel)
    elif not base_passed:
        out_lines.append("note: 0 passing tests in %s yet (only failing repro test); add a non-buggy invariant guard test to measure mutation kills" % args.test)
    else:
        for s in survived[:6]:
            out_lines.append(
                "surv %s:%d:%d:%s | %s -> %s | hint: tighten non-buggy assertion | tests: %s"
                % (s["source"], s["line"], s["col"], s["op"], s["orig"], s["mut"], args.test)
            )
        if len(survived) > 6:
            out_lines.append("... +%d more surviving mutants omitted" % (len(survived) - 6))

    complete = (timeouts == 0 and not sampled and evaluated > 0 and len(base_passed) > 0)
    out_lines.append(
        "witness: complete=%s timeouts=%d sampled=%s wall=%.1fs"
        % (str(complete).lower(), timeouts, str(sampled).lower(), wall_sec)
    )
    text = "\n".join(out_lines)
    print(text)

    telemetry = {
        "ok": True,
        "repo": args.repo,
        "test": args.test,
        "source": src_rel,
        "base_passed": len(base_passed),
        "base_failed": len(base_failed),
        "base_rc": rc,
        "covered_lines": cov_hit,
        "coverable_lines": n_coverable,
        "coverage_pct": cov_pct,
        "focus_lines_total": len(focus_lines),
        "focus_lines_covered": len(focus_covered),
        "focus_coverage_pct": focus_cov_pct,
        "evaluated": evaluated,
        "killed": killed,
        "timeouts": timeouts,
        "survived": len(survived),
        "strict_kill_rate": strict_kill,
        "sampled": sampled,
        "wall_sec": wall_sec,
    }
    with open(args.telemetry_out, "w") as fh:
        json.dump(telemetry, fh)


if __name__ == "__main__":
    main()
