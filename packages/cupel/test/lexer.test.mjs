import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize, LexError } from '../src/lang/js/lexer.mjs';

const kinds = (src, opts) => tokenize(src, opts).map((t) => `${t.type}:${t.value}`);

test('operators use longest match', () => {
  assert.deepEqual(kinds('a === b ?? c?.d'), ['name:a', 'punct:===', 'name:b', 'punct:??', 'name:c', 'punct:?.', 'name:d']);
});

test('a slash after an expression is division, after an operator a regex', () => {
  assert.deepEqual(kinds('x = a / b'), ['name:x', 'punct:=', 'name:a', 'punct:/', 'name:b']);
  assert.deepEqual(kinds('x = /a+/g'), ['name:x', 'punct:=', 'regex:/a+/g']);
  assert.deepEqual(kinds('return /x/.test(s)').slice(0, 2), ['name:return', 'regex:/x/']);
});

test('strings, templates and comments are never split into tokens', () => {
  assert.deepEqual(kinds("'a < b' // c > d"), ["string:'a < b'"]);
  assert.deepEqual(kinds('`a ${b} c`').map((k) => k.split(':')[0]), ['template', 'name', 'template']);
  assert.deepEqual(kinds('/* x */ y', { comments: true }), ['comment:/* x */', 'name:y']);
});

test('tokens carry 1-based lines', () => {
  assert.deepEqual(tokenize('a\nb\n\nc').map((t) => t.line), [1, 2, 4]);
});

test('an unterminated string is a LexError', () => {
  assert.throws(() => tokenize("'abc"), LexError);
});

test('a TypeScript non-null assertion ends an expression: x! / y divides (issue 16)', () => {
  assert.deepEqual(kinds('s = parts.get(k)! / sum'),
    ['name:s', 'punct:=', 'name:parts', 'punct:.', 'name:get', 'punct:(', 'name:k', 'punct:)', 'punct:!', 'punct:/', 'name:sum']);
  assert.deepEqual(kinds('a = b! / c').slice(3), ['punct:!', 'punct:/', 'name:c']);
  assert.deepEqual(kinds('v = s[i]! ? t[i]! / u[i]! : 0').filter((k) => k === 'punct:/'), ['punct:/']);
  // Logical not still precedes a regex.
  assert.deepEqual(kinds('ok = !/x/.test(s)').slice(2, 4), ['punct:!', 'regex:/x/']);
  assert.deepEqual(kinds('return !/x/.test(s)').slice(0, 3), ['name:return', 'punct:!', 'regex:/x/']);
});
