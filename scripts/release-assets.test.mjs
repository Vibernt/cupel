import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./release-assets.mjs', import.meta.url));

test('release-assets needs a tag and a Python, and refuses a setuptools other than 80.9.0 (issue 25)', { skip: process.platform === 'win32' && 'POSIX shell stand-in' }, (t) => {
  const usage = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(usage.status, 1);
  assert.match(usage.stderr, /usage: node scripts\/release-assets\.mjs <tag> --python/);
  const dir = mkdtempSync(join(tmpdir(), 'cupel-release-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const python = join(dir, 'python');
  writeFileSync(python, '#!/bin/sh\necho 79.0.0\n');
  chmodSync(python, 0o755);
  const wrong = spawnSync(process.execPath, [script, 'v0.8.0', '--python', python], { encoding: 'utf8' });
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /has setuptools 79\.0\.0; the wheel is built with exactly 80\.9\.0/);
});
