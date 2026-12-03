// Validity check worker (D6): run as `node --experimental-vm-modules validate-worker.mjs [--stream]`.
// One-shot: reads a JSON array of { mode: 'module' | 'commonjs', text } on stdin and writes a JSON array of
// null (parses) or the SyntaxError message. Stream mode (--stream): reads one JSON line `{ id, items }` per
// request and writes one JSON line `{ id, errors }`, staying alive for the whole mutation session.
// It only parses: nothing is linked or run.

import { createInterface } from 'node:readline';
import { parseErrors } from './validity.mjs';

if (process.argv.includes('--stream')) {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    const { id, items } = JSON.parse(line);
    process.stdout.write(`${JSON.stringify({ id, errors: parseErrors(items) })}\n`);
  }
} else {
  let data = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => { data += chunk; });
  process.stdin.on('end', () => {
    process.stdout.write(JSON.stringify(parseErrors(JSON.parse(data))));
  });
}
