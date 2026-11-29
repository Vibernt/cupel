import { homedir } from 'node:os';
import { join } from 'node:path';

export function testPython(env = process.env) {
  return env.CUPEL_TEST_PYTHON ?? join(homedir(), 'codecrystal/.venv/bin/python');
}

export const TEST_PYTHON = testPython();
