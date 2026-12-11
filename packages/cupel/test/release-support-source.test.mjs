import { test } from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../src/cli/main.mjs';
import { TOOLS } from '../src/mcp/tools.mjs';

test('CLI help lists all 7 Core runtimes, attribution footer, and no retired selective-PR or preview labels', async () => {
  let output = '';
  const exit = await main(['--help'], { cwd: process.cwd(), env: {}, colour: false,
    out: value => { output += value; }, err: value => assert.fail(value) });
  assert.equal(exit, 0);
  assert.match(output, /Core runtimes: JS\/TS \(node:test, Vitest, Jest\), Python \(pytest\), Rust \(Cargo\), Go \(go test\), Ruby \(Minitest\), Dart & Flutter, Cloudflare workerd\./);
  assert.match(output, /Cupel v0\.10\.0 · MIT · Vibernt \(https:\/\/vibernt\.ai\/cupel\)/);
  assert.doesNotMatch(output, /\bpr-producer\b|\bpr-prepare\b|\n  pr\s+/);
  assert.doesNotMatch(output, /experimental:|preview:/i);
  assert.match(output, /--check-updates|check project config/);
});

test('MCP metadata lists all 7 Core runtimes and omits retired selective-PR tools', () => {
  for (const name of ['cupel_report', 'cupel_guard']) {
    const tool = TOOLS.find(value => value.name === name);
    assert.match(tool.description, /all 7 Core runtimes/);
    assert.doesNotMatch(tool.description, /preview/i);
  }
  for (const retired of ['cupel_pr_producer', 'cupel_pr_prepare', 'cupel_pr']) {
    assert.equal(TOOLS.find(value => value.name === retired), undefined, `${retired} must be removed`);
  }
});
