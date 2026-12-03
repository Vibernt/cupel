"""sys.monitoring coverage buckets, based on the S6 spike."""
import os
import sys


class Monitor:
    def __init__(self, root, source_paths):
        if not hasattr(sys, 'monitoring'):
            raise RuntimeError('collection requires Python 3.12+ (sys.monitoring)')
        self.root = os.path.realpath(root)
        self.sources = set(source_paths)
        self.api = sys.monitoring
        self.events = self.api.events
        self.tool = None
        self.armed = {}  # id(code) -> code; identity matters for duplicate loads
        self._code_rel = {}  # id(code) -> relative source path
        self._dirty = set()  # id(code) with at least one DISABLEd line in the current bucket
        self.buckets = {'setup': set()}
        self.current = 'setup'
        self._bucket = self.buckets['setup']
        self.cache = {}

    def path(self, filename):
        if filename not in self.cache:
            full = os.path.realpath(filename)
            try:
                rel = os.path.relpath(full, self.root).replace(os.sep, '/')
            except ValueError:  # Windows: a file on another drive is outside the project
                rel = None
            self.cache[filename] = rel if rel in self.sources else None
        return self.cache[filename]

    def start(self):
        for tool in (self.api.COVERAGE_ID, 3, 4):
            if self.api.get_tool(tool) is None:
                self.api.use_tool_id(tool, 'vibernt-cupel')
                self.tool = tool
                break
        if self.tool is None:
            raise RuntimeError('no free sys.monitoring tool id for vibernt-cupel')
        self.api.register_callback(self.tool, self.events.PY_START, self._start_code)
        self.api.register_callback(self.tool, self.events.LINE, self._line)
        self.api.set_events(self.tool, self.events.PY_START)

    def _start_code(self, code, offset):
        rel = self.path(code.co_filename)
        if rel is None:
            return self.api.DISABLE
        cid = id(code)
        if cid not in self.armed:
            self.armed[cid] = code
            self._code_rel[cid] = rel
            self.api.set_local_events(self.tool, code, self.events.LINE)
        return self.api.DISABLE

    def _line(self, code, line):
        cid = id(code)
        rel = self._code_rel.get(cid)
        if rel is None:
            rel = self.path(code.co_filename)
        if rel is not None:
            self._bucket.add((rel, line))
            self._dirty.add(cid)
        return self.api.DISABLE

    def switch(self, bucket):
        self.current = bucket
        self._bucket = self.buckets.setdefault(bucket, set())
        if self._dirty:
            # Re-arm LINE only on project code objects that disabled a line in the previous bucket,
            # instead of calling restart_events() which wakes PY_START on every stdlib/pytest frame.
            set_local = self.api.set_local_events
            tool = self.tool
            line_event = self.events.LINE
            for cid in self._dirty:
                code = self.armed.get(cid)
                if code is not None:
                    set_local(tool, code, 0)
                    set_local(tool, code, line_event)
            self._dirty.clear()

    def close(self):
        if self.tool is not None:
            self.api.set_events(self.tool, 0)
            for code in self.armed.values():
                self.api.set_local_events(self.tool, code, 0)
            self.api.free_tool_id(self.tool)
            self.tool = None
            self.armed.clear()
            self._code_rel.clear()
            self._dirty.clear()
