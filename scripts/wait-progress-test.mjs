// Hosted-mode waits (2026-12-15): progress notifications while an image renders, the long wait for
// allow-listed clients that send a progressToken, and the unchanged short wait for everyone else.
// Runs dist/index.js `serve` against a stand-in API. Usage: node scripts/wait-progress-test.mjs (after npm run build)
import http from 'node:http'
import { spawn } from 'node:child_process'

let fail = 0
const ok = (name, cond) => { console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}`); if (!cond) fail++ }

const READY_AFTER_MS = 7000
const tasks = new Map()
const api = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x')
  const json = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)) }
  if (u.pathname === '/v1/balance') return json({ code: 200, data: { balance: 5, total: 5, frozen: 0, currency: 'USD', key_limit: { limit: 10, used: 7.5, remaining: 2.5, since: '2026-12-01T00:00:00Z' }, spendable: 2.5 } })
  if (u.pathname === '/v1/images/generations' && req.method === 'POST') {
    const id = `t${tasks.size + 1}`; tasks.set(id, Date.now())
    return json({ code: 200, data: { taskId: id, state: 'pending' } })
  }
  if (u.pathname === '/v1/images/generations') {
    const id = u.searchParams.get('task_id'); const t0 = tasks.get(id)
    const done = Date.now() - t0 > READY_AFTER_MS
    return json({ code: 200, data: done ? { state: 'completed', resultUrls: ['https://example.com/a.png'], modelType: 'TEXT_TO_IMAGE' } : { state: 'pending', createTime: t0, modelType: 'TEXT_TO_IMAGE' } })
  }
  res.writeHead(404); res.end('{}')
})
await new Promise((r) => api.listen(0, '127.0.0.1', r))
const apiPort = api.address().port
const mcpPort = 20000 + Math.floor(Math.random() * 20000)
const logs = []
const srv = spawn(process.execPath, ['dist/index.js', 'serve', '--port', String(mcpPort)], {
  env: { ...process.env, APIMODELS_BASE_URL: `http://127.0.0.1:${apiPort}/v1`, MCP_UPLOAD_SECRET: 'x'.repeat(32), MCP_REMOTE_WAIT_SECONDS: '3', MCP_PROGRESS_EVERY_MS: '2000', MCP_LONG_WAIT_UA: '^Claude-User', MCP_LONG_WAIT_SECONDS: '20' },
  stdio: ['ignore', 'ignore', 'pipe'],
})
srv.stderr.on('data', (b) => logs.push(String(b)))
for (let i = 0; i < 50 && !logs.join('').includes('hosted server'); i++) await new Promise((r) => setTimeout(r, 100))

async function call(name, args, { ua, token }) {
  const res = await fetch(`http://127.0.0.1:${mcpPort}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer sk_test_key_123456', 'User-Agent': ua },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, ...(token ? { _meta: { progressToken: token } } : {}) } }),
  })
  const raw = await res.text()
  const msgs = raw.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6)))
  const result = msgs.find((m) => m.id === 1)?.result
  return { progress: msgs.filter((m) => m.method === 'notifications/progress'), text: result?.content?.map((c) => c.text).join('\n') ?? raw }
}

console.log('— allow-listed client with a progress token —')
let t = Date.now()
let r = await call('generate_image', { prompt: 'a red apple', return_image: false }, { ua: 'Claude-User/1.0', token: 'p1' })
ok('waited past the 3 s cap and got the image', r.text.includes('https://example.com/a.png') && Date.now() - t >= READY_AFTER_MS)
ok('sent progress notifications with the token, increasing', r.progress.length >= 3 && r.progress.every((m) => m.params.progressToken === 'p1') && r.progress.every((m, i, a) => i === 0 || m.params.progress > a[i - 1].params.progress))

console.log('— same client without a token —')
t = Date.now()
r = await call('generate_image', { prompt: 'a red apple', return_image: false }, { ua: 'Claude-User/1.0' })
ok('returns at the cap with STILL RUNNING and the get_task instruction', r.text.includes('STILL RUNNING') && r.text.includes('RIGHT NOW') && Date.now() - t < 6000)
ok('no progress notifications', r.progress.length === 0)

console.log('— token, but a client not on the list (e.g. Codex) —')
t = Date.now()
r = await call('generate_image', { prompt: 'a red apple', return_image: false }, { ua: 'codex-mcp-client/0.1', token: 'p2' })
ok('short wait kept (cap 3 s)', r.text.includes('STILL RUNNING') && Date.now() - t < 6000)
ok('still gets progress while it waits', r.progress.length >= 1)

console.log('— get_balance —')
r = await call('get_balance', {}, { ua: 'x' })
ok('shows balance, the key limit and what the key can spend', r.text.includes('$5.0000 available') && r.text.includes('$7.5000 used of $10.0000') && r.text.includes('can spend $2.5000'))

ok('[wait] log line per wait, no key in logs', logs.join('').includes('[wait] images ua=Claude-User progress=1 long=1') && !logs.join('').includes('sk_test_key'))
srv.kill(); api.close()
console.log(fail ? `\n${fail} FAILED` : '\nwait-progress tests: all passed')
process.exit(fail ? 1 : 0)
