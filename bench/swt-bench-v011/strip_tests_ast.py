#!/usr/bin/env python3
"""Deterministic AST-based stripper for specific test functions/methods.

Used by Cupel v0.11's Hard F-Only Gate (0 LLM calls) to remove newly-added
test functions that PASS on base_commit (eliminating Category B P->F regressions)
while leaving all other tests, helpers, and imports untouched.
"""

import ast
import sys
from pathlib import Path


def extract_short_name(test_id: str) -> str:
    """Normalize pytest/django/sympy test id to bare Python function name."""
    s = test_id.strip()
    if "::" in s:
        s = s.split("::")[-1]
    if "[" in s:
        s = s.split("[", 1)[0]
    if " (" in s:
        s = s.split(" (", 1)[0]
    return s.strip()


def strip_functions(file_path: Path, target_names: set[str]) -> list[str]:
    src = file_path.read_text(encoding="utf-8")
    tree = ast.parse(src)
    lines = src.splitlines(True)

    # Collect (start_line_1based, end_line_1based, name) for matching FunctionDef / AsyncFunctionDef
    ranges = []
    removed_names = []

    def visit_body(body):
        for node in body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                if node.name in target_names and hasattr(node, "end_lineno") and node.end_lineno:
                    start = node.lineno
                    if node.decorator_list:
                        start = min(start, *(d.lineno for d in node.decorator_list))
                    ranges.append((start, node.end_lineno, node.name))
                    removed_names.append(node.name)
            elif isinstance(node, ast.ClassDef):
                # Never leave an empty class body if stripping all its methods
                matching = [
                    n for n in node.body
                    if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name in target_names
                ]
                if len(matching) < len(node.body):
                    visit_body(node.body)

    visit_body(tree.body)
    if not ranges:
        return []

    to_drop = set()
    for lo, hi, _ in ranges:
        for ln in range(lo, hi + 1):
            to_drop.add(ln)

    new_lines = [l for idx, l in enumerate(lines, start=1) if idx not in to_drop]
    new_src = "".join(new_lines)
    # Verify syntax before writing
    ast.parse(new_src)
    file_path.write_text(new_src, encoding="utf-8")
    return removed_names


def main() -> int:
    if len(sys.argv) < 3:
        print("usage: strip_tests_ast.py <test_file.py> <test_id_1> [test_id_2 ...]", file=sys.stderr)
        return 2
    fp = Path(sys.argv[1])
    if not fp.is_file():
        return 1
    targets = {extract_short_name(a) for a in sys.argv[2:] if a.strip()}
    if not targets:
        return 0
    try:
        removed = strip_functions(fp, targets)
    except Exception as exc:
        print(f"strip_tests_ast error: {exc}", file=sys.stderr)
        return 1
    print(f"removed={len(removed)} names={','.join(removed)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
