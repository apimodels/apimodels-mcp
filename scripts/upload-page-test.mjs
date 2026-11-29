/**
 * Self-test for upload links opened in a browser (GET /upload/<token>, 2026-11-29).
 * Starts the hosted HTTP server on a local port with fake deps — no network, no cost.
 *
 *   pnpm build && node scripts/upload-page-test.mjs
 */
process.env.APIMODELS_MCP_NO_MAIN = '1'
process.env.MCP_UPLOAD_SECRET = 'selftest-secret-0123456789abcdefghijklmnop'
process.env.MCP_HOST = '127.0.0.1'

import { AsyncLocalStorage } from 'node:async_hooks'
import { serve } from '../dist/http.js'
import { makeUploadToken } from '../dist/upload-token.js'

let bad = 0
const ok = (name, cond, detail = '') => { console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${cond ? '' : '  <- ' + detail}`); if (!cond) bad++ }

const uploads = []
const requestKey = new AsyncLocalStorage()
const port = 18000 + Math.floor(Math.random() * 2000)
await serve({
  buildServer: () => { throw new Error('not used') },
  buildProfile: () => { throw new Error('not used') },
  requestKey,
  apiBaseUrl: 'http://127.0.0.1:1/v1',
  uploadBytes: async (buf, name, type) => { uploads.push({ bytes: buf.length, name, type, key: requestKey.getStore()?.key }); return `https://r2.test/uploads/${name}` },
  guessMime: (name) => (/\.mp3$/i.test(name) ? 'audio/mpeg' : /\.mp4$/i.test(name) ? 'video/mp4' : 'application/octet-stream'),
}, port)
const base = `http://127.0.0.1:${port}`
const good = makeUploadToken('sk_user_key')
const expired = makeUploadToken('sk_user_key', -1000)

console.log('\n— GET opens the upload page —')
let r = await fetch(`${base}/upload/${good}?name=interview.m4a`)
let html = await r.text()
ok('valid link → 200 HTML', r.status === 200 && /text\/html/.test(r.headers.get('content-type') || ''), `${r.status} ${r.headers.get('content-type')}`)
ok('page explains what to do', /Upload your audio or video file/.test(html) && /paste it back into your chat/.test(html))
ok('page states the limits (audio 10 MB, video 50 MB)', /Audio up to 10 MB/.test(html) && /video up to 50 MB/.test(html))
ok('time left shown in minutes (about 15)', /about 15 more minutes/.test(html), html.match(/about \d+ more minutes/)?.[0])
ok('no-store, no-referrer (the token is in the URL)', r.headers.get('cache-control') === 'no-store' && r.headers.get('referrer-policy') === 'no-referrer')
const csp = r.headers.get('content-security-policy') || ''
ok('CSP: only same-origin connections, no framing', /connect-src 'self'/.test(csp) && /frame-ancestors 'none'/.test(csp) && /default-src 'none'/.test(csp), csp)
ok('page loads nothing from other hosts', !/(src|href)=["']?https?:/i.test(html))
ok('the user key never appears in the page', !html.includes('sk_user_key'))
ok('noindex', /noindex/.test(html))
const script = html.match(/<script>([\s\S]*)<\/script>/)?.[1] || ''
let parses = true
try { new Function(script) } catch (e) { parses = String(e) }
ok('inline script parses', script.length > 500 && parses === true, String(parses))
ok('script uploads with PUT to the same link and sets name= from the chosen file', /x\.open\('PUT',u\.pathname\+u\.search\)/.test(script) && /searchParams\.set\('name',file\.name\)/.test(script))
ok('script checks size before uploading', /mb>lim/.test(script))

r = await fetch(`${base}/upload/${good}`, { method: 'HEAD' })
ok('HEAD → 200, empty body', r.status === 200 && (await r.text()) === '')

console.log('\n— bad links —')
for (const [label, tok] of [['expired', expired], ['garbage', 'not-a-token'], ['tampered', good.slice(0, -3) + 'AAA']]) {
  r = await fetch(`${base}/upload/${tok}`)
  html = await r.text()
  ok(`${label} → 403 page saying it expired and how to get a new one`, r.status === 403 && /has expired/.test(html) && /ask for a new one/.test(html), `${r.status}`)
}

console.log('\n— uploading still works the same —')
r = await fetch(`${base}/upload/${good}?name=meeting%20notes.mp3`, { method: 'PUT', body: Buffer.alloc(1234, 1), headers: { 'Content-Type': 'audio/mpeg' } })
let j = await r.json()
ok('PUT → 200 with the public URL', r.status === 200 && j.url === 'https://r2.test/uploads/meeting_notes.mp3', JSON.stringify(j))
ok('uploaded as the key inside the token, name sanitised, type from the browser', uploads.at(-1)?.key === 'sk_user_key' && uploads.at(-1)?.name === 'meeting_notes.mp3' && uploads.at(-1)?.type === 'audio/mpeg' && uploads.at(-1)?.bytes === 1234, JSON.stringify(uploads.at(-1)))
r = await fetch(`${base}/upload/${good}?name=clip.mp4`, { method: 'PUT', body: Buffer.alloc(10, 1), headers: { 'Content-Type': 'application/octet-stream' } })
ok('octet-stream → type guessed from the name', (await r.json()).url && uploads.at(-1)?.type === 'video/mp4', JSON.stringify(uploads.at(-1)))
const n = uploads.length
r = await fetch(`${base}/upload/${expired}?name=a.mp3`, { method: 'PUT', body: Buffer.alloc(10, 1) })
ok('PUT with an expired link → 403, nothing uploaded', r.status === 403 && uploads.length === n)
r = await fetch(`${base}/upload/${good}`, { method: 'DELETE' })
ok('other methods → 405 listing GET, PUT, POST', r.status === 405 && r.headers.get('allow') === 'GET, PUT, POST', `${r.status} ${r.headers.get('allow')}`)

console.log(bad ? `\n${bad} FAILED` : '\nall passed')
process.exit(bad ? 1 : 0)
