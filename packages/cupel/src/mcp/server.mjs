// One JSON-RPC message per line over stdio. stdout is reserved for protocol responses.
import { createInterface } from 'node:readline';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { projectRoot } from '../cli/context.mjs';
import { gitRoot, realPath } from '../cli/git.mjs';
import { TOOLS, callTool, validateCall } from './tools.mjs';
import { ReportSnapshots } from './report-snapshots.mjs';

const SUPPORTED = new Set(['2025-06-18', '2025-03-26']);
const NEWEST = '2025-06-18';
const VERSION = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const error = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const ok = (id, result) => ({ jsonrpc: '2.0', id, result });

async function dispatch(message, context, notify = null) {
  if (!object(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string'
    || (Object.hasOwn(message, 'id') && message.id !== null && typeof message.id !== 'string' && typeof message.id !== 'number')) {
    const id = object(message) && (message.id === null || typeof message.id === 'string' || typeof message.id === 'number') ? message.id : null;
    return error(id, -32600, 'Invalid Request');
  }
  const notification = !Object.hasOwn(message, 'id');
  const id = notification ? null : message.id;
  const params = message.params === undefined ? {} : message.params;
  if (message.method === 'notifications/initialized' || message.method === 'notifications/cancelled') return null;
  if (notification) return null;
  if (!object(params)) return error(id, -32602, 'Invalid params: expected an object');
  switch (message.method) {
    case 'initialize':
      if (typeof params.protocolVersion !== 'string' || !params.protocolVersion) return error(id, -32602, 'Invalid params: protocolVersion must be a string');
      return ok(id, {
        protocolVersion: SUPPORTED.has(params.protocolVersion) ? params.protocolVersion : NEWEST,
        capabilities: { tools: {} },
        serverInfo: { name: 'cupel', version: VERSION },
      });
    case 'ping':
      return ok(id, {});
    case 'tools/list':
      return ok(id, { tools: TOOLS });
    case 'tools/call': {
      if (typeof params.name !== 'string') return error(id, -32602, 'Invalid params: name must be a tool name');
      const args = params.arguments === undefined ? {} : params.arguments;
      const invalid = validateCall(params.name, args);
      if (invalid) return error(id, -32602, `Invalid params: ${invalid}`);
      const token = object(params._meta) && (typeof params._meta.progressToken === 'string' || typeof params._meta.progressToken === 'number')
        ? params._meta.progressToken : null;
      let step = 0;
      const onProgress = token !== null && notify
        ? (text) => notify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: ++step, message: text } })
        : null;
      return ok(id, await callTool(params.name, args, { ...context, onProgress }));
    }
    default:
      return error(id, -32601, 'Method not found');
  }
}

export async function startServer({ cwd, env, rootOption, err }) {
  const requested = resolve(cwd, rootOption ?? '.');
  if (rootOption !== undefined) {
    let isDir = false;
    try { isDir = existsSync(requested) && statSync(requested).isDirectory(); } catch { isDir = false; }
    if (!isDir) {
      err(`cupel mcp: --root must name an existing directory (${requested})\n`);
      return 2;
    }
  }
  const top = gitRoot(requested);
  if (!top) {
    err(`cupel mcp: ${requested} is not inside a git repository\n`);
    return 3;
  }
  // Support monorepo packages (issue 15): explicit --root selects that package directory;
  // otherwise use nearest cupel.json up to the git root, falling back to the git root.
  const root = rootOption !== undefined ? realPath(requested) : projectRoot(requested);
  const context = { root, env, reportSnapshots: new ReportSnapshots(root) };
  const write = (payload) => { if (payload !== null) process.stdout.write(`${JSON.stringify(payload)}\n`); };
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let toolChain = Promise.resolve();
  const inFlight = new Set();
  for await (const line of lines) {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      write(error(null, -32700, 'Parse error'));
      continue;
    }
    const runMessage = async () => {
      try {
        write(await dispatch(message, context, write));
      } catch (cause) {
        err(`cupel mcp: ${cause?.stack ?? cause}\n`);
        write(error(object(message) && Object.hasOwn(message, 'id') ? message.id : null, -32603, 'Internal error'));
      }
    };
    if (object(message) && message.method === 'tools/call') {
      // Serialize heavy tool calls so they don't contend on .cupel/input.json, while keeping ping/list responsive.
      const task = toolChain.then(runMessage);
      toolChain = task.catch(() => {});
      inFlight.add(task);
      task.finally(() => inFlight.delete(task));
    } else {
      await runMessage();
    }
  }
  await Promise.allSettled([...inFlight]);
  return 0;
}
