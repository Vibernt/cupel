# Python & pytest

<p class="lead">Core full-guard runner for Python 3.12+ and pytest via the zero-dependency <code>vibernt-cupel</code> collector (0.5.0), using targeted <code>sys.monitoring</code> line events and work-stealing mutation.</p>

<div class="meta-bar">
  <span class="badge badge-core">Core runner</span>
  <span class="badge">Python 3.12+ (tested 3.14.8)</span>
  <span class="badge">pytest 9.1.1</span>
  <span class="badge">Collector v0.5.0</span>
</div>

Cupel's Python adapter (`vibernt-cupel` in `packages/cupel-py`) uses only the Python standard library and requires Python **3.12+** for `sys.monitoring`. `pytest` is supplied by your project and imported only inside the pytest process. Core ordinary full guard follows the [support matrix](support.md); current installed evidence is Python **3.14.8** / pytest **9.1.1**.

## Setup and auto-detection

The npm tarball does not bundle the Python collector: install the offline wheel from the release ([Install guide](install.md#python-collector-wheel-offline)) or put `packages/cupel-py/src` on `PYTHONPATH`.

Cupel CLI auto-detects `test_*.py` and `*_test.py` files (including alongside JS/TS or other runners) and invokes `python3 -m vibernt_cupel collect`. To pin an explicit virtual environment or narrow tests in `cupel.json`:

```json
{
  "runners": {
    "pytest": {
      "collector": "/path/to/venv/bin/python -m vibernt_cupel collect",
      "tests": "tests/unit/**/*.py",
      "env": { "MY_TEST_CACHE": "/tmp/my-cache" }
    }
  }
}
```

| Setting | Purpose |
| --- | --- |
| `runners.pytest.collector` | Explicit Python interpreter command (must resolve both `pytest` and `vibernt_cupel`). |
| `runners.pytest.tests` | Glob expanded from project root to matching `.py` files passed to pytest (empty match stops with an error). |
| `runners.pytest.env` | Additional environment variables for pytest collection and mutation runs. |

## Collection and line mapping

- **Targeted `sys.monitoring` (collector 0.5.0):** permanently disables `LINE` events on non-project code objects and re-arms only the project code objects each test actually executed (`set_local_events`, **4.3× faster** than global `restart_events()`), paired with `O(1)` pytest hooks and per-file AST line caching.
- **Line rule (K1 analogue):** uses Python's `tokenize`—every line with a non-whitespace code token is coverable (comments, blank lines, and standalone docstrings are excluded). Source scope includes repo `*.py` files outside test dirs, venvs, dependency dirs, dot-dirs, `conftest.py`, `test_*.py`, and `*_test.py` (narrowable via `scope.include` / `scope.exclude`).
- **Hook boundaries & markers:** setup, call, teardown, and function-scoped fixtures go to `coverage.byTest`; imports, collection, and session/module/class fixtures go to `coverage.setup`. Registerable markers `@pytest.mark.cupel_critical`, `cupel_standard`, and `cupel_minor` work with `--strict-markers`. `xfail` records as `skipped`; strict `xpass` records as `failed`. Subprocess / `os.exec*` Python launches set `spawnsInterpreter`.
- **Shapes & brittleness:** body shapes use 4-token FNV-1a shingles (masking string/number tokens); brittleness applies the strict Python detector plus `cupel.json` patterns matching `python` (or language-agnostic patterns).

<div class="callout callout-info">
  <strong>Temporary folders &amp; collection time</strong>
  Cupel runs pytest with isolated <code>TMPDIR</code> and <code>XDG_CACHE_HOME</code> under a private temp directory so runs cannot pollute each other (tests using <code>tmp_path</code> are unaffected; tests expecting a fixed path can read a custom variable from <code>runners.pytest.env</code>). Because line-level monitoring still costs more than plain pytest, collect once and reuse the input (<code>mutate --input</code>, <code>guard --base-input</code>) or narrow suites with <code>runners.pytest.tests</code>.
</div>

## Fault testing

`cupel report`, `guard`, and `check` run Python mutation automatically using the same interpreter and environment as the collector (`--evidence` targets Python units too):

- **Work-stealing & baseline dedup (0.5.0):** `--jobs` defaults to half the available cores; workers pull faults from a continuous work-stealing `ThreadPoolExecutor` queue and deduplicate unmutated selection baselines per selection key across concurrent workers.
- **In-memory mutants & readable snippets:** `-p vibernt_cupel.mutant` applies edits in memory in fresh pytest processes (project files are never touched), and surviving mutants include deterministic inline code-snippet descriptions.
- **Catch-history & early stop:** tries prior catchers first, then `test_<module>.py` / `<module>_test.py`, then collected order (falling back to collected order if a reordered baseline regresses). Stops after **two** distinct catching units (parametrized rows count as one unit), or **one** in first-catch mode (`guard` head / `diff`); targeted review units run every covering test.
- **Reuse & confirmation:** matching basis rows copy unchanged and still count toward `maxMutants`. Crashes retry and become `error`; timeouts verify against a fresh unmutated run; `confirm` reruns named survivors twice (ignoring ordering history and `reuse`). Set `CUPEL_MUTATION_TIMINGS=1` for development-only wall-time diagnostics on stderr.

## Direct collector CLI

Run the Python collector directly for debugging or custom CI pipelines:

```sh
# Collect, list, select, or recheck:
python3 -m vibernt_cupel collect --root . --runs 2 --out cupel-input.json -- -q
python3 -m vibernt_cupel list --root .
python3 -m vibernt_cupel select 'tests/test_math.py::test_add' --root .
python3 -m vibernt_cupel collect --recheck 'tests/test_math.py::@18' --out checked.json

# Run mutation and survivor confirmation directly:
python3 -m vibernt_cupel mutate --root . --input cupel-input.json --scope scope.json --out mutated-input.json --jobs 2
python3 -m vibernt_cupel confirm --root . --input mutated-input.json --mutation mutated-input.json --ids 'src/math.py:8:10:cmp-flip:12345678' --out confirmed.json
```

`collect` and `select` write `cupel-spec/1` JSON (validate with `cupel validate cupel-input.json`). Options after `--` go to pytest (`select` rejects extra pytest selectors). Temporary edit specs and reports live under `.scratch/`.
