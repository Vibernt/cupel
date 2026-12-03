import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { trackChild, killAllActive } from '../src/process-tree.mjs';

test('trackChild and killAllActive terminate active detached child processes', async () => {
  const child = trackChild(spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
    detached: process.platform !== 'win32',
    stdio: 'ignore',
  }));
  const exited = new Promise((resolve) => child.once('close', (code, signal) => resolve({ code, signal })));
  killAllActive();
  const result = await exited;
  assert.ok(result.signal !== null || result.code !== 0, 'child was terminated');
});
