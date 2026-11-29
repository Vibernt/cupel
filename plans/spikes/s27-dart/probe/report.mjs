// Ask a paused Dart VM for its source report with token positions (Node's global WebSocket, no dependencies).
const [uri, wanted] = process.argv.slice(2);
const ws = new WebSocket(uri.replace(/^http/, 'ws').replace(/\/?$/, '/ws'));
let n = 0; const waits = new Map();
const call = (method, params = {}) => new Promise((ok) => { const id = String(++n); waits.set(id, ok); ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params })); });
ws.onmessage = (m) => { const r = JSON.parse(m.data); if (waits.has(r.id)) { waits.get(r.id)(r.result ?? r.error); waits.delete(r.id); } };
ws.onopen = async () => {
  const vm = await call('getVM');
  const iso = vm.isolates.find((i) => !i.isSystemIsolate) ?? vm.isolates[0];
  const scripts = await call('getScripts', { isolateId: iso.id });
  const script = scripts.scripts.find((s) => s.uri.endsWith(wanted));
  const full = await call('getObject', { isolateId: iso.id, objectId: script.id });
  const line = new Map(); for (const [l, ...pairs] of full.tokenPosTable) for (let i = 0; i < pairs.length; i += 2) line.set(pairs[i], [l, pairs[i + 1]]);
  for (const kind of [['Coverage'], ['BranchCoverage']]) {
    const rep = await call('getSourceReport', { isolateId: iso.id, reports: kind, scriptId: script.id, forceCompile: true });
    const hits = [], misses = [];
    for (const r of rep.ranges) { const c = r.coverage ?? r.branchCoverage; if (!c) continue; for (const p of c.hits) hits.push(line.get(p)); for (const p of c.misses) misses.push(line.get(p)); }
    console.log(kind[0], 'hits', JSON.stringify(hits), 'misses', JSON.stringify(misses));
  }
  await call('resume', { isolateId: iso.id }); ws.close();
};
