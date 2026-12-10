"""Coverage-driven pytest mutation runner. All mutant source is stored outside project files."""
import json
import os
import random
import signal
import subprocess
import sys
import tempfile
import threading
import time
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from pathlib import Path

from .mutation_scope import EnvironmentError, source_path, lines, own_lines, scope_lines, whole_units
from .mutation_sites import apply, generate
from .mutation_source import SourceChangedError, SourceFacts
from .mutation_order import order_units


FAULT_CLASSES = ('boundary', 'return', 'logical', 'other')


def _fault_class(operator):
    if operator in ('boundary', 'cmp-flip'):
        return 'boundary'
    if operator in ('logical', 'negate-cond', 'remove-not', 'bool-literal'):
        return 'logical'
    if operator in ('return-value', 'body-replace'):
        return 'return'
    return 'other'


def _stratified_order(items, seed, churn=None):
    if len(items) <= 1:
        return list(items)
    rng = random.Random(seed)
    file_rng = random.Random(seed)
    by_file = {}
    for item in items:
        by_file.setdefault(item.source, []).append(item)
    churn_map = churn if isinstance(churn, dict) else {}
    file_entries = []
    for src in sorted(by_file):
        score = churn_map.get(src, 0)
        score = score if isinstance(score, (int, float)) and score > 0 else 0
        file_entries.append((src, score, file_rng.random()))
    scores = sorted(e[1] for e in file_entries)
    has_signal = scores[-1] > scores[0]
    median_score = scores[len(scores) // 2]
    file_entries.sort(key=lambda e: (-e[1], e[2], e[0]))

    queues = []
    for src, score, _ in file_entries:
        buckets = {c: [] for c in FAULT_CLASSES}
        for item in by_file[src]:
            buckets[_fault_class(item.operator)].append(item)
        class_queues = []
        for c in FAULT_CLASSES:
            b = buckets[c]
            if b:
                idx_list = list(range(len(b)))
                rng.shuffle(idx_list)
                class_queues.append([b[i] for i in idx_list])
        interleaved = []
        idx = 0
        while True:
            progressed = False
            for q in class_queues:
                if idx < len(q):
                    interleaved.append(q[idx])
                    progressed = True
            if not progressed:
                break
            idx += 1
        weight = 2 if (has_signal and score > median_score and score >= 4) else 1
        queues.append([interleaved, 0, weight])

    ordered = []
    remaining = len(items)
    while remaining > 0:
        for q in queues:
            arr, cur, weight = q
            taken = 0
            while taken < weight and cur < len(arr):
                ordered.append(arr[cur])
                cur += 1
                taken += 1
                remaining -= 1
            q[1] = cur
    return ordered


def _draw(items, amount, seed):
    if amount >= len(items):
        return list(items)
    indexes = list(range(len(items)))
    random.Random(seed).shuffle(indexes)
    return [items[i] for i in sorted(indexes[:amount])]


def _run(root, nodeids, env, tmp, timeout, deadline, spec=None):
    report = Path(tmp, f'report-{time.monotonic_ns()}.jsonl')
    child_env = {**os.environ, **env, 'PYTHONDONTWRITEBYTECODE': '1',
                 'TMPDIR': tmp, 'XDG_CACHE_HOME': tmp, 'CUPEL_MUTANT_REPORT': str(report)}
    if spec:
        child_env['CUPEL_MUTANT_SPEC'] = str(spec)
    else:
        child_env.pop('CUPEL_MUTANT_SPEC', None)
    src = str(Path(__file__).resolve().parents[1])
    child_env['PYTHONPATH'] = os.pathsep.join(filter(None, (src, child_env.get('PYTHONPATH', ''))))
    start = time.monotonic()
    budget = deadline - start
    if budget <= 0:
        return {'cut': True}
    command = [sys.executable, '-m', 'pytest', '-p', 'vibernt_cupel.mutant', '-p', 'no:cacheprovider', '-q', *nodeids]
    # Its own process group, so a timeout stops the tests' children too (Windows: a new group, stopped with taskkill).
    group = {'creationflags': subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == 'nt' else {'start_new_session': True}
    proc = subprocess.Popen(command, cwd=root, env=child_env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, **group)
    timed_out = cut = False
    try:
        stdout, stderr = proc.communicate(timeout=max(.001, min(timeout, budget)))
    except subprocess.TimeoutExpired:
        cut = budget <= timeout
        timed_out = not cut
        _kill_tree(proc)
        stdout, stderr = proc.communicate()
    elapsed = (time.monotonic() - start) * 1000
    try:
        reports = [json.loads(s) for s in report.read_text(encoding='utf-8').splitlines()] if report.exists() else []
    finally:
        report.unlink(missing_ok=True)
    return {'cut': cut, 'timeout': timed_out, 'code': proc.returncode, 'wall': elapsed, 'reports': reports,
            'stderr': stderr.decode(errors='replace')[-1000:], 'stdout': stdout.decode(errors='replace')[-2000:]}


def _kill_tree(proc):
    """Stop a run and every process it started. Windows has no process groups to signal: taskkill /T stops the tree."""
    if os.name == 'nt':
        done = subprocess.run(['taskkill', '/pid', str(proc.pid), '/T', '/F'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if done.returncode != 0 and proc.poll() is None:
            proc.kill()
        return
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass


class Session:
    def __init__(self, root, input_data, config, tmp, deadline, facts, floor_ms=1000, targeted=(), catchers=None):
        self.root, self.input, self.config, self.tmp, self.deadline = root, input_data, config, tmp, deadline
        self.targeted = set(targeted)
        self.first_catch = False
        self.facts = facts
        self.floor_ms = floor_ms
        self.tests = {t['id']: t for t in input_data['tests']}
        self.passed = [t for t in input_data['tests'] if t['status'] == 'passed']
        self.baselines = {}
        self._baseline_guard = threading.Lock()
        self._baseline_locks = {}
        self._counter_lock = threading.Lock()
        self.baseline_ms = 0
        self.catchers = catchers or {}
        self.counter = 0
        self.env = config.get('runners', {}).get('pytest', {}).get('env', {})
        # Pre-index coverage by source once so select() is O(covering tests) instead of O(N_tests^2).
        cov = input_data.get('coverage') or {}
        parsed_cov = {}
        def parse_cached(spec):
            if spec not in parsed_cov:
                parsed_cov[spec] = lines(spec)
            return parsed_cov[spec]
        self._by_source = {}
        self._passed_by_file = {}
        by_test = cov.get('byTest') or {}
        for t in self.passed:
            self._passed_by_file.setdefault(t['file'], []).append(t)
            for source, spec in (by_test.get(t['id']) or {}).items():
                line_set = parse_cached(spec)
                if line_set:
                    self._by_source.setdefault(source, []).append((t, line_set))
        self._file_cov_by_source = {}
        for mapping in ('setup', 'byFile'):
            for file, covered in (cov.get(mapping) or {}).items():
                if file not in self._passed_by_file:
                    continue
                for source, spec in (covered or {}).items():
                    line_set = parse_cached(spec)
                    if line_set:
                        self._file_cov_by_source.setdefault(source, []).append((file, line_set))
        self._select_cache = {}
        self._select_lock = threading.Lock()

    def run(self, ids, timeout, spec=None):
        self.facts.assert_all_fresh()
        try:
            result = _run(self.root, ids, self.env, self.tmp, timeout, self.deadline, spec)
        finally:
            self.facts.assert_all_fresh()
        if any(row.get('event') == 'source-changed' for row in result.get('reports', [])):
            raise SourceChangedError('pytest loader', 'source changed before mutant import')
        return result

    def select(self, site):
        cache_key = (site.source, site.line, site.id)
        with self._select_lock:
            cached = self._select_cache.get(cache_key)
        if cached is not None:
            return cached
        direct_ids = {t['id'] for t, line_set in self._by_source.get(site.source, ()) if site.line in line_set}
        file_wide = {file for file, line_set in self._file_cov_by_source.get(site.source, ()) if site.line in line_set}
        selected = [t for t in self.passed if t['id'] in direct_ids or t['file'] in file_wide]
        ordered = order_units(selected, site.source, self.catchers.get(site.id, ()))
        with self._select_lock:
            self._select_cache[cache_key] = ordered
        return ordered

    def needs_full(self, site):
        """Whether a targeted unit covers the mutant, so every selected test must run."""
        return any(t.get('unit', t['id']) in self.targeted for t in self.select(site))

    def baseline(self, selected):
        key = tuple(t['id'] for t in selected)
        with self._baseline_guard:
            existing = self.baselines.get(key)
            if existing is not None:
                return existing
            lock = self._baseline_locks.setdefault(key, threading.Lock())
        with lock:
            with self._baseline_guard:
                existing = self.baselines.get(key)
                if existing is not None:
                    return existing
            started = time.monotonic()
            try:
                effective = selected
                run = self._baseline_run(effective)
                if run is None:
                    return None
                input_order = self._input_order(selected)
                ids = {t['id'].replace(' > ', '::') for t in selected}
                reordered_failure = any(r.get('failed') and r.get('nodeid') in ids for r in run['reports'])
                if reordered_failure and [t['id'] for t in input_order] != [t['id'] for t in selected]:
                    # Ordering is only an optimization. If it breaks a test that passed in the collected input,
                    # baseline and mutant must both use input order or a real catcher could be ignored.
                    effective = input_order
                    run = self._baseline_run(effective)
                    if run is None:
                        return None
                value = (effective, run)
                with self._baseline_guard:
                    self.baselines[key] = value
                    self.baselines.setdefault(tuple(t['id'] for t in effective), value)
                return value
            finally:
                with self._baseline_guard:
                    self.baseline_ms += (time.monotonic() - started) * 1000

    def _input_order(self, selected):
        selected_ids = {t['id'] for t in selected}
        return [t for t in self.input['tests'] if t['id'] in selected_ids]

    def _baseline_run(self, selected):
        ids = [t['id'].replace(' > ', '::') for t in selected]
        for _attempt in range(2):
            run = self.run(ids, 600)
            if run['cut']:
                return None
            ended = {r['nodeid'] for r in run['reports'] if r.get('when') == 'teardown'}
            if set(ids) <= ended and run['code'] in (0, 1) and not run['timeout']:
                return run
        # pytest prints failures to stdout; its last lines usually say why (issue 21).
        missing = [i for i in ids if i not in ended]
        output = ' | '.join(line for line in (run.get('stdout', '') + '\n' + run['stderr']).strip().splitlines()[-12:] if line.strip())
        raise EnvironmentError(
            f'unmutated pytest selection did not complete (exit {run["code"]}{", timed out" if run["timeout"] else ""}): '
            f'{missing or ids}. Cupel runs these tests with TMPDIR and XDG_CACHE_HOME set to its own temporary folder. '
            f'pytest said: {output or "nothing"}')

    def once(self, site, selected):
        baseline = self.baseline(selected)
        if baseline is None:
            return None
        selected, base = baseline
        with self._counter_lock:
            self.counter += 1
            count = self.counter
        tag = f'{count}-{time.monotonic_ns()}'
        fact = self.facts.assert_fresh(site.source)
        spec_path = Path(self.tmp, tag + '.json')
        seen_path = Path(self.tmp, tag + '.seen')
        ids = [t['id'].replace(' > ', '::') for t in selected]
        passing = {t['id'].replace(' > ', '::'): t['id'] for t in selected}
        baseline_failures = {r['nodeid'] for r in base['reports'] if r.get('failed')}
        # Early stop (the plugin ends the session once credited failures span two units) unless a targeted unit
        # covers the mutant: then every selected test runs, so its kill data is exact.
        units = {t['id'].replace(' > ', '::'): t.get('unit', t['id']) for t in selected}
        spec_path.write_text(json.dumps({'source': site.source, 'root': str(self.root),
                                         'hash': fact.raw_hash, 'real': fact.path.real,
                                         'root_real': fact.path.root_real,
                                         'device': fact.path.device, 'inode': fact.path.inode,
                                         'edits': site.edits, 'seen': str(seen_path),
                                         'units': units, 'ignore': sorted(baseline_failures),
                                         'stop': not any(u in self.targeted for u in units.values()),
                                         'stopAfter': 1 if self.first_catch else 2}), encoding='utf-8')
        def classify(run):
            if run['cut']:
                return None
            killers = sorted({passing[r['nodeid']] for r in run['reports'] if r.get('failed') and r['nodeid'] in passing and r['nodeid'] not in baseline_failures})
            if killers:
                return 'killed', killers  # also every early-stopped run: its stop needed two credited failures
            if run['timeout']:
                started = {r['nodeid'] for r in run['reports'] if r.get('event') == 'start'}
                ended = {r['nodeid'] for r in run['reports'] if r.get('when') == 'teardown'}
                hung = sorted(passing[nodeid] for nodeid in started - ended if nodeid in passing)
                return 'timeout', hung or sorted(t['id'] for t in selected)
            if run['code'] != base['code'] or not run['reports'] or len(run['reports']) < len(base['reports']):
                return 'crash', []
            return ('survived' if seen_path.exists() else 'error'), []
        try:
            limit = max(3 * base['wall'] / 1000, self.floor_ms / 1000)
            run = self.run(ids, limit, spec_path)
            result = classify(run)
            if result and result[0] == 'timeout':
                fresh = self.run(ids, 600)
                if fresh['cut']:
                    return None
                fresh_ended = {r['nodeid'] for r in fresh['reports'] if r.get('when') == 'teardown'}
                if not set(ids) <= fresh_ended or fresh['code'] != base['code']:
                    return ('error', [])
                run = self.run(ids, 3 * max(limit, 3 * fresh['wall'] / 1000), spec_path)
                result = classify(run)
            if result and result[0] == 'crash':
                result = classify(self.run(ids, limit, spec_path))
                if result and result[0] == 'crash':
                    result = ('error', [])
            return result
        finally:
            spec_path.unlink(missing_ok=True)
            seen_path.unlink(missing_ok=True)


def _entry(site, result, duration=None):
    status, killers = result
    row = {'id': site.id, 'source': site.source, 'line': site.line, 'operator': site.operator, 'status': status}
    if site.description:
        row['description'] = site.description
    if killers:
        row['killedBy'] = killers
    if duration is not None:
        row['durationMs'] = duration
    return row


def _reused(site, reuse):
    row = reuse[site.id]
    if not isinstance(row, dict) or row.get('id') != site.id or 'status' not in row:
        raise ValueError(f'scope.reuse: {site.id} is not a mutant row with that id')
    return json.loads(json.dumps(row))


def _median(values):
    values = sorted(v for v in values or [] if isinstance(v, (int, float)) and not isinstance(v, bool))
    if not values:
        return 0
    mid = len(values) // 2
    return values[mid] if len(values) % 2 else (values[mid - 1] + values[mid]) / 2


def _choose(ordered, texts, reuse, session, cap, functions, primary_by_function):
    """The faults a run picks when time is no limit, in run order, as (site, text, kind, reused row).

    The same walk as the run loop in `mutate`: up to `cap` compiling sites; a function's second variant only when
    its first is picked and not known (from reuse) to have been anything but survived. It never reads the clock."""
    chosen, invalid, kinds, known = [], set(), {}, {}
    for site in ordered:
        if len(chosen) >= cap:
            break
        if functions and site.variant == 1:
            primary = primary_by_function.get(site.function_key)
            if primary not in kinds or known.get(primary, 'survived') != 'survived':
                continue
        text = apply(texts[site.source], site)
        try:
            compile(text, site.source, 'exec')
        except (SyntaxError, ValueError):
            invalid.add(site.id)
            continue
        row = None
        if site.id in reuse and not session.needs_full(site):
            row = _reused(site, reuse)
            kind = 'reused'
            known[site.id] = row['status']
        elif not session.select(site):
            kind = 'no-coverage'
            known[site.id] = kind
        else:
            kind = 'run'
        kinds[site.id] = kind
        chosen.append((site, text, kind, row))
    return chosen, invalid, known


def _eligible(candidates, functions, primary_by_function, status):
    if not functions:
        return candidates
    return [s for s in candidates if s.variant == 0 or status(primary_by_function.get(s.function_key)) == 'survived']


def _plan(chosen, candidates, invalid, known, session, history, functions, primary_by_function, seed):
    picked = {site.id for site, *_ in chosen}
    plan = []
    for site, _, kind, _ in chosen:
        entry = {'id': site.id, 'source': site.source, 'line': site.line, 'kind': kind, 'estimateMs': 0}
        if kind == 'run':
            entry['estimateMs'] = (int(history[site.id]) if site.id in history else
                                   int(round(sum(_median(t.get('durationsMs')) for t in session.select(site)))) + 1000)
        if functions and site.variant == 1:
            entry['after'] = primary_by_function.get(site.function_key)
        plan.append(entry)
    # A second variant whose first is still to run is left to the slice that runs it (see `only`).
    certain = _eligible(candidates, functions, primary_by_function,
                        lambda pid: known.get(pid) if pid in picked else None)
    return {'plan': plan, 'sampled': any(s.id not in picked and s.id not in invalid for s in certain), 'seed': seed}


def mutate(root, input_data, scope, config=None, jobs=None, timeout_floor_ms=1000):
    timing_started = time.monotonic()
    config = config or {}
    options = config.get('mutation', {})
    cap, seconds, seed = options.get('maxMutants', 200), options.get('maxSeconds', 300), options.get('seed', 20261021)
    if cap < 1 or seconds < 1:
        raise ValueError('mutation maxMutants and maxSeconds must be positive')
    deadline = time.monotonic() + seconds
    reuse = scope.get('reuse') or {}
    if not isinstance(reuse, dict):
        raise ValueError('scope.reuse must map mutant ids to mutant rows')
    history = scope.get('history') or {}
    if not isinstance(history, dict):
        raise ValueError('scope.history must map mutant ids to milliseconds')
    catchers = scope.get('catchers') or {}
    if not isinstance(catchers, dict) or not all(isinstance(ids, list) and all(isinstance(i, str) for i in ids)
                                                for ids in catchers.values()):
        raise ValueError('scope.catchers must map mutant ids to test ids')
    only = scope.get('only')
    if only is not None and (not isinstance(only, list) or not all(isinstance(i, str) for i in only)):
        raise ValueError('scope.only must list mutant ids')
    timed = bool(scope.get('timings')) or only is not None
    wanted, own = scope_lines(input_data, scope, config)
    facts = SourceFacts(root, input_data)
    candidates, texts = [], {}
    for path, wanted_lines in wanted.items():
        if not path.endswith('.py'):
            raise EnvironmentError(f'cannot mutate non-Python source {path}')
        fact = facts.retain(path)
        try:
            text = fact.text
            compile(text, fact.path.real, 'exec')
            texts[path] = text
            candidates.extend(s for s in generate(path, text, functions_only=bool(scope.get('functions'))) if s.line in wanted_lines)
        except (OSError, SyntaxError, UnicodeError) as error:
            raise EnvironmentError(f'cannot mutate {path}: {error}') from error
        facts.assert_fresh(path)
    targeted = [s for s in candidates if any(s.line in paths.get(s.source, set()) for paths in own.values())]
    other = [s for s in candidates if s not in targeted]
    primary_by_function = {s.function_key: s.id for s in candidates if s.variant == 0}
    if scope.get('functions'):
        primary = [s for s in candidates if s.variant == 0]
        secondary = [s for s in candidates if s.variant == 1]
        first_targeted = [s for s in primary if s in targeted]
        first_other = [s for s in primary if s not in targeted]
        if len(primary) > cap:
            preferred = (whole_units(first_targeted, own, cap) if len(first_targeted) >= cap else
                         first_targeted + _draw(first_other, cap - len(first_targeted), seed))
            chosen = {s.id for s in preferred}
            ordered = (preferred + _draw([s for s in first_targeted if s.id not in chosen], len(first_targeted), seed) +
                       _draw([s for s in first_other if s.id not in chosen], len(first_other), seed) + secondary)
        else:
            ordered = primary + secondary
    elif len(candidates) > cap:
        churn = scope.get('churn')
        if len(targeted) >= cap:
            preferred = whole_units(targeted, own, cap)
            chosen = {s.id for s in preferred}
            ordered = (preferred + _stratified_order([s for s in targeted if s.id not in chosen], seed, churn) +
                       _stratified_order(other, seed, churn))
        else:
            ordered = targeted + _stratified_order(other, seed, churn)
    elif scope.get('churn'):
        ordered = targeted + _stratified_order(other, seed, scope.get('churn'))
    else:
        ordered = candidates
    functions = bool(scope.get('functions'))
    if scope.get('plan'):
        session = Session(root, input_data, config, None, deadline, facts, timeout_floor_ms,
                          scope.get('targeted', []), catchers)
        chosen, invalid, known = _choose(ordered, texts, reuse, session, cap, functions, primary_by_function)
        facts.assert_all_fresh()
        result = _plan(chosen, candidates, invalid, known, session, history, functions, primary_by_function, seed)
        _debug_timings(timing_started, session)
        return result
    jobs = max(1, jobs or (os.cpu_count() or 2) // 2)
    if only is not None:
        return _only(root, input_data, config, scope, facts, deadline, timeout_floor_ms, jobs, ordered, texts, reuse,
                     cap, functions, primary_by_function, candidates, own, set(only), seed, timing_started, catchers)
    results, invalid, reused, durations = {}, set(), {}, {}
    scratch = Path(root, '.scratch')
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='cupel-pymut-', dir=scratch) as tmp:
        session = Session(root, input_data, config, tmp, deadline, facts, timeout_floor_ms,
                          scope.get('targeted', []), catchers)
        session.first_catch = bool(scope.get('firstCatch'))
        claimed = 0

        def run_phase(phase_sites):
            nonlocal claimed
            cursor = 0
            pending = {}

            def next_runnable():
                nonlocal cursor, claimed
                while cursor < len(phase_sites) and claimed < cap and time.monotonic() < deadline:
                    site = phase_sites[cursor]
                    cursor += 1
                    text = apply(texts[site.source], site)
                    try:
                        compile(text, site.source, 'exec')
                    except (SyntaxError, ValueError):
                        invalid.add(site.id)
                        continue
                    # Not when a targeted unit covers it: that unit needs every test run, and the earlier row may have stopped early.
                    if site.id in reuse and not session.needs_full(site):
                        # A row from an earlier run stands in for this run, in its place and counted against the cap.
                        reused[site.id] = row = _reused(site, reuse)
                        results[site.id] = (row['status'], list(row.get('killedBy', [])))
                        claimed += 1
                        continue
                    claimed += 1
                    return site
                return None

            with ThreadPoolExecutor(max_workers=jobs) as executor:
                while len(pending) < jobs:
                    site = next_runnable()
                    if site is None:
                        break
                    pending[executor.submit(_check, session, facts, site)] = site
                while pending:
                    done_set, _ = wait(pending, return_when=FIRST_COMPLETED)
                    for fut in done_set:
                        site = pending.pop(fut)
                        result, ms = fut.result()
                        if result is not None:
                            results[site.id] = result
                            if timed and ms is not None:
                                durations[site.id] = ms
                    while len(pending) < jobs:
                        site = next_runnable()
                        if site is None:
                            break
                        pending[executor.submit(_check, session, facts, site)] = site

        if functions:
            run_phase([s for s in ordered if s.variant == 0])
            secondary = [s for s in ordered if s.variant == 1 and
                         results.get(primary_by_function.get(s.function_key), (None,))[0] == 'survived']
            if secondary:
                run_phase(secondary)
        else:
            run_phase(ordered)
        facts.assert_all_fresh()
    mutants = [reused[site.id] if site.id in reused else _entry(site, results[site.id], durations.get(site.id))
               for site in candidates if site.id in results]
    eligible = ([s for s in candidates if s.variant == 0 or
                 results.get(primary_by_function.get(s.function_key), (None,))[0] == 'survived']
                if scope.get('functions') else candidates)
    complete = []
    for uid, paths in own.items():
        mine = [s for s in eligible if s.line in paths.get(s.source, set()) and s.id not in invalid]
        if all(s.id in results and results[s.id][0] != 'error' for s in mine):
            complete.append(uid)
    result = {'mutants': mutants, 'targeted': sorted(complete), 'seed': seed,
              'sampled': any(s.id not in results and s.id not in invalid for s in eligible)}
    _debug_timings(timing_started, session)
    return result


def _debug_timings(started, session):
    """Emit opt-in development timings without adding nondeterministic result data."""
    if os.environ.get('CUPEL_MUTATION_TIMINGS') != '1':
        return
    total = round((time.monotonic() - started) * 1000)
    baseline = round(session.baseline_ms)
    share = round(100 * baseline / total) if total else 0
    print(f'mutate-py: timings total {total}ms, baseline {baseline}ms ({share}%)', file=sys.stderr)


def _check(session, facts, site):
    """One fault's kill check: (result or None when cut, wall ms of the check or None when nothing ran)."""
    facts.assert_fresh(site.source)
    selected = session.select(site)
    if not selected:
        return ('no-coverage', []), None
    start = time.monotonic()
    result = session.once(site, selected)
    return result, int(round((time.monotonic() - start) * 1000))


def _only(root, input_data, config, scope, facts, deadline, floor_ms, jobs, ordered, texts, reuse, cap, functions,
          primary_by_function, candidates, own, only, seed, timing_started, catchers):
    """Run one slice: the plan's chosen faults listed in `only`, in plan order, within this run's time."""
    results, reused, durations = {}, {}, {}
    scratch = Path(root, '.scratch')
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='cupel-pymut-', dir=scratch) as tmp:
        session = Session(root, input_data, config, tmp, deadline, facts, floor_ms,
                          scope.get('targeted', []), catchers)
        session.first_catch = bool(scope.get('firstCatch'))
        chosen, invalid, _ = _choose(ordered, texts, reuse, session, cap, functions, primary_by_function)
        picked = {site.id for site, *_ in chosen}
        unknown = sorted(only - picked)
        if unknown:
            raise ValueError(f'scope.only: {unknown[0]} is not in the plan')
        todo = [item for item in chosen if item[0].id in only]
        cursor = 0
        while cursor < len(todo) and time.monotonic() < deadline:
            phase_end = next((i for i in range(cursor, len(todo)) if functions and
                              todo[cursor][0].variant == 0 and todo[i][0].variant == 1), len(todo))
            batch = todo[cursor:cursor + min(jobs, phase_end - cursor)]
            cursor += len(batch)
            valid = []
            for site, _, kind, row in batch:
                if functions and site.variant == 1:
                    # Its first variant must have survived here; when it ran in another slice it is not known here.
                    if results.get(primary_by_function.get(site.function_key), (None,))[0] != 'survived':
                        continue
                if kind == 'reused':
                    reused[site.id] = row
                    results[site.id] = (row['status'], list(row.get('killedBy', [])))
                elif kind == 'no-coverage':
                    results[site.id] = ('no-coverage', [])
                else:
                    valid.append(site)
            with ThreadPoolExecutor(max_workers=jobs) as executor:
                done = list(executor.map(lambda site: _check(session, facts, site), valid))
            for site, (result, ms) in zip(valid, done):
                if result is not None:
                    results[site.id] = result
                    if ms is not None:
                        durations[site.id] = ms
        facts.assert_all_fresh()
    mutants = [reused[site.id] if site.id in reused else _entry(site, results[site.id], durations.get(site.id))
               for site in candidates if site.id in results]
    eligible = _eligible(candidates, functions, primary_by_function, lambda pid: results.get(pid, (None,))[0])
    # Chosen faults outside `only` belong to another slice; faults the plan left out still count, as in a full run.
    mine_here = [s for s in eligible if s.id in only or s.id not in picked]
    complete = []
    for uid, paths in own.items():
        mine = [s for s in mine_here if s.line in paths.get(s.source, set()) and s.id not in invalid]
        if all(s.id in results and results[s.id][0] != 'error' for s in mine):
            complete.append(uid)
    result = {'mutants': mutants, 'targeted': sorted(complete), 'seed': seed,
              'sampled': any(s.id not in results and s.id not in invalid for s in mine_here)}
    _debug_timings(timing_started, session)
    return result


def confirm(root, input_data, mutation, ids, config=None, jobs=None, timeout_floor_ms=1000):
    index = {m['id']: m for m in mutation['mutants']}
    for mid in ids:
        if mid not in index:
            raise ValueError(f'confirm: unknown mutant {mid}')
    out = {**mutation, 'mutants': [dict(m) for m in mutation['mutants']]}
    changed = {m['id']: m for m in out['mutants']}
    facts = SourceFacts(root, input_data, require_hash=True)
    scratch = Path(root, '.scratch')
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='cupel-pyconfirm-', dir=scratch) as tmp:
        session = Session(root, input_data, config or {}, tmp, float('inf'), facts, timeout_floor_ms, mutation.get('targeted') or [])
        cache = {}
        for mid in sorted(set(ids)):
            if index[mid]['status'] != 'survived':
                continue
            path = index[mid]['source']
            if path not in cache:
                text = facts.retain(path).text
                cache[path] = (text, {s.id: s for s in generate(path, text)})
            text, sites = cache[path]
            facts.assert_fresh(path)
            if mid not in sites:
                raise ValueError(f'confirm: {mid} cannot be regenerated; source changed')
            site = sites[mid]
            selected = session.select(site)
            for _ in range(2):
                result = session.once(site, selected) if selected else ('no-coverage', [])
                if result[0] != 'survived':
                    changed[mid] = _entry(site, result)
                    break
        facts.assert_all_fresh()
    if out.get('targeted'):
        own = own_lines(input_data, out['targeted'])
        errors = [m for m in changed.values() if m['status'] == 'error']
        out['targeted'] = [uid for uid in out['targeted'] if not any(m['line'] in own[uid].get(m['source'], set()) for m in errors)]
    return out
