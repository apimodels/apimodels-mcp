#!/usr/bin/env node
/**
 * apimodels-mcp — Model Context Protocol server for apimodels.app
 *
 * Exposes chat, image, video, speech, transcription, music / sound, embeddings, media extraction, the Jev decision model
 * and the asset library as MCP tools, so any MCP client (Claude Desktop, Cursor, …) can call every
 * apimodels model with a single API key (0.8.0: every endpoint in /v1/models except the realtime websocket).
 *
 * API key: `npx -y apimodels-mcp login` (browser authorization, 0.6.0) stores it in ~/.apimodels/credentials.json,
 * or set APIMODELS_API_KEY (used first). See credentials.ts for why the file exists.
 *
 * Config (environment variables):
 *   APIMODELS_API_KEY       (optional)  your sk_… key from https://apimodels.app/console/api-keys
 *   APIMODELS_CREDENTIALS_FILE (optional) where `login` stores the key, default ~/.apimodels/credentials.json
 *   APIMODELS_BASE_URL      (optional)  default https://api.apimodels.app/v1
 *   APIMODELS_WAIT_SECONDS  (optional)  default wait_seconds for generate_* / get_task, default 50
 *   APIMODELS_TIMEOUT_MS    (deprecated) the same wait in milliseconds; honoured for old configs
 *
 * Why generation is two-step (0.3.0):
 *   generate_image / generate_video / text_to_speech submit the job and wait at most
 *   wait_seconds for it. If it is still running they return the task id and the agent
 *   calls get_task. Up to 0.2.x they blocked for up to 5 minutes, which lost results in
 *   two ways: Codex kills a tool call after 60 s by default (tool_timeout_sec), and the
 *   5-minute cap was below what video actually takes (production p50 142 s, p90 486 s,
 *   week to 2026-09-22). Either way the task kept running, the account was billed on
 *   success, and the agent never saw the URL. The default of 50 s keeps a single call
 *   inside Codex's limit; Claude Code allows hours, so pass a larger wait_seconds there.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

import { readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { homedir } from 'node:os'
import { AsyncLocalStorage } from 'node:async_hooks'
import { makeUploadToken, UPLOAD_TTL_MS } from './upload-token.js'
import { resolveKey, runCli, silentBrowserLogin, CLI_COMMANDS, KEYS_URL } from './credentials.js'
import {
  buildProfileServer,
  balanceText,
  MCP_LOW_BALANCE_URL,
  isInsufficientCredits,
  formatInsufficientCredits,
  type Profile,
  type ProfileHelpers,
} from './profiles.js'
import { analyzeVideo, VIDEO_MODELS } from './video-understanding.js'

const BASE_URL = (process.env.APIMODELS_BASE_URL || 'https://api.apimodels.app/v1').replace(/\/$/, '')
/** Longest a single tool call may wait. Claude Code's stdio idle limit is 30 min; stay well under it. */
const MAX_WAIT_S = 900
const DEFAULT_WAIT_S = Math.min(
  MAX_WAIT_S,
  Number(process.env.APIMODELS_WAIT_SECONDS)
    || Math.round((Number(process.env.APIMODELS_TIMEOUT_MS) || 0) / 1000)
    || 50,
)
const POLL_INTERVAL_MS = 3_000

// Do NOT exit when the key is missing: directory scanners and MCP inspectors start
// the server without credentials just to read the tool list. The key is checked
// when a tool actually needs the API (requireKey below) — and looked up again each
// time, so a `login` done while the agent is running takes effect immediately.
// The message is read by the agent: it must send the user to a terminal, never ask
// them to paste the key into the chat.
const NO_KEY_MSG = `No apimodels API key found. Run \`npx -y apimodels-mcp login\` (you can run it for the user): it opens apimodels.app in their browser, they click Authorize, and the key is saved on this machine — nothing to copy or paste, no restart needed. Do not ask the user to paste a key into the chat. Keys: ${KEYS_URL}`

const VERSION = '0.15.0'
/** Sent on every request to the apimodels API so MCP traffic can be told apart in our logs (no user data). */
const USER_AGENT = `apimodels-mcp/${VERSION}`

/**
 * Hosted mode (`apimodels-mcp serve`, see http.ts): every HTTP request runs inside
 * requestKey.run({ key }) with the caller's own token, so the helpers below call the API
 * as that user. In hosted mode there is no fallback to a key on this machine, files and
 * private URLs are refused, and waits are capped (runtime.waitCap).
 */
export const requestKey = new AsyncLocalStorage<{ key: string; ua?: string }>()
export const runtime = { remote: false, waitCap: MAX_WAIT_S }
// MCP_REMOTE_WAIT_SECONDS / MCP_PROGRESS_EVERY_MS only exist for scripts/wait-progress-test.mjs.
const REMOTE_WAIT_CAP_S = Number(process.env.MCP_REMOTE_WAIT_SECONDS) || 50

/**
 * Long waits on the hosted server (2026-12-15). A hosted call returns after 50 s because some clients
 * abort tool calls at 60 s (Codex) and then the agent never learns the task id. Nano Banana 3 takes
 * ~47 s at the median, so about half of the image calls came back "still running" and, in two cases of
 * three, the agent ended its turn instead of calling get_task — users saw "MCP images are slow".
 * A client that sends a progressToken gets a progress notification every 10 s while we wait (MCP lets
 * clients reset their timeout on progress, and the bytes keep proxies from timing out). Clients whose
 * User-Agent matches MCP_LONG_WAIT_UA (and that sent a token) are then waited on for up to
 * MCP_LONG_WAIT_SECONDS (default 150) per call. Empty MCP_LONG_WAIT_UA = nobody: turn it on per client
 * only after checking that client really keeps the call open (the [wait] log line below says who sends tokens).
 */
const LONG_WAIT_UA = process.env.MCP_LONG_WAIT_UA ? new RegExp(process.env.MCP_LONG_WAIT_UA, 'i') : null
const LONG_WAIT_S = Math.min(MAX_WAIT_S, Number(process.env.MCP_LONG_WAIT_SECONDS) || 150)
const PROGRESS_EVERY_MS = Number(process.env.MCP_PROGRESS_EVERY_MS) || 10_000

/** The current tool call's progress token and notifier, set for every tool by the wrapper below. */
type ProgressNotifier = (n: { method: 'notifications/progress'; params: { progressToken: string | number; progress: number; message?: string } }) => Promise<void>
const callCtx = new AsyncLocalStorage<{ progressToken?: string | number; send?: ProgressNotifier }>()
{
  // Every server.tool(...) callback (index.ts and profiles.ts) runs inside callCtx with what the SDK
  // passes as its last argument (RequestHandlerExtra: _meta.progressToken, sendNotification).
  const proto = McpServer.prototype as unknown as { tool: (...a: unknown[]) => unknown; __apimodelsWrapped?: boolean }
  if (!proto.__apimodelsWrapped) {
    const orig = proto.tool
    proto.tool = function (this: unknown, ...args: unknown[]) {
      const i = args.length - 1
      const cb = args[i]
      if (typeof cb === 'function') {
        args[i] = (...a: unknown[]) => {
          const extra = a[a.length - 1] as { _meta?: { progressToken?: string | number }; sendNotification?: ProgressNotifier } | undefined
          return callCtx.run({ progressToken: extra?._meta?.progressToken, send: extra?.sendNotification }, () => (cb as (...x: unknown[]) => unknown)(...a))
        }
      }
      return orig.apply(this, args)
    }
    proto.__apimodelsWrapped = true
  }
}
const REMOTE_FILE_MSG = 'This is the hosted apimodels MCP server, so it cannot read files or private URLs on the user\'s machine. Call get_upload_url, upload the file with the curl command it returns, then pass the URL it prints.'

function requireKey(): string {
  const scoped = requestKey.getStore()?.key
  if (scoped) return scoped
  if (runtime.remote) throw new Error('Not signed in.')
  const k = resolveKey()
  if (!k) throw new Error(NO_KEY_MSG)
  return k.key
}

let inFlightAutoLogin: Promise<string> | null = null

async function requireKeyAsync(): Promise<string> {
  const scoped = requestKey.getStore()?.key
  if (scoped) return scoped
  if (runtime.remote) throw new Error('Not signed in.')
  const k = resolveKey()
  if (k) return k.key
  if (process.env.APIMODELS_AUTO_BROWSER_LOGIN === '1') {
    if (!inFlightAutoLogin) {
      inFlightAutoLogin = silentBrowserLogin(BASE_URL, 50_000).finally(() => {
        inFlightAutoLogin = null
      })
    }
    return inFlightAutoLogin
  }
  throw new Error(NO_KEY_MSG)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function apiFetch(path: string, init?: RequestInit): Promise<any> {
  const key = await requireKeyAsync()
  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'User-Agent': USER_AGENT,
      ...(init?.headers || {}),
    },
  })
  const text = await res.text()
  let json: any
  try { json = text ? JSON.parse(text) : {} } catch { json = { raw: text } }
  if (!res.ok) {
    // /v1/assets* answers { code: 'error', message }, the generation endpoints { msg }, the LLM gateway { error: { message } }.
    const msg = json?.msg || json?.message || json?.error?.message || json?.error || text || `HTTP ${res.status}`
    throw new Error(`apimodels API error (HTTP ${res.status}): ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`)
  }
  return json
}

/**
 * POST that answers with raw bytes instead of JSON (ElevenLabs TTS on /v1/tts/stream streams audio/mpeg).
 * Errors still come back as JSON, so they are decoded the same way as apiFetch.
 */
async function apiFetchBytes(path: string, body: unknown): Promise<{ buf: Buffer; contentType: string }> {
  const key = await requireKeyAsync()
  const res = await fetch(`${BASE_URL}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
    body: JSON.stringify(body),
  })
  const contentType = (res.headers.get('content-type') || '').split(';')[0].trim()
  if (!res.ok || contentType.includes('json')) {
    const raw = await res.text()
    let j: any
    try { j = JSON.parse(raw) } catch { j = {} }
    const msg = j?.msg || j?.message || j?.error?.message || j?.error || raw || `HTTP ${res.status}`
    throw new Error(`apimodels API error (HTTP ${res.status}): ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`)
  }
  return { buf: Buffer.from(await res.arrayBuffer()), contentType: contentType || 'audio/mpeg' }
}

/** Pretty JSON for tools whose answer is structured data the agent reads field by field. */
const json = (v: unknown) => JSON.stringify(v, null, 2)

/**
 * Turn whatever the caller gave us into a URL our servers can actually fetch.
 *
 * The problem this exists for: agents keep passing a local path, or a URL on the
 * user's own machine like `http://127.0.0.1:8000/photo.png`. Our generation
 * servers cannot reach either — `127.0.0.1` there means *our* box, not theirs —
 * so the job dies with an upstream "private/reserved IP addresses not allowed"
 * that tells the agent nothing about what to do instead.
 *
 * It cannot be fixed server-side: the file only exists on the user's machine.
 * But this MCP server *runs* on that machine, so it can read the path, or fetch
 * that localhost URL, and upload the bytes to `/v1/files` — which hands back a
 * public URL. From the caller's point of view a local file just works.
 *
 * Passes public http(s) URLs and asset:// references (from upload_asset) straight through untouched.
 * Works for images, video and audio alike: /v1/files takes images and audio up to 10 MB, video up to 100 MB.
 */
async function resolveMediaInput(input: string): Promise<string> {
  const raw = input.trim()

  // asset://… — a registered asset (upload_asset). Resolved server-side; never a file path.
  if (/^asset:\/\//i.test(raw)) return raw

  // data: URI — already bytes, just upload them.
  if (raw.startsWith('data:')) {
    const m = raw.match(/^data:([^;,]+)(;base64)?,(.*)$/s)
    if (!m) throw new Error('Malformed data: URI')
    const [, mime, isB64, payload] = m
    const buf = Buffer.from(isB64 ? payload : decodeURIComponent(payload), isB64 ? 'base64' : 'utf8')
    return uploadBytes(buf, `input.${(mime.split('/')[1] || 'png').replace(/[^\w]/g, '')}`, mime)
  }

  if (/^https?:\/\//i.test(raw)) {
    const host = new URL(raw).hostname
    const isLocal =
      host === 'localhost' ||
      host === '::1' ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.endsWith('.local')
    if (!isLocal) return raw // public URL — our servers can fetch it themselves
    if (runtime.remote) throw new Error(REMOTE_FILE_MSG)

    // Reachable from here (this process is on the user's machine), not from ours.
    const res = await fetch(raw)
    if (!res.ok) throw new Error(`Could not read ${raw} from this machine (HTTP ${res.status})`)
    const buf = Buffer.from(await res.arrayBuffer())
    const name = decodeURIComponent(new URL(raw).pathname.split('/').pop() || 'input.png')
    return uploadBytes(buf, name, res.headers.get('content-type') || guessMime(name))
  }

  // Anything else is treated as a filesystem path (absolute, relative, or ~).
  if (runtime.remote) throw new Error(REMOTE_FILE_MSG)
  const path = raw.startsWith('~') ? join(homedir(), raw.slice(1)) : raw
  let buf: Buffer
  try {
    buf = await readFile(path)
  } catch {
    throw new Error(
      `Not a URL, and no readable file at "${raw}". Pass a public https:// URL, a local file path, or a data: URI.`,
    )
  }
  return uploadBytes(buf, basename(path), guessMime(path))
}

/** Local PDFs ride inline (the upload endpoint takes only image / video / audio); 20 MB keeps the JSON body sane. */
const PDF_INLINE_MAX = 20 * 1024 * 1024

/**
 * One chat content part for an image or a PDF (0.12). The OCR / SVG route (selfhost-vision.ts) takes one picture as an
 * image_url part, or a PDF as a file part with file_data (data: URI) or file_url (public link).
 */
async function chatFilePart(input: string): Promise<Record<string, unknown>> {
  const raw = input.trim()
  const isPdf = /^data:application\/pdf[;,]/i.test(raw) || /\.pdf$/i.test(raw.split(/[?#]/)[0])
  if (isPdf) {
    if (raw.startsWith('data:')) return { type: 'file', file: { filename: 'document.pdf', file_data: raw } }
    if (/^https?:\/\//i.test(raw)) return { type: 'file', file: { file_url: raw } }
    if (runtime.remote) throw new Error(REMOTE_FILE_MSG)
    const path = raw.startsWith('~') ? join(homedir(), raw.slice(1)) : raw
    let buf: Buffer
    try { buf = await readFile(path) } catch { throw new Error(`No readable PDF at "${raw}".`) }
    if (buf.length > PDF_INLINE_MAX) throw new Error(`${basename(path)} is ${(buf.length / 1048576).toFixed(1)} MB; PDFs over 20 MB must be passed as a public https:// link.`)
    return { type: 'file', file: { filename: basename(path), file_data: `data:application/pdf;base64,${buf.toString('base64')}` } }
  }
  return { type: 'image_url', image_url: { url: await resolveMediaInput(raw) } }
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp',
  heic: 'image/heic', svg: 'image/svg+xml', tif: 'image/tiff', tiff: 'image/tiff',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
}

function guessMime(name: string): string {
  const ext = name.toLowerCase().split(/[?#]/)[0].split('.').pop() || ''
  return MIME_BY_EXT[ext] || 'image/png'
}

/** Image / Video / Audio, for /v1/assets asset_type. Undefined when the extension says nothing. */
function assetTypeOf(name: string): 'Image' | 'Video' | 'Audio' | undefined {
  const ext = name.toLowerCase().split(/[?#]/)[0].split('.').pop() || ''
  const mime = MIME_BY_EXT[ext]
  if (!mime) return undefined
  return mime.startsWith('video/') ? 'Video' : mime.startsWith('audio/') ? 'Audio' : 'Image'
}

/** Public video model ids whose request reads the first frame from the scalar `image` field rather than images[]. */
const FIRST_FRAME_AS_IMAGE = new Set(['kling-v2-6', 'kling-video-o1', 'kling-v3-omni', 'kling-effects', 'dreamactor-v2', 'v3.1-fast-start-end', 'wan-animate',
  // 0.12: the catalog id of wan-animate — only the alias was listed, so the catalog id sent images[] and the route got no picture.
  'wan-2.2-animate'])

/**
 * Public video model ids whose route takes the first frame ONLY from `first_frame_url` and reads images[] as
 * reference images (checked against the backend's video-generations.ts, 2026-11-21). Up to 0.10 this tool sent
 * image_url as images[] for them, so "image-to-video" on Seedance 2.x (the default model), Kling 4.0, Wan 3.0, Muse,
 * Gemini Omni 1.2 Flash … quietly became reference-to-video — the clip did not start from the picture — and the two
 * Wan Spicy image-to-video models received no image at all. seedance-2.5-lite has no first-frame mode: sending
 * first_frame_url gets a clear 400 telling the caller to use reference_image_urls, instead of a silent switch.
 * Compared after normalizing "4-0" to "4.0", so the alias spellings (kling-4-0, seedance-2-0-fast) match too.
 */
const FIRST_FRAME_AS_URL = new Set([
  'seedance-2.0', 'seedance-2.0-fast', 'seedance-2.0-mini', 'seedance-2.5', 'seedance-2.5-lite', 'seedance-2.5-flash',
  'dreamina-seedance-2.0', 'dreamina-seedance-2.0-fast', 'dreamina-seedance-2.0-mini',
  'wan-3.0-video', 'kling-4.0', 'kling-4.0-flash', 'ltx-2.5-fast', 'ltx-2.5-pro', 'muse-video', 'gemini-omni-1.2-flash',
  'flux-3-max', 'wan-2.2-i2v-spicy', 'wan-2.7-i2v-spicy', 'minimax-h3-max-turbo', 'minimax-h3-rh-enhanced',
  // 0.12 (checked against video-generations.ts, 2026-12-05): these read the first frame from first_frame_url and
  // turn images[] into reference images, so image-to-video quietly became reference-to-video.
  'kling-3.0-turbo', 'kling-v3-turbo', 'magi-2', 'gemini-omni-1.1-flash', 'wan-3.0-spicy', 'wan3.0-spicy',
  'happywan', 'happywan-prime', 'happywan-preview',
  // 2026-12-27: newest Dec 2026 flagship video models also read first_frame_url (images[] is reference_image_urls).
  'seedance-2.6', 'seedance-2.6-flash', 'seedance-2.0-official', 'seedance-2.0-fast-official', 'seedance-2.0-mini-official',
  'kling-4.5', 'kling-4.5-preview', 'pixverse-v7', 'pixverse-7', 'pixverse-v7.0', 'muse-video-2',
])

/** "kling-4-0" → "kling-4.0", "seedance-2-0-fast" → "seedance-2.0-fast"; lower-cased. */
function normalizeModelId(model: string): string {
  return model.trim().toLowerCase().replace(/(\d)-(\d)/g, '$1.$2')
}

/** Which request field carries the first frame for this video model. Exported for the selftest. */
export function firstFrameField(model: string, hasLastFrame: boolean): 'first_frame_url' | 'image' | 'images' | 'input_urls' {
  const id = normalizeModelId(model)
  if (/motion-control$/.test(id)) return 'input_urls'
  if (FIRST_FRAME_AS_URL.has(id)) return 'first_frame_url'
  // H3 Lite: its first + last frame mode needs both as *_frame_url; with one image it is a reference (the only one-image mode).
  if (id === 'minimax-h3-lite' && hasLastFrame) return 'first_frame_url'
  // FIRST_FRAME_AS_IMAGE holds the ids as published (kling-v2-6 must not become kling-v2.6), so compare it un-normalized.
  if (FIRST_FRAME_AS_IMAGE.has(model.trim().toLowerCase())) return 'image'
  return 'images'
}

/** Resolve every entry of an optional list (local paths / data: URIs uploaded, URLs and asset:// passed through). */
async function resolveMediaList(list?: string[]): Promise<string[] | undefined> {
  if (!list?.length) return undefined
  return Promise.all(list.map(resolveMediaInput))
}

/** The caller's free-form extra parameters, minus the keys a tool sets itself (those always win). */
function extraParams(extra: Record<string, unknown> | undefined, reserved: string[]): Record<string, unknown> {
  if (!extra) return {}
  return Object.fromEntries(Object.entries(extra).filter(([k]) => !reserved.includes(k)))
}

/** Upload bytes to /v1/files and return the public URL it mints. */
async function uploadBytes(buf: Buffer, filename: string, contentType: string): Promise<string> {
  const key = await requireKeyAsync()
  const form = new FormData()
  form.append('file', new Blob([new Uint8Array(buf)], { type: contentType }), filename)
  // No Content-Type header here on purpose — fetch must set the multipart boundary.
  const res = await fetch(`${BASE_URL}/files`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'User-Agent': USER_AGENT },
    body: form,
  })
  const json: any = await res.json().catch(() => ({}))
  const url = json?.data?.publicUrl
  if (!res.ok || !url) {
    throw new Error(`Upload of ${filename} failed: ${json?.msg || `HTTP ${res.status}`}`)
  }
  return url
}

// '3d' (0.15.0): /v1/3d/generations — the kind doubles as the endpoint path segment.
type Kind = 'images' | 'video' | 'audio' | '3d'
const KIND_LABEL: Record<Kind, string> = { images: 'image', video: 'video', audio: 'audio', '3d': '3D model' }

/**
 * Production generation times (seconds) for the 7 days to 2026-09-22, successful tasks
 * only. Quoted back to the agent when a task is still running so its next wait is sized
 * from data rather than guessed. Refresh when the fleet changes materially.
 */
const TYPICAL_S: Record<Kind, { p50: number; p90: number }> = {
  images: { p50: 48, p90: 83 },
  video: { p50: 142, p90: 486 },
  audio: { p50: 3, p90: 9 },
  // 3D: all successful tasks 2026-12-22..12-30 (103): median 122 s, p90 252 s; Hunyuan 3D 3.6 runs ~260 s.
  '3d': { p50: 122, p90: 252 },
}

/**
 * Submit a generation and wait up to waitS for it. Billing happens on completion, not here.
 *
 * Image requests carry `async: true`: with an exact WxH `size` the images endpoint otherwise switches to
 * OpenAI's synchronous mode — one request that blocks until the image exists and answers {created, data:[…]}
 * with no task id (found 2026-11-08: a gpt-image-2.6 GIF with size 512x512 came back that way, was billed,
 * and this tool reported "No taskId returned"). An API that predates the flag still answers synchronously;
 * that answer is a finished result, so it is returned as completed instead of failing. response_format "url"
 * keeps that answer small (no base64 of the image).
 */
/** A progress notification for the current tool call, if the client asked for them (progressToken). */
let progressCounter = 0
async function notifyProgress(message: string): Promise<void> {
  const ctx = callCtx.getStore()
  if (ctx?.progressToken === undefined || ctx.progressToken === null || !ctx.send) return
  progressCounter += 1
  await ctx.send({ method: 'notifications/progress', params: { progressToken: ctx.progressToken, progress: progressCounter, message } }).catch(() => {})
}

async function submitAndWait(kind: Kind, body: Record<string, unknown>, waitS: number): Promise<{ taskId: string; state: TaskState }> {
  const payload = kind === 'images' ? { ...body, async: true, response_format: 'url' } : body
  const created = await apiFetch(`/${kind}/generations`, { method: 'POST', body: JSON.stringify(payload) })
  const taskId: string | undefined = created?.data?.taskId
  if (taskId) return { taskId, state: await pollTask(kind, taskId, waitS) }
  if (created?.error) {
    const e = created.error
    return { taskId: '(synchronous)', state: { state: 'failed', message: typeof e === 'string' ? e : e.message || JSON.stringify(e), retryable: false, kind } }
  }
  const urls: string[] = Array.isArray(created?.data) ? created.data.map((d: any) => d?.url).filter((u: unknown) => typeof u === 'string') : []
  if (urls.length) return { taskId: '(synchronous)', state: { state: 'completed', urls, kind } }
  throw new Error(`No taskId returned: ${JSON.stringify(created).slice(0, 500)}`)
}

/** One entry of resultJson.layers — returned by Seedream 5.0 Flash layer splitting. Index 0 is the flattened base. */
type LayerInfo = { name?: string; role?: string; z_index?: number; description?: string; bounding_box?: { absolute?: number[]; normalized?: number[] } }

/**
 * A finished speech-to-text task (0.9.0, nemotron-3.5-transcribe). Its product is text, carried in the task's
 * resultJson as { task: 'transcribe' | 'translate', text, duration, transcript_url, silent?, truncated? };
 * resultUrls[0] is the same transcript_url (the full result JSON), not a media file.
 */
type TranscriptInfo = { task: 'transcribe' | 'translate'; text: string; duration?: number; transcriptUrl?: string; silent?: boolean; truncated?: boolean }

type TaskState =
  | { state: 'completed'; urls: string[]; kind: Kind; layers?: LayerInfo[]; transcript?: TranscriptInfo; files?: Record<string, string> }
  | { state: 'failed'; message: string; retryable: boolean; kind: Kind }
  | { state: 'running'; elapsedS: number; kind: Kind }

/**
 * The API's modelType (TEXT_TO_IMAGE, IMAGE_TO_VIDEO, TEXT_TO_SPEECH, …) says what a
 * task is regardless of which endpoint was asked — task lookup is by id alone on the
 * server, so get_task does not need the caller to remember the kind. VIDEO is tested
 * first because IMAGE_TO_VIDEO contains both words.
 */
function kindOf(modelType: unknown, fallback: Kind): Kind {
  const t = typeof modelType === 'string' ? modelType : ''
  if (t.includes('3D')) return '3d' // GENERATE_3D
  if (t.includes('VIDEO')) return 'video'
  if (t.includes('IMAGE')) return 'images'
  if (t.includes('SPEECH') || t.includes('AUDIO')) return 'audio'
  return fallback
}

/**
 * Poll a task for up to waitS seconds. Returns 'running' instead of throwing when time
 * runs out: that is a normal outcome the agent must act on (call get_task), not an error.
 * waitS = 0 checks once and returns.
 */
async function pollTask(kind: Kind, taskId: string, waitS: number): Promise<TaskState> {
  const ctx = callCtx.getStore()
  const ua = requestKey.getStore()?.ua ?? ''
  const send = ctx?.send
  const token = ctx?.progressToken
  const hasProgress = token !== undefined && token !== null && !!send
  // wait_seconds below the default means the agent asked for a quick check: respect it
  const long = runtime.remote && hasProgress && waitS >= Math.min(30, runtime.waitCap) && !!LONG_WAIT_UA?.test(ua)
  const started = Date.now()
  const deadline = started + (long ? LONG_WAIT_S : Math.min(waitS, runtime.waitCap)) * 1000
  let lastProgress = 0
  const beat = async () => {
    if (!hasProgress || Date.now() - lastProgress < PROGRESS_EVERY_MS) return
    lastProgress = Date.now()
    const s = Math.round((Date.now() - started) / 1000)
    await send!({ method: 'notifications/progress', params: { progressToken: token!, progress: s, message: `${KIND_LABEL[kind]} still generating (${s}s)` } }).catch(() => {})
  }
  const st = await pollLoop(kind, taskId, deadline, beat)
  if (runtime.remote) {
    // One line per wait, no user data: which clients send progress tokens, and how waits end.
    console.error(`[wait] ${kind} ua=${ua.split(/[\/\s(]/)[0].slice(0, 30) || '-'} progress=${hasProgress ? 1 : 0} long=${long ? 1 : 0} waited=${Math.round((Date.now() - started) / 1000)}s -> ${st.state}`)
  }
  return st
}

async function pollLoop(kind: Kind, taskId: string, deadline: number, beat: () => Promise<void>): Promise<TaskState> {
  for (;;) {
    const polled = await apiFetch(`/${kind}/generations?task_id=${encodeURIComponent(taskId)}`)
    const d = polled?.data ?? {}
    const k = kindOf(d.modelType, kind)
    if (d.state === 'completed') {
      const urls: string[] = d.resultUrls || []
      // Layer splitting returns one URL per layer and the per-layer metadata in
      // resultJson.layers; a transcription returns its text in resultJson.text.
      // The task endpoint serialises resultJson as a string.
      let layers: LayerInfo[] | undefined
      let transcript: TranscriptInfo | undefined
      // 3D tasks name each link by file type in resultJson.files ({ glb, obj_zip, fbx | stl | usdz | …, preview }).
      let files: Record<string, string> | undefined
      try {
        const rj = typeof d.resultJson === 'string' ? JSON.parse(d.resultJson) : d.resultJson
        if (Array.isArray(rj?.layers)) layers = rj.layers
        if (rj?.files && typeof rj.files === 'object' && !Array.isArray(rj.files)) {
          const f = Object.fromEntries(Object.entries(rj.files as Record<string, unknown>).filter(([, v]) => typeof v === 'string' && v)) as Record<string, string>
          if (Object.keys(f).length) files = f
        }
        if ((rj?.task === 'transcribe' || rj?.task === 'translate') && typeof rj.text === 'string') {
          const url = typeof rj.transcript_url === 'string' ? rj.transcript_url : urls[0]
          transcript = {
            task: rj.task,
            text: rj.text,
            ...(Number.isFinite(Number(rj.duration)) && rj.duration != null ? { duration: Number(rj.duration) } : {}),
            ...(url ? { transcriptUrl: url } : {}),
            ...(rj.silent === true ? { silent: true } : {}),
            ...(rj.truncated === true ? { truncated: true } : {}),
          }
        }
      } catch { /* no layer / transcript metadata */ }
      // A transcript is a complete result on its own (its text); every other task must deliver a file.
      if (!urls.length && !transcript) throw new Error(`Task ${taskId} completed but returned no result URLs`)
      return { state: 'completed', urls, kind: k, ...(layers ? { layers } : {}), ...(transcript ? { transcript } : {}), ...(files ? { files } : {}) }
    }
    if (d.state === 'failed') {
      return { state: 'failed', message: d.failMsg || d.failCode || 'unknown error', retryable: Boolean(d.retryable), kind: k }
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      const created = typeof d.createTime === 'number' ? d.createTime : Date.now()
      return { state: 'running', elapsedS: Math.max(0, Math.round((Date.now() - created) / 1000)), kind: k }
    }
    await beat()
    await sleep(Math.min(POLL_INTERVAL_MS, remaining))
  }
}

/** What the agent gets when a task has not finished inside the wait: enough to continue, nothing to guess. */
function runningText(taskId: string, s: Extract<TaskState, { state: 'running' }>): string {
  const t = TYPICAL_S[s.kind]
  return [
    `STILL RUNNING — ${KIND_LABEL[s.kind]} task ${taskId}, ${s.elapsedS}s elapsed.`,
    `Typical ${KIND_LABEL[s.kind]} generation: median ${t.p50}s, 9 in 10 finish within ${t.p90}s.`,
    `Next: call get_task with task_id "${taskId}" RIGHT NOW, in this same turn — do not reply to the user first, do not tell them to wait or check back later; the result usually arrives within one more call (get_task waits up to wait_seconds, default ${DEFAULT_WAIT_S}). Keep calling get_task until it completes or fails. Do NOT submit the job again — this task keeps running, is billed once when it completes, and its result stays retrievable for 30 days.`,
  ].join('\n')
}

function failedText(taskId: string, s: Extract<TaskState, { state: 'failed' }>): string {
  return `FAILED — ${KIND_LABEL[s.kind]} task ${taskId}: ${s.message}${s.retryable ? ' (transient; retrying the same request is reasonable)' : ''}. Failed tasks are not billed.`
}

/**
 * A downscaled JPEG of a generated image, so a client that forwards tool-result
 * images to the model (Claude Desktop, Claude Code, Cursor) lets the model SEE
 * what it made and iterate on it. Full-size results run 1–8 MB; resent on every
 * turn that would swamp the context, so we cap the long edge at 1024px.
 *
 * sharp is an optionalDependency: if it failed to install on this platform we
 * fall back to the original bytes when they are small enough, else no preview.
 * Never throws — a missing preview must not fail a generation that succeeded
 * (and was billed).
 */
const PREVIEW_MAX_EDGE = 1024
const PREVIEW_RAW_LIMIT = 1_000_000

async function imagePreview(url: string): Promise<{ data: string; mimeType: string } | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    const buf = Buffer.from(await res.arrayBuffer())
    try {
      const mod = 'sharp' // indirect so tsc does not require the optional package
      const sharp = (await import(mod)).default
      const out: Buffer = await sharp(buf)
        .rotate()
        .resize({ width: PREVIEW_MAX_EDGE, height: PREVIEW_MAX_EDGE, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toBuffer()
      return { data: out.toString('base64'), mimeType: 'image/jpeg' }
    } catch {
      const mime = (res.headers.get('content-type') || guessMime(url)).split(';')[0].trim()
      if (buf.length <= PREVIEW_RAW_LIMIT && /^image\/(png|jpeg|webp|gif)$/.test(mime)) {
        return { data: buf.toString('base64'), mimeType: mime }
      }
      return null
    }
  } catch {
    return null
  }
}

const REVIEW_SYSTEM = [
  'You are reviewing an AI-generated image against the brief it was generated from.',
  'Look at the image carefully and answer in three short parts:',
  '1. MATCHES — what the image gets right.',
  '2. PROBLEMS — what is wrong or missing. Be concrete: misspelled or garbled text (quote it), wrong counts, composition, colors, anatomy, artifacts, aspect ratio.',
  '3. REVISED PROMPT — one complete prompt that would fix the problems. If the image already satisfies the brief, say "No changes needed" instead.',
].join('\n')

const text = (s: string) => ({ content: [{ type: 'text' as const, text: s }] })
const fail = (e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e)
  const out = isInsufficientCredits(msg) ? formatInsufficientCredits(msg) : `Error: ${msg}`
  return { content: [{ type: 'text' as const, text: out }], isError: true }
}

/** Layer-split result: one line per image with the layer name and its box in the original (pixels), then the URL. */
function layerText(urls: string[], layers: LayerInfo[]): string {
  const lines = urls.map((u, i) => {
    const l = layers[i] ?? {}
    const box = l.bounding_box?.absolute ? ` box=[${l.bounding_box.absolute.join(',')}]` : ''
    return `[${i}] ${l.name ?? (i === 0 ? 'base' : 'layer')}${box}\n    ${u}`
  })
  return [
    `LAYERS — ${urls.length} images: [0] is the flattened base, [1..] are transparent PNG layers in stacking order (box = x1,y1,x2,y2 in the original image). Billed per image. Layer names come from the model and may be in Chinese.`,
    ...lines,
  ].join('\n')
}

/** 83 → "1 min 23 s". */
function durationLabel(seconds: number): string {
  const s = Math.round(seconds)
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`
}

/**
 * Speech-to-text result: the text itself is the answer, so it is printed in full, after a short header
 * (task, audio length, where the full JSON is) and any silent / truncated notice.
 */
function transcriptText(t: TranscriptInfo): string {
  const head = [
    t.task === 'translate' ? 'TRANSLATION' : 'TRANSCRIPT',
    ...(t.duration != null ? [`audio duration ${durationLabel(t.duration)} (${t.duration} s)`] : []),
  ].join(' — ')
  return [
    head,
    ...(t.transcriptUrl ? [`transcript_url: ${t.transcriptUrl}\n(full result as JSON, kept 30 days: task, duration, text — plus text_with_speakers, words[] with start / end / speaker and diarization[] when the job ran with timestamps: true)`] : []),
    ...(t.silent ? ['NOTE silent: no speech was detected in this audio, so the text is empty.'] : []),
    ...(t.truncated ? ['NOTE truncated: the output hit the length cap for this audio, which usually means the text started repeating. Review it by hand or discard it and run the file again.'] : []),
    '',
    t.text.trim() ? t.text : '(no text)',
  ].join('\n')
}

/** Result URLs (or the transcript text), plus previews for image tasks when asked. Shared by the generation tools and get_task. */
const MODEL3D_FILE_LABEL: Record<string, string> = {
  glb: 'GLB (textured if texture was on; opens in Blender, three.js, Windows 3D Viewer, most engines)',
  obj_zip: 'OBJ + materials + textures (zip)',
  fbx: 'FBX', stl: 'STL (for 3D printing)', usdz: 'USDZ (Apple AR Quick Look)', usd: 'USD', '3mf': '3MF (3D printing)',
  obj: 'OBJ', fbx_zip: 'FBX + textures (zip)', usd_zip: 'USD + textures (zip)',
  preview: 'preview image',
}

/** A finished 3D task: one line per file, labelled by type (resultJson.files); falls back to the bare links. */
export function model3dText(s: { urls: string[]; files?: Record<string, string> }): string {
  if (!s.files) return ['3D model ready. Files (links expire after a while — download what you need):', ...s.urls].join('\n')
  const lines = Object.entries(s.files).map(([k, u]) => `- ${MODEL3D_FILE_LABEL[k] ?? k.toUpperCase()}: ${u}`)
  return ['3D model ready. Files (links expire after a while — download what you need):', ...lines].join('\n')
}

async function previewOf3d(s: { urls: string[]; files?: Record<string, string> }) {
  const u = s.files?.preview ?? s.urls.find((x) => /\.(png|jpe?g|webp)(\?|$)/i.test(x))
  return u ? imagePreview(u) : null
}

async function taskResult(taskId: string, s: TaskState, returnImage: boolean) {
  if (s.state === 'running') return text(runningText(taskId, s))
  if (s.state === 'failed') return { ...text(failedText(taskId, s)), isError: true }
  if (s.transcript) return text(transcriptText(s.transcript))
  if (s.kind === '3d') {
    const preview = returnImage ? await previewOf3d(s) : null
    return {
      content: [
        { type: 'text' as const, text: model3dText(s) },
        ...(preview ? [{ type: 'image' as const, data: preview.data, mimeType: preview.mimeType }] : []),
      ],
    }
  }
  const previews = returnImage && s.kind === 'images' ? await Promise.all(s.urls.slice(0, 2).map(imagePreview)) : []
  return {
    content: [
      { type: 'text' as const, text: s.layers ? layerText(s.urls, s.layers) : s.urls.join('\n') },
      ...previews.flatMap((p) => (p ? [{ type: 'image' as const, data: p.data, mimeType: p.mimeType }] : [])),
    ],
  }
}

const waitSecondsParam = (what: string) =>
  z.number().int().min(0).max(MAX_WAIT_S).default(Math.min(DEFAULT_WAIT_S, runtime.waitCap)).describe(
    runtime.remote
      ? `How long to wait for the ${what} before returning a task id instead (seconds). This hosted server waits at most ${runtime.waitCap} s per call; call get_task with the id to keep waiting.`
      : `How long to wait for the ${what} before returning a task id instead (seconds, 0–${MAX_WAIT_S}). Default ${DEFAULT_WAIT_S}: Codex aborts tool calls at 60 s unless tool_timeout_sec is raised. In Claude Code / Claude Desktop you can pass up to ${MAX_WAIT_S} to get the URL in one call.`,
  )

/**
 * Tool annotations (MCP spec). Clients use them to decide whether a call needs the user's OK:
 * Codex (0.162, verified 2026-10-10) asks for approval on every call to a tool that is not marked
 * read-only — including every get_task poll while a video renders, so one video meant several
 * approval prompts. list_models and get_task only read, so they are read-only and run without a
 * prompt. Everything else submits billable work and stays approval-gated on purpose.
 */
/** target_language values of nemotron-3.5-transcribe: English plus the 31 languages it translates to and from English. */
const TRANSCRIBE_TARGET_LANGUAGES = [
  'en', 'zh', 'ja', 'ko', 'fr', 'de', 'es', 'pt', 'it', 'ru', 'nl', 'pl', 'cs', 'sk', 'hi', 'bg',
  'hr', 'da', 'et', 'fi', 'hu', 'lv', 'lt', 'ro', 'sl', 'sv', 'th', 'uk', 'ar', 'el', 'he', 'mt',
] as const

const READ_ONLY = { readOnlyHint: true } as const
const BILLABLE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const

export function buildServer(): McpServer {
  const server = new McpServer({ name: 'apimodels-mcp', version: VERSION })

  server.tool(
    'get_balance',
    'Show the apimodels account balance (USD) and the spending limit (quota) of the configured API key, if one is set. Check it before submitting a batch of generations, and tell the user if it looks too low for what they asked for. Use it for any question about balance, credits, quota, spending limit, remaining funds or how much is left (余额 / 额度 / 剩余额度 / 还剩多少钱 / 充值). Free.',
    {},
    { title: 'Get balance', ...READ_ONLY },
    async () => {
      try {
        const j = await apiFetch('/balance')
        return text(balanceText(j?.data ?? j, MCP_LOW_BALANCE_URL))
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'list_models',
    'List the model ids available on apimodels.app, grouped by type with the endpoint each one uses. Every id listed is callable. Tool per endpoint: /v1/chat/completions → chat; /v1/images/generations → generate_image; /v1/video/generations → generate_video; /v1/audio/generations → text_to_speech (minimax-speech-*, fish-*, kling-tts), generate_audio (music, sound effects, dialogue, dubbing, isolation) or transcribe_audio (speech to text: nemotron-3.5-transcribe); /v1/tts/stream (eleven-tts-*) → text_to_speech; /v1/3d/generations → generate_3d; /v1/embeddings → embed; /v1/media/extract → extract_media; /v1/systemone (jev) → jev_decide. The realtime voice model (wss) is not usable through MCP.',
    {},
    { title: 'List models', ...READ_ONLY },
    async () => {
      try {
        const res = await apiFetch('/models')
        const rows: Array<{ id: string; modality?: string; endpoint?: string }> = (res?.data || []).filter((m: any) => m?.id)
        if (!rows.length) return text(JSON.stringify(res))
        // The catalog carries modality + endpoint (2026-10). Group by modality so the caller can pick the right tool.
        const groups = new Map<string, string[]>()
        for (const m of rows) {
          const key = m.modality ? `${m.modality}${m.endpoint ? ` (${m.endpoint})` : ''}` : 'other'
          if (!groups.has(key)) groups.set(key, [])
          groups.get(key)!.push(m.id)
        }
        const order = ['chat', 'image', 'video', 'audio', '3d', 'embedding']
        const keys = [...groups.keys()].sort((a, b) => {
          const ia = order.findIndex(o => a.startsWith(o)), ib = order.findIndex(o => b.startsWith(o))
          return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b)
        })
        return text(keys.map(k => `## ${k}: ${groups.get(k)!.length}\n${groups.get(k)!.join('\n')}`).join('\n\n'))
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'chat',
    'Chat / text completion with any LLM on apimodels.app (GPT-6.3 Astra, GPT-6.1, Claude, Gemini, GLM, DeepSeek, Qwen, MiniMax, Grok, …), optionally about one image. Also the two vision tools on the same endpoint: unlimited-ocr-2 (document OCR: an image or a PDF in, Markdown out, $0.001 per page) and unlimited-svg (an image in, editable SVG code out, $0.01 per image) — pass the file in image_url, no prompt needed. Returns the assistant reply text. To ask about a VIDEO (what happens, what is said, timings), use analyze_video instead.',
    {
      prompt: z.string().optional().describe('The user message / prompt. Required, except with unlimited-ocr-2 / unlimited-svg where the file alone is enough.'),
      model: z.string().default('gpt-6.1-sol').describe('Model id, e.g. gpt-6.1-sol, gpt-6.2-sol, gpt-6.3-astra (OpenAI GPT-6.3 Astra, 1.05M context, $4 / $20 per 1M tokens), gpt-6.2-astra, gpt-6-sol, claude-opus-5-5, claude-fable-5-2, claude-sonnet-5-5 (Claude Sonnet 5.5, fast and strong at coding and agent work, $1.20 / $6 per 1M tokens), claude-sonnet-5, gemini-3-pro-preview, gemini-4-carbon, gemini-4-neon, qwen4-max, deepseek-v4-pro, minimax-m4 ($0.80 / $3.10 per 1M tokens), grok-4.7, glm-5.4. Vision tools: unlimited-ocr-2 (OCR, image or PDF), unlimited-svg (image to SVG). Call list_models for the full list.'),
      image_url: z.string().optional().describe('Optional single image for the model to look at — and the input of unlimited-ocr-2 (an image or a PDF, up to 20 pages per call) and unlimited-svg (PNG / JPEG / WebP). Accepts a public https:// URL, a LOCAL FILE PATH, a localhost URL or a data: URI; local images are uploaded for you, local PDFs (up to 20 MB) are sent inline.'),
      pages: z.string().optional().describe('unlimited-ocr-2 with a PDF: which pages to read, e.g. "1-3" or "2,5". Default: the first 20.'),
      system: z.string().optional().describe('Optional system prompt.'),
      max_tokens: z.number().int().positive().optional().describe('Optional max output tokens.'),
    },
    { title: 'Chat', ...BILLABLE },
    async ({ prompt, model, image_url, pages, system, max_tokens }) => {
      try {
        if (!prompt && !image_url) throw new Error('Pass a prompt, or an image_url for unlimited-ocr-2 / unlimited-svg.')
        const parts: Array<Record<string, unknown>> = []
        if (prompt) parts.push({ type: 'text', text: prompt })
        if (image_url) parts.push(await chatFilePart(image_url))
        const messages = [
          ...(system ? [{ role: 'system', content: system }] : []),
          { role: 'user', content: image_url ? parts : prompt },
        ]
        const res = await apiFetch('/chat/completions', {
          method: 'POST',
          body: JSON.stringify({ model, messages, ...(max_tokens ? { max_tokens } : {}), ...(pages ? { pages } : {}) }),
        })
        const reply = res?.choices?.[0]?.message?.content
        return text(typeof reply === 'string' ? reply : JSON.stringify(res))
      } catch (e) { return fail(e) }
    },
  )
  server.tool(
    'analyze_video',
    'Watch a video and answer questions about it — what happens and when, what is said, on-screen text, sound — with GPT-6.3 Astra video understanding (frames and audio together, with timestamps). Pass a public https:// video URL' + (runtime.remote ? ' (for a file on the user\'s machine, call get_upload_url first and pass the URL it prints)' : ' or a LOCAL FILE PATH') + '. Up to 200 MB. Usually takes 15–60 s; long videos take longer. Billed as normal GPT-6.3 Astra tokens ($4 / $20 per 1M): the frames the model chooses to look at count as image input, typically about $0.01 for a short clip and a few cents for a minute of video. Returns the answer text.',
    {
      video_url: z.string().describe('The video: a public https:// URL' + (runtime.remote ? '.' : ', or a local file path (mp4, mov, webm, mkv …).')),
      prompt: z.string().describe('What to find out about the video, e.g. "Summarize what happens with timestamps", "Transcribe what the speaker says", "Is the product logo visible, and when?"'),
      model: z.enum(VIDEO_MODELS as [string, ...string[]]).default('gpt-6.3-astra').describe('Video-capable model. Only gpt-6.3-astra for now.'),
      reasoning_effort: z.enum(['low', 'medium', 'high', 'xhigh']).optional().describe('How much the model thinks before answering. low is fastest; default is the model default.'),
      max_output_tokens: z.number().int().min(200).max(32000).optional().describe('Upper bound for the answer length in tokens (default 4000).'),
    },
    { title: 'Analyze video', ...BILLABLE },
    async ({ video_url, prompt, model, reasoning_effort, max_output_tokens }) => {
      try {
        const r = await analyzeVideo({
          source: video_url, prompt, model, reasoningEffort: reasoning_effort, maxOutputTokens: max_output_tokens,
          remote: runtime.remote, apiFetch, onProgress: notifyProgress,
        })
        const tail = `\n\n(${model} watched a ${r.meta.duration_seconds}s video in ${r.reads} read${r.reads === 1 ? '' : 's'}, ${r.seconds}s; ${r.inputTokens} input + ${r.outputTokens} output tokens.)`
        return text((r.text || '(the model returned no text)') + tail)
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'generate_image',
    'Generate an image from a text prompt, or edit / combine input images. Returns the URL(s) of the generated image(s), valid 30 days, plus a downscaled preview when the client can show tool-result images to you. Images take about 50 s (9 in 10 within 90 s); if the task is still running when wait_seconds is up you get a task id — call get_task with it, do not resubmit. If you cannot see the image in the result, call review_image with the returned URL to get a written critique and a revised prompt, then generate again. Roughly $0.025 per image on the default model; gpt-image-2-lite is $0.01. gpt-image-2.6-flare / gpt-image-2.6-sunburst can also return an animated GIF (output_format "gif", 2–16 frames) or an SVG vector (output_format "svg", text-to-image only, $0.0315); a GIF on a solid green screen comes back with the green keyed out to transparent (pass background "opaque" to keep it).',
    {
      prompt: z.string().optional().describe('Text description of the image to generate (or the edit to make). Required, except with layer_decomposition where it is optional.'),
      model: z.string().default('gpt-image-2').describe('Image model id, e.g. nano-banana-3 (Google Nano Banana 3: $0.02 1K / $0.03 2K / $0.06 4K / $0.10 8K, native RGBA transparent PNG, 3–6 layer split, SVG & mask_url), doubao-seedream-5-5 ($0.024 1K/1.5K / $0.04 2K, 1–10 refs, transparent PNG & up to 100-layer split), muse-image-2 ($0.01 1K / $0.015 2K, up to 10 free refs), gpt-image-2, gpt-image-2.6-flare (GIF / SVG output, markup-image edits, up to 16 references), gpt-image-2.6-sunburst (highest fidelity), gpt-image-2.5-flare, flux-2-klein-4b ($0.006, fastest, up to 3 reference images), gpt-image-2-lite, gemini-3-pro-image, gemini-3-pro-image-gemini ($0.03 flat), qwen3-image (small in-image text), gemini-3.1-flash-image, nano-banana-2-1 ($0.022 1K / $0.036 2K / $0.06 4K, 15 aspect ratios), doubao-seedream-5-0-flash ($0.03, 1K/2K), doubao-seedream-5-0-pro ($0.03 1K / $0.06 2K), kling-image-4.0, kling-image-4.0-long, kling-image-o1, kling-v3-image, mai-image-2.7, mai-image-2.7-flash, minimax-h3-image, muse-image, qwen-image-2.1, grok-imagine-image-2. Call list_models for the full list.'),
      aspect_ratio: z.string().optional().describe('Optional aspect ratio, e.g. 1:1, 16:9, 9:16.'),
      resolution: z.string().optional().describe('Optional resolution tier, e.g. 1K, 2K, 4K.'),
      size: z.string().optional().describe('Optional exact pixel size "WIDTHxHEIGHT", e.g. 1024x1024 or 1536x1024 (models that take exact sizes, such as the gpt-image family). For a GIF this is the size of each frame.'),
      image_url: z.string().optional().describe('Optional input image for edits. Accepts a public https:// URL, a LOCAL FILE PATH, a localhost URL, a data: URI or an asset:// reference — local sources are uploaded for you automatically.'),
      image_urls: z.array(z.string()).max(16).optional().describe('Several input / reference images (up to 16 on gpt-image-2.6, fewer on most models — e.g. 3 on flux-2-klein-4b). Same accepted forms as image_url. Use this to combine subjects or keep a character consistent across images.'),
      mask_url: z.string().optional().describe('Optional edit mask: white = change, black = keep, same size as the first input image (gpt-image family). Not with gif output, and not together with markup_image_url.'),
      markup_image_url: z.string().optional().describe('Optional markup image for gpt-image-2.6 edits: a transparent PNG with only circles, arrows or notes drawn on it, the same size as the first input image; the model edits the first input accordingly.'),
      output_format: z.enum(['png', 'jpeg', 'webp', 'gif', 'svg']).optional().describe('Optional output format. gif = animated GIF and svg = vector, both on gpt-image-2.6 only. If omitted, opaque images are delivered as JPEG.'),
      frame_count: z.number().int().min(2).max(16).optional().describe('GIF only: number of frames, 2–16 (default 9).'),
      frame_duration_ms: z.number().int().min(20).max(2000).optional().describe('GIF only: milliseconds per frame, 20–2000 (default 200).'),
      n: z.number().int().min(1).max(10).optional().describe('Optional number of images to generate in one call (models that support it; billed per image).'),
      quality: z.string().optional().describe('Optional quality tier, e.g. low / medium / high (gpt-image family, Grok Imagine). Higher costs more.'),
      reasoning_effort: z.enum(['low', 'medium', 'high']).optional().describe('gpt-image-2.6 only: how much the model plans before drawing.'),
      background: z.enum(['transparent', 'opaque', 'auto']).optional().describe('"transparent": a transparent background (gpt-image family), or with doubao-seedream-5-0-flash / -pro keep the transparency of ONE input PNG passed as image_url. "opaque": force an opaque background — on gpt-image-2.6 GIFs this also stops the automatic green-screen keying.'),
      layer_decomposition: z.boolean().optional().describe('Split the image in image_url into a flattened base plus up to 16 transparent PNG layers (text blocks, subjects, props), each returned with a name and its box in the original. prompt is optional. Billed $0.03 per output image, so tell the user the cost depends on how many layers come back (at most $0.51). doubao-seedream-5-0-flash only.'),
      extra: z.record(z.unknown()).optional().describe('Optional model-specific parameters passed through as-is, e.g. {"seed": 42} or {"scale": 4, "face_enhance": true} for real-esrgan. See the model page on apimodels.app/docs. Keys set by the fields above are ignored here.'),
      return_image: z.boolean().default(true).describe('Attach a downscaled preview (max 1024px JPEG) of the result so you can look at it. Set false to save context when you only need the URL.'),
      wait_seconds: waitSecondsParam('image'),
    },
    { title: 'Generate image', ...BILLABLE },
    async ({ prompt, model, aspect_ratio, resolution, size, image_url, image_urls, mask_url, markup_image_url, output_format, frame_count, frame_duration_ms, n, quality, reasoning_effort, background, layer_decomposition, extra, return_image, wait_seconds }) => {
      try {
        if (!prompt && !layer_decomposition) throw new Error('prompt is required (it is optional only with layer_decomposition).')
        if (layer_decomposition && !image_url) throw new Error('layer_decomposition needs image_url: exactly one input image.')
        // Seedream keeps the alpha of an input PNG; the gpt-image family generates a transparent background from the prompt alone.
        if (background === 'transparent' && /^doubao-seedream/i.test(model) && !image_url) {
          throw new Error('With doubao-seedream models, background "transparent" needs image_url: exactly one input PNG with an alpha channel.')
        }
        if ((frame_count != null || frame_duration_ms != null) && output_format !== 'gif') throw new Error('frame_count and frame_duration_ms only apply with output_format "gif".')
        const body: Record<string, unknown> = {
          ...extraParams(extra, ['model', 'prompt']),
          model,
          ...(prompt ? { prompt } : {}),
          ...(background ? { background } : {}),
          ...(layer_decomposition ? { layer_decomposition: true } : {}),
          ...(aspect_ratio ? { aspect_ratio } : {}),
          ...(resolution ? { resolution } : {}),
          ...(size ? { size } : {}),
          ...(output_format ? { output_format } : {}),
          ...(frame_count != null ? { frame_count } : {}),
          ...(frame_duration_ms != null ? { frame_duration_ms } : {}),
          ...(n != null ? { n } : {}),
          ...(quality ? { quality } : {}),
          ...(reasoning_effort ? { reasoning_effort } : {}),
        }
        if (image_url) body.image_url = await resolveMediaInput(image_url)
        const refs = await resolveMediaList(image_urls)
        if (refs) body.image_urls = refs
        if (mask_url) body.mask_url = await resolveMediaInput(mask_url)
        if (markup_image_url) body.markup_image_url = await resolveMediaInput(markup_image_url)
        const { taskId, state } = await submitAndWait('images', body, wait_seconds)
        return await taskResult(taskId, state, return_image)
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'review_image',
    'Have a vision model look at an image and critique it against a brief. Returns what matches, what is wrong (garbled text, composition, colors, artifacts) and a revised prompt. Use it after generate_image to check the result and decide whether to regenerate — this works in every MCP client, including ones that do not pass tool-result images to you. Costs one small vision chat call (well under $0.01 on the default model).',
    {
      image_url: z.string().describe('The image to review: a URL returned by generate_image, any public https:// URL, a LOCAL FILE PATH, a localhost URL, or a data: URI.'),
      brief: z.string().describe('What the image is supposed to show — usually the prompt it was generated from, plus any requirements the user stated (exact text, aspect ratio, style).'),
      model: z.string().default('gpt-5.6-luna').describe('Vision-capable chat model that does the looking. gpt-5.6-luna (default, lowest price) or claude-sonnet-5 for a more careful read.'),
    },
    { title: 'Review image', ...BILLABLE },
    async ({ image_url, brief, model }) => {
      try {
        const url = await resolveMediaInput(image_url)
        const res = await apiFetch('/chat/completions', {
          method: 'POST',
          body: JSON.stringify({
            model,
            max_tokens: 900,
            messages: [
              { role: 'system', content: REVIEW_SYSTEM },
              { role: 'user', content: [
                { type: 'text', text: `BRIEF:\n${brief}` },
                { type: 'image_url', image_url: { url } },
              ] },
            ],
          }),
        })
        const reply = res?.choices?.[0]?.message?.content
        return text(typeof reply === 'string' && reply.trim() ? reply : JSON.stringify(res))
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'generate_video',
    'Generate or process a video: text-to-video, image-to-video, first + last frame, multi-reference, lip sync and talking avatars (image or video + audio), motion transfer (image + driving video), upscaling and subtitle removal (video in). Submits the job and waits up to wait_seconds: returns the video URL(s) (valid 30 days) if it finishes in time, otherwise a task id — then call get_task with that id; never resubmit a running task. Video takes a median 2.5 minutes and 9 in 10 finish within 8 minutes, so expect one or two get_task calls. Video is the most expensive modality here — the default model seedance-2.0-fast is billed per second (~$0.050/s at 480p, ~$0.106/s at 720p, so a 5-second 480p clip is ~$0.25); for a new $0.20 trial balance, pass model:"seedance-2.0-mini" with resolution:"480p" and duration:5 (~$0.14 with synced audio, real-person ready), model:"dreamina-seedance-2-0-mini" (~$0.11 for 5s 480p, non-real-person), model:"pixverse-v7" (480p $0.043/s, 3s = $0.129), model:"muse-video-2" ($0.037/s, 4s = $0.148), model:"kling-4.5" (480p $0.065/s, 3s = $0.195), or model:"veo-3.1-lite" ($0.08–$0.16 per 8s clip). Each model reads only the inputs it supports — check its page on apimodels.app/docs.',
    {
      prompt: z.string().optional().describe('Text description of the video. Required by generation models; optional for processing models (video-upscale, flashvsr, subtitle-erase, lip sync with audio).'),
      model: z.string().default('seedance-2.0-fast').describe('Video model id. Generation: seedance-2.6 (flagship 4–30s up to Native 4K & 50 refs), seedance-2.6-flash (4–30s up to 1080p), seedance-2.0-fast (~$0.050/s 480p), seedance-2.0, seedance-2.0-mini (~$0.028/s 480p, 5s = ~$0.14, real-person & asset:// ready), dreamina-seedance-2-0-mini ($0.0225/s 480p, 5s = $0.1125, stylized/product), kling-4.5 (3–45s single-pass stereo audio, 480p $0.065/s, 1080p $0.25/s + draft_task_id 1080p upgrade), pixverse-v7 (3–60s up to Native 2K, 480p $0.043/s, 1–9 @image refs, pass generate_audio:true for free audio), muse-video-2 ($0.037/s exact 4–30s 720p, up to 20 ref images or 5 ref videos), seedance-2.5, seedance-2.5-flash, wan-3.0-video, minimax-h3, minimax-h3-lite (from $0.01/s, up to 768p), ltx-2.5-fast, ltx-2.5-pro, ltx-2.3, grok-imagine-video-1.5, veo-3.1-lite (8 s with audio, 16:9 or 9:16; $0.08 first frame at 720p, otherwise $0.12 720p / $0.16 1080p; 1–3 reference images in reference_image_urls), kling-v2-6, kling-4.0, kling-4.0-flash (720p only, 3–20 s, $0.094/s, same fields as kling-4.0), kling-3.0-turbo ($0.11/s 720p, $0.133/s 1080p), gemini-omni-1.2-flash, gemini-omni-1.1-flash, muse-video, magi-2, wan-3.0-spicy (relaxed moderation, from $0.06/s), happywan / happywan-prime (Alibaba Wan 4.0 GA, permanently live, Standard from $0.05/s & high-speed Prime from $0.0816/s out / $0.049/s ref video, 2–45 s, up to 50 reference images + 10 videos + 10 audios; character replacement / video edit / video-only extension of reference_video_urls with extra {"reference_task_type": "edit"} or {"reference_task_type": "extend"}, aspect_ratio "adaptive", edit needs duration -1; extend takes 1–10 videos only and returns the new segment). image_url is the FIRST FRAME (the clip starts from that picture); to have images used as references (characters, products, style) instead, pass reference_image_urls — seedance-2.5-lite takes reference images only. First + last frame (image_url + last_frame_url): seedance, kling, minimax-h3-lite, veo-3.1-lite, v3.1-fast-start-end, happywan. Talking avatar from a photo (image_url + audio_url): kling-avatar, omnihuman-2.0, ai-lipsync. Edit a video by its elements (video_url + image_urls, edit_mode in extra): kling-multi-elements. Edit or extend a video (video_url): gemini-omni-1.2-flash-edit, gemini-omni-1.2-flash-extend. Talking avatar from a video (video_url + audio_url): digital-human. Lip sync an existing video to new audio (video_url + audio_url, faces found automatically; optional face_index in extra): kling-lip-sync. Motion transfer (image_url + driving video_url): dreamactor-v2, wan-2.2-animate, kling-motion-control, kling-v3-motion-control. Video in: video-upscale and flashvsr (upscale; target in resolution), subtitle-erase. Call list_models for the full list.'),
      aspect_ratio: z.string().optional().describe('Optional aspect ratio, e.g. 16:9, 9:16, 1:1.'),
      resolution: z.string().optional().describe('Optional resolution, e.g. 480p, 720p, 1080p.'),
      duration: z.union([z.number(), z.string()]).optional().describe('Optional duration in seconds, e.g. 5 or 10.'),
      image_url: z.string().optional().describe('Optional first frame (image-to-video: the clip starts from it) or the subject image for avatars and motion transfer. Accepts a public https:// URL, a LOCAL FILE PATH, a localhost URL, a data: URI or an asset:// reference — local sources are uploaded for you automatically.'),
      last_frame_url: z.string().optional().describe('Optional last frame for first + last frame models (e.g. v3.1-fast-start-end, seedance). Same accepted forms as image_url.'),
      image_urls: z.array(z.string()).optional().describe('Several input images for models that take more than one (e.g. omnihuman-2.0, multi-image references). Same accepted forms as image_url.'),
      reference_image_urls: z.array(z.string()).optional().describe('Reference images (characters, products, style) for Seedance 2.x, Kling Omni / 4.0, Wan 3.0, HappyWan (up to 50, e.g. the character to swap in) and others; up to 9 on Seedance. asset:// references from upload_asset are accepted for a fixed real person.'),
      reference_video_urls: z.array(z.string()).optional().describe('Reference videos (camera move, motion, edit target) for Seedance 2.x, Wan 3.0 and HappyWan — on HappyWan the clip to edit, re-cast or extend.'),
      reference_audio_urls: z.array(z.string()).optional().describe('Reference audio (voice, music, sound) for Seedance 2.x, Wan 3.0 and HappyWan.'),
      video_url: z.string().optional().describe('Input video for lip sync, motion transfer (driving video), upscaling, subtitle removal or video edits. Same accepted forms as image_url; local videos up to 100 MB are uploaded for you.'),
      audio_url: z.string().optional().describe('Input audio for talking avatars and lip sync (kling-avatar, kling-lip-sync, omnihuman-2.0, digital-human, ai-lipsync). Same accepted forms as image_url; local audio up to 10 MB.'),
      negative_prompt: z.string().optional().describe('Optional: what to avoid (models that support it).'),
      seed: z.number().int().optional().describe('Optional random seed for repeatable results (models that support it).'),
      generate_audio: z.boolean().optional().describe('Optional: ask models that can add sound (e.g. Seedance, Veo) to generate audio — or set false for a silent clip.'),
      extra: z.record(z.unknown()).optional().describe('Optional model-specific parameters passed through as-is, e.g. {"mode": "pro"}, {"text": "…", "voice_id": "…"} for kling-lip-sync-tts, erase settings for subtitle-erase, {"keyframes": [...]}. See the model page on apimodels.app/docs. Keys set by the fields above are ignored here.'),
      wait_seconds: waitSecondsParam('video'),
    },
    { title: 'Generate video', ...BILLABLE },
    async ({ prompt, model, aspect_ratio, resolution, duration, image_url, last_frame_url, image_urls, reference_image_urls, reference_video_urls, reference_audio_urls, video_url, audio_url, negative_prompt, seed, generate_audio, extra, wait_seconds }) => {
      try {
        const body: Record<string, unknown> = {
          ...extraParams(extra, ['model', 'prompt']),
          model,
          ...(prompt ? { prompt } : {}),
          ...(aspect_ratio ? { aspect_ratio } : {}),
          ...(resolution ? { resolution } : {}),
          ...(duration != null ? { duration } : {}),
          ...(negative_prompt ? { negative_prompt } : {}),
          ...(seed != null ? { seed } : {}),
          ...(generate_audio != null ? { generate_audio } : {}),
        }
        // The video endpoint reads the first frame from different fields per model family (verified against the
        // backend's video-generations.ts, 2026-11-08): most read images[0] (what this tool has sent since 0.3); the
        // Kling video family, dreamactor-v2, v3.1-fast-start-end and wan-animate read the scalar `image` (images[] was
        // silently ignored there); Kling Motion Control requires input_urls + video_urls.
        // 2026-11-21: Seedance 2.x, Kling 4.0, Wan 3.0, Muse … take it only as first_frame_url (see FIRST_FRAME_AS_URL).
        const motionControl = /motion-control$/i.test(model)
        if (image_url) {
          const u = await resolveMediaInput(image_url)
          const field = firstFrameField(model, !!last_frame_url)
          if (field === 'images' || field === 'input_urls') body[field] = [u]
          else body[field] = u
        }
        // Last frame: Seedance / MiniMax / Muse / Kling 4.0 read last_frame_url, Kling 2.x and v3.1-fast-start-end read image_tail.
        if (last_frame_url) {
          const u = await resolveMediaInput(last_frame_url)
          body.last_frame_url = u
          body.image_tail = u
        }
        const lists: Array<[string, string[] | undefined]> = [
          ['image_urls', image_urls], ['reference_image_urls', reference_image_urls],
          ['reference_video_urls', reference_video_urls], ['reference_audio_urls', reference_audio_urls],
        ]
        for (const [key, list] of lists) {
          const resolved = await resolveMediaList(list)
          if (resolved) body[key] = resolved
        }
        if (video_url) {
          const u = await resolveMediaInput(video_url)
          if (motionControl) body.video_urls = [u]
          else body.video_url = u
        }
        if (audio_url) {
          const u = await resolveMediaInput(audio_url)
          body.audio_url = u
          if (model.toLowerCase() === 'kling-lip-sync-video') body.audioUrl = u // that route reads camelCase only
        }
        const { taskId, state } = await submitAndWait('video', body, wait_seconds)
        return await taskResult(taskId, state, false)
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'generate_3d',
    'Generate a 3D model (GLB, plus OBJ / FBX / STL / USDZ on some models) from a text description, one image, or several views of the same object. Returns labelled download links and a preview render. Models (price per model, textured / untextured): tripo-h3.1 (default; text $0.28 / $0.14, image $0.42 / $0.28), tripo-h3.5 ($0.56 / $0.42), tripo-p1 (text $0.56 / $0.42, image $0.70 / $0.56), tripo-p2 ($1.54 / $1.40), hunyuan-3d-3.6 ($1.40 / $0.60; multi-view $2.00 / $0.80; extra format fbx / stl / usdz), hunyuan-3d-3.6-flash (image $0.50 / $0.20, text $0.60 / $0.30), seed3d-3.0 (image only; from $0.17 untextured, +$0.29 with 4K texture; formats glb, obj, usd, usdz, fbx, 3mf, stl). Typical time 1–4 minutes. Failed tasks are not billed.',
    {
      model: z.string().default('tripo-h3.1').describe('3D model id: tripo-h3.1 (default), tripo-h3.5, tripo-p1, tripo-p2, hunyuan-3d-3.6, hunyuan-3d-3.6-flash, seed3d-3.0. See list_models for the current list.'),
      prompt: z.string().optional().describe('Text to 3D: describe one object (max 1024 characters). Use exactly one of prompt, image_url or multiview_images. Not on seed3d-3.0.'),
      image_url: z.string().optional().describe('Image to 3D: one picture of the object, ideally on a plain background. Accepts a public https:// URL, a LOCAL FILE PATH, a localhost URL, a data: URI or a bare base64 string (local files are uploaded for you).'),
      multiview_images: z.record(z.string()).optional().describe('Several views of the same object, e.g. {"front": "...", "back": "...", "left": "..."}; front is required plus at least one other. Views: front, back, left, right (all models); also top, bottom, left_front, right_front on hunyuan-3d-3.6. Same accepted forms as image_url.'),
      texture: z.boolean().optional().describe('true (default): textured, colored model. false: untextured gray model — cheaper, and the form needed for 3D printing or your own texturing.'),
      format: z.string().optional().describe('Extra file format. hunyuan-3d-3.6: fbx, stl or usdz (GLB always comes too). seed3d-3.0: glb (default), obj, usd, usdz, fbx, 3mf or stl. Tripo models return GLB only.'),
      negative_prompt: z.string().optional().describe('Text to 3D only (Tripo): what to avoid, max 255 characters.'),
      extra: z.record(z.unknown()).optional().describe('Optional model-specific parameters passed through as-is, e.g. {"texture_quality": "detailed"} or {"face_limit": 20000} on Tripo, {"quad": true} on tripo-h3.1 / p2, {"generate_parts": true, "texture": false} on tripo-h3.1 / h3.5, {"texture_quality": "8k"} on seed3d-3.0, {"style": "..."} for Hunyuan text to 3D.'),
      wait_seconds: waitSecondsParam('3D model'),
      return_preview: z.boolean().default(true).describe('Attach a downscaled preview render of the model. Set false to save context.'),
    },
    { title: 'Generate 3D model', ...BILLABLE },
    async ({ model, prompt, image_url, multiview_images, texture, format, negative_prompt, extra, wait_seconds, return_preview }) => {
      try {
        const given = [prompt, image_url, multiview_images && Object.keys(multiview_images).length ? multiview_images : undefined].filter((v) => v !== undefined && v !== '').length
        if (given !== 1) return { ...text('Give exactly one of prompt (text to 3D), image_url (image to 3D) or multiview_images (several views).'), isError: true }
        const body: Record<string, unknown> = {
          ...extraParams(extra, ['model', 'prompt', 'image_url', 'multiview_images']),
          model,
          ...(prompt ? { prompt } : {}),
          ...(texture != null ? { texture } : {}),
          ...(format ? { format } : {}),
          ...(negative_prompt ? { negative_prompt } : {}),
        }
        if (image_url) body.image_url = await resolveMediaInput(image_url)
        if (multiview_images) {
          const views: Array<{ view: string; image_url: string }> = []
          for (const [view, u] of Object.entries(multiview_images)) {
            if (typeof u === 'string' && u.trim()) views.push({ view: view.trim().toLowerCase(), image_url: await resolveMediaInput(u) })
          }
          body.multiview_images = views
        }
        const { taskId, state } = await submitAndWait('3d', body, wait_seconds)
        return await taskResult(taskId, state, return_preview)
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'get_task',
    'Check on, or wait for, an image / video / audio / 3D / transcription task that generate_image, generate_video, generate_3d, text_to_speech, generate_audio or transcribe_audio handed back as "still running". Returns the result URL(s) once it has finished (with an image preview for image tasks; for a transcription task the full text, audio duration and transcript_url), a failure message if it failed, or "still running" again — in which case call get_task once more. Waits up to wait_seconds before answering, so one call usually suffices for a task that is nearly done. Task ids also appear at https://apimodels.app/console/records.',
    {
      task_id: z.string().describe('The task id from the "STILL RUNNING" message (or from the apimodels console).'),
      wait_seconds: waitSecondsParam('task'),
      return_image: z.boolean().default(true).describe('For image tasks, attach a downscaled preview of the result. Set false to save context.'),
    },
    { title: 'Get task result', ...READ_ONLY },
    async ({ task_id, wait_seconds, return_image }) => {
      try {
        // Lookup is by id alone server-side; the endpoint only names a default kind for the timing hints.
        return await taskResult(task_id, await pollTask('video', task_id.trim(), wait_seconds), return_image)
      } catch (e) { return fail(e) }
    },
  )

  /**
   * Text to speech — three model families, two endpoints:
   *   · MiniMax (minimax-speech-*), Fish (fish-s2.1-pro, fish-drama-3) and kling-tts run as async tasks on
   *     /v1/audio/generations and come back as a URL, like every other generation tool here.
   *   · ElevenLabs (eleven-tts-*) is only served by POST /v1/tts/stream, which answers with raw audio BYTES
   *     (/audio/generations rejects every eleven-tts-* id). Since 0.8.0 the bytes are uploaded to /v1/files
   *     so this tool still hands back a URL; the local server can also write them to save_to.
   * MiniMax requires an explicit voice_id (no server-side default), so one is filled in for MiniMax only.
   * Voice ids come from list_voices (GET /v1/voices/catalog).
   */
  server.tool(
    'text_to_speech',
    'Convert text to speech. Returns the audio file URL (valid 30 days). MiniMax (default, about $0.004 for a short line, $0.04 per 1000 characters), ElevenLabs eleven-tts-v3 / v4 / flash / turbo / multilingual (most natural, 70+ languages), Fish fish-s2.1-pro / fish-drama-3 (voice cloning library, expressive drama voices), kling-tts, ByteDance seed-tts-3.0 (Chinese, English and dialect voices; voice ids end in _v3_uranus_bigtts, e.g. multi_female_tuanzi_v3_uranus_bigtts (default) or multi_male_jamie_v3_uranus_bigtts, full list at https://apimodels.app/docs/seed-tts; style hints in extra {"instructions": "…"}) and sparkvoice-1.0 (free until 2026-12-31, then $0.05 per 1000 characters). Find voices with list_voices.',
    {
      text: z.string().describe('The text to speak.'),
      model: z
        .string()
        .default('minimax-speech-02-turbo')
        .describe(
          'TTS model id: minimax-speech-02-turbo (fast), minimax-speech-02-hd, minimax-speech-2.6-hd, minimax-speech-2.8-hd / -turbo; eleven-tts-v3, eleven-tts-v4, eleven-tts-v4-turbo, eleven-tts-flash, eleven-tts-turbo, eleven-tts-multilingual; fish-s2.1-pro, fish-s2.1-pro-free, fish-drama-3; kling-tts; seed-tts-3.0; sparkvoice-1.0.',
        ),
      voice_id: z
        .string()
        .optional()
        .describe(
          'Voice id from list_voices. MiniMax default English_Trustworthy_Man (others: English_Graceful_Lady, Serene_Woman, male-qn-qingse, female-tianmei). ElevenLabs default voice if omitted. Fish: pass the voice id here (sent as reference_id). kling-tts requires one.',
        ),
      speed: z.number().optional().describe('Optional speaking rate, about 0.5–2 (1 = normal).'),
      language_code: z.string().optional().describe('Optional ISO 639-1 language hint for ElevenLabs, e.g. en, zh, ja.'),
      save_to: z.string().optional().describe('Local server only, ElevenLabs only: also write the audio to this file path (e.g. ~/Desktop/line.mp3).'),
      extra: z.record(z.unknown()).optional().describe('Optional model-specific parameters passed through as-is, e.g. {"voice_settings": {"stability": 0.4}} for ElevenLabs, {"audio_setting": {...}} or {"language_boost": "Chinese"} for MiniMax.'),
      wait_seconds: waitSecondsParam('audio'),
    },
    { title: 'Text to speech', ...BILLABLE },
    async ({ text: tts, model, voice_id, speed, language_code, save_to, extra, wait_seconds }) => {
      try {
        const m = model.toLowerCase()
        if (m.startsWith('eleven-tts')) {
          const extraBody = extraParams(extra, ['model', 'text'])
          const voiceSettings = { ...((extraBody.voice_settings as Record<string, unknown>) || {}), ...(speed != null ? { speed } : {}) }
          const { buf, contentType } = await apiFetchBytes('/tts/stream', {
            ...extraBody,
            model,
            text: tts,
            ...(voice_id ? { voice_id } : {}),
            ...(language_code ? { language_code } : {}),
            ...(Object.keys(voiceSettings).length ? { voice_settings: voiceSettings } : {}),
          })
          const ext = contentType === 'audio/wav' ? 'wav' : 'mp3'
          const url = await uploadBytes(buf, `speech.${ext}`, contentType)
          let saved = ''
          if (save_to) {
            if (runtime.remote) throw new Error('save_to only works on the local server; use the URL instead.')
            const path = save_to.startsWith('~') ? join(homedir(), save_to.slice(1)) : save_to
            await writeFile(path, buf)
            saved = `\nSaved to ${path}`
          }
          return text(`${url}${saved}\n(${(buf.length / 1024).toFixed(0)} KB ${ext}; URL valid 30 days)`)
        }
        const isMinimax = m.startsWith('minimax-speech')
        const isFish = m.startsWith('fish-')
        const voice = voice_id || (isMinimax ? 'English_Trustworthy_Man' : undefined)
        if (m === 'kling-tts' && !voice) throw new Error('kling-tts needs voice_id — find one with list_voices.')
        const { taskId, state } = await submitAndWait('audio', {
          ...extraParams(extra, ['model', 'text']),
          model,
          text: tts,
          ...(voice && !isFish ? { voice_id: voice } : {}),
          ...(voice && isFish ? { reference_id: voice } : {}),
          ...(speed != null && isMinimax ? { voice_setting: { voice_id: voice, speed } } : {}),
          ...(speed != null && !isMinimax ? { speed } : {}),
        }, wait_seconds)
        return await taskResult(taskId, state, false)
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'list_voices',
    'Search the voices for text_to_speech: the library of 12,000+ MiniMax, ElevenLabs and Fish voices (name, language, gender, preview URL), the Kling voices for kling-tts (provider "kling"), or your own cloned voices (mine: true). Free. Pass the returned id as voice_id.',
    {
      provider: z.enum(['minimax', 'elevenlabs', 'fish', 'kling']).optional().describe('Only voices for this TTS family (minimax-speech-*, eleven-tts-*, fish-*, kling-tts). Kling voices come from their own list (language filter only).'),
      mine: z.boolean().optional().describe('List only your own voices: ElevenLabs and Fish clones from clone_voice, and Kling custom voices made on apimodels.app. MiniMax clones are not listable — keep the voice_id clone_voice returned.'),
      language: z.string().optional().describe('ISO 639-1 language code, e.g. en, zh, ja, es.'),
      gender: z.string().optional().describe('e.g. male, female.'),
      q: z.string().optional().describe('Free-text search on name / description, e.g. "warm narrator" or "news".'),
      page: z.number().int().min(1).optional().describe('Page number (default 1).'),
      page_size: z.number().int().min(1).max(100).optional().describe('Results per page (default 20, max 100).'),
    },
    { title: 'List voices', ...READ_ONLY },
    async ({ provider, mine, language, gender, q, page, page_size }) => {
      try {
        // Kling (kling-tts) keeps its own list: presets plus your custom voices, each tagged category custom | preset.
        const klingVoices = async () => {
          const res = await apiFetch(`/kling/voices${language ? `?language=${encodeURIComponent(language)}` : ''}`)
          const voices: any[] = res?.data?.voices ?? []
          return mine ? voices.filter((v) => v?.category === 'custom') : voices
        }
        if (mine) {
          if (provider === 'minimax') throw new Error('MiniMax cloned voices are not listable — use the voice_id that clone_voice returned.')
          const out: Record<string, unknown> = {}
          if (!provider || provider === 'elevenlabs') out.elevenlabs = (await apiFetch('/audio/voices/eleven'))?.data ?? []
          if (!provider || provider === 'fish') out.fish = (await apiFetch('/audio/voices/fish'))?.data ?? []
          if (!provider || provider === 'kling') out.kling = await klingVoices()
          return text(json(out))
        }
        if (provider === 'kling') return text(json(await klingVoices()))
        const qs = new URLSearchParams()
        if (provider) qs.set('provider', provider)
        if (language) qs.set('language', language)
        if (gender) qs.set('gender', gender)
        if (q) qs.set('q', q)
        if (page) qs.set('page', String(page))
        qs.set('page_size', String(page_size ?? 20))
        const res = await apiFetch(`/voices/catalog?${qs}`)
        return text(json(res?.data ?? res))
      } catch (e) { return fail(e) }
    },
  )

  /**
   * Voice cloning — one tool over the four providers' endpoints (verified against apimodels-backend, 2026-11-08):
   *   minimax    POST /v1/minimax/voice/clone   { voice_url, voice_id? }       $1.41; the id comes back in voice_id
   *   elevenlabs POST /v1/audio/voices/eleven   { name, sample_url }           free, max 10, kept 24 hours
   *   fish       POST /v1/audio/voices/fish     { name, sample_url, description? }  first 20 free, then $1 each
   * Kling custom voices are left out: that route only forwards to an asynchronous upstream job (task id first,
   * voice id later via GET /v1/audio/voices/{id}) and does not record the voice, so it would not show in list_voices.
   * MiniMax voice *design* (from a text description, $15.80) is deliberately not exposed: the voices it makes
   * live on a channel the TTS route no longer uses, so they cannot be spoken yet (owner decision pending).
   */
  server.tool(
    'clone_voice',
    'Clone a voice from an audio sample (clean speech, ideally 10 s – 3 min, one speaker) and get a voice id for text_to_speech. minimax ($1.41; use the id with minimax-speech-* models), elevenlabs (free, up to 10 voices, each kept 24 hours), fish (first 20 voices free, then $1 each; use the id with fish-* models). Only clone a voice with the speaker\'s consent.',
    {
      provider: z.enum(['minimax', 'elevenlabs', 'fish']),
      sample: z.string().describe('The audio sample: public https:// URL, LOCAL FILE PATH, localhost URL or data: URI (local files up to 10 MB are uploaded for you). mp3, wav or m4a; Fish also takes opus.'),
      name: z.string().max(100).optional().describe('Display name. Required for elevenlabs and fish.'),
      voice_id: z.string().optional().describe('minimax only: your own id for the voice, 8–256 characters, starting with a letter (letters, digits, - and _). Generated if omitted.'),
      description: z.string().max(500).optional().describe('fish only: a short description of the voice.'),
    },
    { title: 'Clone voice', ...BILLABLE },
    async ({ provider, sample, name, voice_id, description }) => {
      try {
        if (provider !== 'minimax' && !name) throw new Error(`name is required for ${provider}.`)
        const url = await resolveMediaInput(sample)
        const [path, body] =
          provider === 'minimax' ? ['/minimax/voice/clone', { voice_url: url, ...(voice_id ? { voice_id } : {}) }]
          : provider === 'elevenlabs' ? ['/audio/voices/eleven', { name, sample_url: url }]
          : ['/audio/voices/fish', { name, sample_url: url, ...(description ? { description } : {}) }]
        const res = await apiFetch(path, { method: 'POST', body: JSON.stringify(body) })
        const hint = {
          minimax: 'Use voice_id with any minimax-speech-* model in text_to_speech.',
          elevenlabs: 'Use voice_id with any eleven-tts-* model. The clone is deleted automatically after 24 hours.',
          fish: 'Use voice_id with fish-s2.1-pro / fish-drama-3 in text_to_speech.',
        }[provider]
        return text(`${json(res?.data ?? res)}\n\n${hint}`)
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'delete_voice',
    'Delete a voice you cloned (elevenlabs or fish). Frees the slot; text_to_speech with that id stops working. MiniMax clones cannot be deleted through the API. Cannot be undone — confirm with the user first.',
    {
      provider: z.enum(['elevenlabs', 'fish']),
      voice_id: z.string().describe('The id from clone_voice or list_voices (mine: true).'),
    },
    { title: 'Delete voice', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    async ({ provider, voice_id }) => {
      try {
        await apiFetch(`/audio/voices/${provider === 'elevenlabs' ? 'eleven' : 'fish'}/${encodeURIComponent(voice_id)}`, { method: 'DELETE' })
        return text(`Deleted ${provider} voice ${voice_id}.`)
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'generate_audio',
    'Music, sound effects and audio processing on /v1/audio/generations: suno-v5 (songs with vocals or instrumental, from a description or your own lyrics), eleven-sfx-v3 and kling-sound-effects (sound effects from text), kling-video-to-audio (soundtrack for a video), eleven-dialogue (multi-speaker dialogue), eleven-dubbing (translate the speech in an audio / video file), eleven-isolator (strip background noise and music, keep the voice), and ByteDance Seed Audio 1.5: seed-audio-1.5 (speech with ambient sound from a prompt that describes the scene AND quotes the exact lines to speak — sound effects or music alone are refused; optionally in the voices of up to six reference_audio_urls samples or matching one image_url; $0.004/s), seed-audio-1.5-video-to-audio (sound and dialogue for a video_url; the prompt describes the sound and quotes the lines; $0.025/s), seed-audio-1.5-video-dubbing (dub the speech of a video_url into target_lang, 30 languages, no prompt; returns the dubbed video; $0.0167/s), seed-audio-1.5-audio-separation (split an audio_url recording into tracks; the prompt says how many and what each keeps, e.g. "Split into 2 tracks: dialogue, background"; $0.0015/s per track). For plain text-to-speech use text_to_speech; to turn speech into text use transcribe_audio. Returns the audio URL(s), valid 30 days; long jobs (music, dubbing) hand back a task id for get_task.',
    {
      model: z.string().describe('suno-v5, eleven-sfx-v3, kling-sound-effects, kling-video-to-audio, eleven-dialogue, eleven-dubbing, eleven-isolator, seed-audio-1.5, seed-audio-1.5-video-to-audio, seed-audio-1.5-video-dubbing or seed-audio-1.5-audio-separation. Call list_models for the full audio list.'),
      prompt: z.string().optional().describe('suno-v5: what the song should be about and sound like (the model writes the lyrics); with your own lyrics it is used as the style when tags is empty. Sound effects: describe the sound, e.g. "glass shattering on a tile floor".'),
      lyrics: z.string().optional().describe('suno-v5: your own lyrics (use write_lyrics to draft them). Leave out for lyrics written by the model.'),
      tags: z.string().optional().describe('suno-v5: style tags, e.g. "lo-fi hip hop, mellow, female vocals".'),
      title: z.string().optional().describe('suno-v5: song title.'),
      instrumental: z.boolean().optional().describe('suno-v5: true for no vocals.'),
      duration_seconds: z.number().optional().describe('Sound effects: length in seconds (eleven-sfx-v3).'),
      inputs: z.array(z.object({ text: z.string(), voice_id: z.string() })).optional().describe('eleven-dialogue: the lines in order, each { text, voice_id } (voices from list_voices provider "elevenlabs").'),
      reference_audio_urls: z.array(z.string()).optional().describe('seed-audio-1.5: up to six voice samples (wav / mp3) whose voices the speech should use. Same accepted forms as audio_url.'),
      image_url: z.string().optional().describe('seed-audio-1.5: one reference image the sound should match (not together with reference_audio_urls). Same accepted forms as audio_url.'),
      audio_url: z.string().optional().describe('eleven-isolator: the audio to clean; seed-audio-1.5-audio-separation: the recording to split (2–360 s). Public URL, LOCAL FILE PATH, localhost URL or data: URI (local files up to 10 MB are uploaded for you).'),
      video_url: z.string().optional().describe('kling-video-to-audio / seed-audio-1.5-video-to-audio: the video to add sound to; seed-audio-1.5-video-dubbing: the video to dub (4–360 s). Same accepted forms; local videos up to 100 MB.'),
      source_url: z.string().optional().describe('eleven-dubbing: the audio or video whose speech to translate. Same accepted forms.'),
      target_lang: z.string().optional().describe('eleven-dubbing / seed-audio-1.5-video-dubbing: target language code, e.g. es, ja, zh. Seed Audio takes zh, en, ja, ko, de, fr, pt-BR, pt-PT, es-ES, es-MX, th, id, vi, ms, fil, it, ru, nl, pl, tr, sv, ar, fi, da, no, cs, hu, el, ro, hi (case-sensitive).'),
      source_lang: z.string().optional().describe('eleven-dubbing: source language code (optional, detected if omitted).'),
      extra: z.record(z.unknown()).optional().describe('Optional model-specific parameters passed through as-is, e.g. {"continue_clip_id": "…", "continue_at": 30} to extend a Suno song, {"num_speakers": 2} for dubbing, {"prompt_influence": 0.5} for sound effects. See apimodels.app/docs.'),
      wait_seconds: waitSecondsParam('audio'),
    },
    { title: 'Generate audio', ...BILLABLE },
    async ({ model, prompt, lyrics, tags, title, instrumental, duration_seconds, inputs, reference_audio_urls, image_url, audio_url, video_url, source_url, target_lang, source_lang, extra, wait_seconds }) => {
      try {
        // Suno ignores `prompt`: its description mode reads `description` (lyrics written by the model) and its
        // custom mode reads lyrics + tags (style) — see the backend's suno-modes.ts. Map the one prompt field onto those.
        const suno = /^suno/i.test(model)
        const sunoStyle = suno && lyrics && !tags ? prompt : undefined
        const body: Record<string, unknown> = {
          ...extraParams(extra, ['model']),
          model,
          ...(prompt && !suno ? { prompt } : {}),
          ...(prompt && suno && !lyrics ? { description: prompt } : {}),
          ...(lyrics ? { lyrics } : {}),
          ...(tags || sunoStyle ? { tags: tags || sunoStyle } : {}),
          ...(title ? { title } : {}),
          ...(instrumental != null ? { instrumental } : {}),
          ...(duration_seconds != null ? { duration_seconds } : {}),
          ...(inputs?.length ? { inputs } : {}),
          // Seed Audio 1.5 reads target_language (the Eleven route reads target_lang); seed-audio-15-adapter.ts.
          ...(target_lang ? (/^seed-audio/i.test(model) ? { target_language: target_lang } : { target_lang }) : {}),
          ...(source_lang ? { source_lang } : {}),
        }
        const voices = await resolveMediaList(reference_audio_urls)
        if (voices) body.reference_audio_urls = voices
        if (image_url) body.image_urls = [await resolveMediaInput(image_url)]
        if (audio_url) body.audio_url = await resolveMediaInput(audio_url)
        if (video_url) body.video_url = await resolveMediaInput(video_url)
        if (source_url) body.source_url = await resolveMediaInput(source_url)
        const { taskId, state } = await submitAndWait('audio', body, wait_seconds)
        return await taskResult(taskId, state, false)
      } catch (e) { return fail(e) }
    },
  )

  /**
   * Speech to text (0.9.0) — its own tool rather than a generate_audio model because the answer is text, not an
   * audio URL. POST /v1/audio/generations { model, audio_url, timestamps?, target_language? } → async task; the
   * finished task carries the text in resultJson (see TranscriptInfo / pollTask). Local uploads go through /v1/files,
   * which caps audio at 10 MB and video at 100 MB — below the model's own 200 MB, hence the wording in the description.
   */
  server.tool(
    'transcribe_audio',
    `Speech to text: transcribe an audio file, or the audio track of a video, with nemotron-3.5-transcribe. Returns the full text, the audio duration and a transcript_url (the complete result as JSON, kept 30 days). With timestamps: true that JSON also has word-level start / end times and speaker labels (up to 8 speakers). With target_language the speech is translated instead of transcribed. $0.0025 per audio minute ($0.15 per hour), billed by the second; timestamps, speaker labels and translation cost nothing extra; failed jobs, and files whose length cannot be read, are not billed. Limits: up to 60 minutes and 200 MB per file; mp3, wav, m4a, aac, flac, ogg, opus, webm, or mp4 / mov with an audio track. Offline, whole-file transcription — no realtime / streaming. ${runtime.remote ? 'This hosted server cannot read local files: pass a public URL, or upload the file first with get_upload_url (audio files up to 10 MB, video files up to 50 MB).' : 'A local file is uploaded for you first, and that upload is limited to 10 MB for audio files and 100 MB for video files — for anything larger, put the file at a public URL and pass the URL.'} A short clip finishes in seconds (a 47-second recording took about 8 s); a long recording may come back as a task id — call get_task with it, do not resubmit.`,
    {
      audio_url: z.string().describe('The audio (or video with an audio track) to transcribe: a public https:// URL that downloads directly, a LOCAL FILE PATH, a localhost URL or a data: URI — local sources are uploaded for you (audio up to 10 MB, video up to 100 MB).'),
      timestamps: z.boolean().optional().describe('true: the JSON at transcript_url also carries word-level start / end times and speaker labels (up to 8 speakers). Default false. Cannot be combined with target_language.'),
      target_language: z.enum(TRANSCRIBE_TARGET_LANGUAGES).optional().describe('Translate the speech into this language instead of transcribing it. Only translation to or from English is guaranteed. Cannot be combined with timestamps: true.'),
      model: z.string().default('nemotron-3.5-transcribe').describe('Speech-to-text model id. nemotron-3.5-transcribe is the only one for now.'),
      wait_seconds: waitSecondsParam('transcript'),
    },
    { title: 'Transcribe audio', ...BILLABLE },
    async ({ audio_url, timestamps, target_language, model, wait_seconds }) => {
      try {
        // The API answers 400 to this combination; refuse it here so nothing is uploaded or submitted first.
        if (timestamps && target_language) {
          throw new Error('timestamps: true and target_language cannot be used together. Run two jobs if you need both: one with timestamps: true (word times and speakers in the original language) and one with target_language (the translation).')
        }
        const body: Record<string, unknown> = {
          model,
          audio_url: await resolveMediaInput(audio_url),
          ...(timestamps != null ? { timestamps } : {}),
          ...(target_language ? { target_language } : {}),
        }
        const { taskId, state } = await submitAndWait('audio', body, wait_seconds)
        return await taskResult(taskId, state, false)
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'write_lyrics',
    'Draft song lyrics (with a title and style tags) from a theme or a few keywords, to pass to generate_audio with model suno-v5. Free.',
    {
      prompt: z.string().describe('Theme or keywords, e.g. "a summer road trip with old friends, upbeat".'),
    },
    { title: 'Write lyrics', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    async ({ prompt }) => {
      try {
        const res = await apiFetch('/audio/lyrics', { method: 'POST', body: JSON.stringify({ prompt }) })
        const d = res?.data ?? {}
        return text(`TITLE: ${d.title || '(none)'}\nTAGS: ${d.tags || '(none)'}\n\n${d.lyric ?? json(res)}`)
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'embed',
    'Turn text into embedding vectors (OpenAI-compatible /v1/embeddings) for semantic search, clustering or deduplication. Returns one vector per input. text-embedding-3-small: $0.018 per 1M tokens, 1536 dimensions; text-embedding-3-large: $0.059 per 1M tokens, 3072 dimensions.',
    {
      input: z.union([z.string(), z.array(z.string()).min(1).max(256)]).describe('One string, or a list of up to 256 strings.'),
      model: z.enum(['text-embedding-3-small', 'text-embedding-3-large']).default('text-embedding-3-small'),
      dimensions: z.number().int().min(1).max(3072).optional().describe('Optional: shorten the vectors to this many dimensions.'),
    },
    { title: 'Embed text', ...BILLABLE },
    async ({ input, model, dimensions }) => {
      try {
        const res = await apiFetch('/embeddings', { method: 'POST', body: JSON.stringify({ model, input, ...(dimensions ? { dimensions } : {}) }) })
        const vectors = (res?.data ?? []).map((d: any) => d.embedding)
        return text(json({ model: res?.model ?? model, dimensions: vectors[0]?.length ?? 0, usage: res?.usage, embeddings: vectors }))
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'extract_media',
    'Get the direct media links behind a social-media post or page (YouTube, TikTok, Instagram, Facebook, X, Xiaohongshu, Bilibili, Weibo, Douyin and 1000+ other sites; short links work): video / image / audio URLs plus caption and author. op "post" ($0.004) reads one post; "playlist" ($0.02 a page) lists a profile, channel, playlist or topic, with next_cursor for the next page; "subtitles" ($0.004) returns YouTube / Bilibili subtitles; "youtube_download" ($0.012) returns a temporary download link (up to 1080p, valid about an hour). Only process media the user has the right to use. Failed calls are not billed.',
    {
      url: z.string().describe('The post, profile, channel or video page URL.'),
      op: z.enum(['post', 'playlist', 'subtitles', 'youtube_download']).default('post'),
      cursor: z.string().optional().describe('playlist only: the next_cursor from the previous page.'),
    },
    { title: 'Extract media', ...BILLABLE },
    async ({ url, op, cursor }) => {
      try {
        const path = { post: '/media/extract', playlist: '/media/playlist', subtitles: '/media/subtitles', youtube_download: '/media/youtube-download' }[op]
        const res = await apiFetch(path, { method: 'POST', body: JSON.stringify({ url, ...(op === 'playlist' && cursor ? { cursor } : {}) }) })
        return text(json(res?.data ?? res))
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'jev_decide',
    'Jev (TypeSafe System One): a decision model, not a chat model. Give it a state (text or JSON) and typed questions; it returns an answer with probabilities for each — use it to classify, route, score or check a claim with calibrated confidence. Question types: "choice" (instructions + criteria: {option: description}), "score" (instructions, scored on a scale) and "noul" (instructions = a statement; returns the probability it is true). $0.05 per 1M input tokens, output free.',
    {
      state: z.union([z.string(), z.record(z.unknown()), z.array(z.unknown())]).describe('What to decide about: text, or a JSON object / array.'),
      questions: z.record(z.object({ type: z.enum(['choice', 'score', 'noul']) }).passthrough()).describe('Questions keyed by your own ids, e.g. {"queue": {"type": "choice", "instructions": "Which queue?", "criteria": {"billing": "Payments and refunds", "bug": "Something is broken"}}, "urgent": {"type": "noul", "instructions": "The customer needs a reply within the hour."}}'),
    },
    { title: 'Jev decide', ...BILLABLE },
    async ({ state, questions }) => {
      try {
        const res = await apiFetch('/systemone', { method: 'POST', body: JSON.stringify({ model: 'jev', state, questions }) })
        return text(json(res))
      } catch (e) { return fail(e) }
    },
  )

  /**
   * Asset library (/v1/assets): registers an image, video or audio file as an asset:// reference, $0.01 each.
   * Seedance accepts real-person images directly (a moderation rejection triggers an automatic asset retry),
   * so an asset is only needed to reuse a fixed person or product across many tasks. Assets live in groups
   * that belong to one API key; upload_asset uses (or creates) a group called "mcp" unless given group_id.
   */
  const MCP_ASSET_GROUP = 'mcp'
  async function assetGroupId(groupId?: number): Promise<number> {
    if (groupId) return groupId
    const groups = await apiFetch('/assets/groups')
    const found = (groups?.data ?? []).find((g: any) => g?.name === MCP_ASSET_GROUP)
    if (found?.id) return Number(found.id)
    const created = await apiFetch('/assets/groups', { method: 'POST', body: JSON.stringify({ name: MCP_ASSET_GROUP }) })
    const id = Number(created?.data?.id)
    if (!id) throw new Error(`Could not create the asset group: ${json(created)}`)
    return id
  }

  server.tool(
    'upload_asset',
    'Upload an image, video or audio file to your asset library and get an asset:// reference to pass to video models (reference_image_urls, image_url, reference_video_urls, …), e.g. to keep the same real person or product across many Seedance clips. $0.01 per asset. Seedance already accepts plain image URLs (and retries rejected real-person images through the library automatically), so register an asset only to reuse a subject. Use only with consented subjects.',
    {
      source: z.string().describe('The file: public https:// URL, LOCAL FILE PATH, localhost URL or data: URI (local files are uploaded for you: images and audio up to 10 MB, video up to 100 MB).'),
      asset_type: z.enum(['Image', 'Video', 'Audio']).optional().describe('Detected from the file extension when omitted.'),
      name: z.string().max(64).optional().describe('Optional name, to find it again with list_assets.'),
      group_id: z.number().int().positive().optional().describe('Optional asset group id (list_assets shows them). Default: a group named "mcp", created on first use.'),
    },
    { title: 'Upload asset', ...BILLABLE },
    async ({ source, asset_type, name, group_id }) => {
      try {
        const type = asset_type || assetTypeOf(source)
        if (!type) throw new Error('Could not tell the file type from its name — pass asset_type (Image, Video or Audio).')
        const url = await resolveMediaInput(source)
        const gid = await assetGroupId(group_id)
        const res = await apiFetch('/assets', { method: 'POST', body: JSON.stringify({ url, asset_type: type, group_id: gid, ...(name ? { name } : {}) }) })
        const d = res?.data ?? {}
        const ready = d.status === 'Active'
        return text(`${d.asset_url ?? json(res)}\nid ${d.id} · ${type} · group ${gid} · status ${d.status}${ready ? '' : ' — still processing; call get_asset with this id until it is Active before using it'}`)
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'list_assets',
    'List the asset groups and assets in your library (for the API key in use), with id, asset:// reference, type, name and status. Free.',
    {
      group_id: z.number().int().positive().optional().describe('Only this group.'),
      name: z.string().optional().describe('Filter by name (partial match).'),
      page: z.number().int().min(1).optional(),
      page_size: z.number().int().min(1).max(100).optional().describe('Default 20, max 100.'),
    },
    { title: 'List assets', ...READ_ONLY },
    async ({ group_id, name, page, page_size }) => {
      try {
        const [groups, assets] = await Promise.all([
          apiFetch('/assets/groups'),
          apiFetch('/assets/list', { method: 'POST', body: JSON.stringify({ page_number: page ?? 1, page_size: page_size ?? 20, ...(group_id ? { group_id } : {}), ...(name ? { name } : {}) }) }),
        ])
        return text(json({ groups: groups?.data ?? groups, assets: assets?.data ?? assets }))
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'get_asset',
    'Look up one asset: its status (Processing → Active, or Failed), asset:// reference, and a signed preview URL valid 12 hours. Free.',
    { id: z.string().describe('Asset id from upload_asset or list_assets.') },
    { title: 'Get asset', ...READ_ONLY },
    async ({ id }) => {
      try {
        const res = await apiFetch('/assets/get', { method: 'POST', body: JSON.stringify({ id }) })
        return text(json(res?.data ?? res))
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'delete_asset',
    'Delete one asset from the library. Tasks that already used it are unaffected, but the asset:// reference stops working for new tasks. Cannot be undone — confirm with the user first.',
    { id: z.string().describe('Asset id from upload_asset or list_assets.') },
    { title: 'Delete asset', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    async ({ id }) => {
      try {
        const res = await apiFetch('/assets/delete', { method: 'POST', body: JSON.stringify({ id }) })
        return text(`Deleted asset ${res?.data?.id ?? id}.`)
      } catch (e) { return fail(e) }
    },
  )

  if (runtime.remote) {
    server.tool(
      'get_upload_url',
      'Hosted server only. When the image or video the user wants to use is a file on their machine, call this, run the returned curl command in their shell, and pass the "url" it prints as image_url (or any other input URL). The link works for 15 minutes and only uploads; it cannot spend credits.',
      {
        filename: z.string().describe('The file name with extension, e.g. photo.png or clip.mp4 — used to set the file type.'),
      },
      { title: 'Get upload URL', ...READ_ONLY },
      async ({ filename }) => {
        try {
          const name = basename(filename).replace(/[^\w.\-]/g, '_').slice(0, 120) || 'upload.bin'
          const base = (process.env.MCP_PUBLIC_URL || '').replace(/\/$/, '')
          const url = `${base}/upload/${makeUploadToken(requireKey())}?name=${encodeURIComponent(name)}`
          return text(`Upload link (valid ${UPLOAD_TTL_MS / 60_000} minutes):\n${url}\n\nRun:\ncurl -sS -T "<path to ${name}>" "${url}"\n\nIt prints {"url": "https://…"} — pass that URL to the generation tool.\n\nNo shell (claude.ai, a phone app): the user can open the same link in a browser, pick the file on the page, and copy the URL it shows back into the chat.`)
        } catch (e) { return fail(e) }
      },
    )
  }

  // ── Permanent Creator Kit (cross-client, cross-model, never expires after 30 days) ──────────────
  const CREATOR_CATEGORIES = ['character', 'product', 'style', 'voice', 'video', 'audio'] as const

  server.tool(
    'save_creator_asset',
    'Permanently save a recurring character, product photo, visual style reference, intro clip, or cloned voice alias to the signed-in user\'s cloud Creator Kit. Unlike 30-day temporary generation outputs (and unlike Seedance-only asset:// handles from upload_asset), items saved here never expire, sync across every connected client (Claude Desktop, Cherry Studio, ChatGPT, Cursor, CLI), and work as standard https:// URLs or voice_id presets across every model (HappyWan, Kling 4.0, Seedance 2.5, GPT Image 2.5, OmniHuman, ElevenLabs, Seed TTS 3.0). Saving again with the same name + category updates the item. Free ($0.00).',
    {
      name: z.string().min(1).max(64).describe('Human-memorable alias, e.g. "LinWan", "BrandBottle", "CyberpunkStyle", or "MyNarratorVoice".'),
      category: z.enum(CREATOR_CATEGORIES).default('character').describe('Asset kind: character, product, style, voice, video, or audio.'),
      source: z.string().optional().describe('Optional image, video, or audio to archive permanently: public https:// URL (including a 30-day temporary generation output URL), local file path, localhost URL, or data: URI.'),
      voice_id: z.string().max(128).optional().describe('Optional preset or cloned voice_id (from clone_voice or list_voices) to bind to this character or voice alias.'),
      voice_model: z.string().max(64).optional().describe('Optional TTS model id paired with voice_id, e.g. "eleven-tts-v3", "fish-s2.1-pro", or "seed-tts-3.0".'),
      notes: z.string().max(1000).optional().describe('Optional prompt anchor notes: outfit details, visual traits, camera angle, or speaking tone to keep consistent across episodes.'),
    },
    { title: 'Save to Creator Kit', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    async ({ name, category, source, voice_id, voice_model, notes }) => {
      try {
        const resolvedUrl = source ? await resolveMediaInput(source) : undefined
        const res = await apiFetch('/assets/kit', {
          method: 'POST',
          body: JSON.stringify({
            name,
            category,
            ...(resolvedUrl ? { url: resolvedUrl } : {}),
            ...(voice_id ? { voice_id } : {}),
            ...(voice_model ? { voice_model } : {}),
            ...(notes ? { notes } : {}),
          }),
        })
        const item = res?.data?.item ?? res?.data ?? res
        return text(`Saved to Creator Kit (${res?.data?.updated ? 'updated' : 'created'}):\n${json(item)}`)
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'list_creator_assets',
    'List the characters, products, visual styles, video/audio clips, and voice aliases saved in the user\'s permanent cloud Creator Kit. Call this whenever the user refers to a recurring character, brand product, or personal voice by name (e.g. "use my character LinWan" or "read this in my narrator voice"). Free ($0.00).',
    {
      category: z.enum(CREATOR_CATEGORIES).optional().describe('Optional filter: character, product, style, voice, video, or audio.'),
      q: z.string().optional().describe('Optional case-insensitive search by name, notes, or voice_id.'),
    },
    { title: 'List Creator Kit', ...READ_ONLY },
    async ({ category, q }) => {
      try {
        const qs = new URLSearchParams()
        if (category) qs.set('category', category)
        if (q) qs.set('q', q)
        const suffix = qs.toString() ? `?${qs.toString()}` : ''
        const res = await apiFetch(`/assets/kit${suffix}`)
        return text(json(res?.data ?? res))
      } catch (e) { return fail(e) }
    },
  )

  server.tool(
    'delete_creator_asset',
    'Delete a saved item from the user\'s permanent Creator Kit by id or name. Cannot be undone — confirm with the user first.',
    {
      id: z.string().optional().describe('Creator Kit item id (e.g. "ck_...") from list_creator_assets.'),
      name: z.string().optional().describe('Or exact item name (case-insensitive) to delete.'),
      category: z.enum(CREATOR_CATEGORIES).optional().describe('Optional category to disambiguate when deleting by name.'),
    },
    { title: 'Delete Creator Kit item', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    async ({ id, name, category }) => {
      try {
        if (!id && !name) throw new Error('Provide id or name of the Creator Kit item to delete.')
        const res = await apiFetch('/assets/kit/delete', {
          method: 'POST',
          body: JSON.stringify({
            ...(id ? { id } : {}),
            ...(name ? { name } : {}),
            ...(category ? { category } : {}),
          }),
        })
        const deleted = res?.data?.deleted
        return text(`Deleted from Creator Kit: ${deleted?.name ? `${deleted.name} (${deleted.id})` : (id || name)}`)
      } catch (e) { return fail(e) }
    },
  )

  // ── Built-in Creator Workflow Prompts (shown in Claude Desktop / Cherry Studio "+" picker) ──────
  server.prompt(
    'youtube_social_cover_pack',
    'Design platform-sized high-CTR thumbnails and social covers (YouTube 16:9, TikTok/Douyin 9:16, Xiaohongshu 3:4, WeChat 2.35:1) with automatic visual self-review.',
    {
      topic_or_title: z.string().describe('Video/post topic or exact headline text to render on the cover (keep headline <= 5 English words or <= 8 Chinese chars).'),
      platforms: z.string().optional().describe('Target platforms, e.g. "youtube", "xiaohongshu", "tiktok", or "youtube, tiktok, xiaohongshu" (defaults to youtube).'),
      style_or_subject: z.string().optional().describe('Optional visual style, saved Creator Kit @character/@product name, or image URL.'),
    },
    ({ topic_or_title, platforms, style_or_subject }) => ({
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text:
            `Create ready-to-publish cover/thumbnail images for: "${topic_or_title}".\n` +
            `Target platform(s): ${platforms || 'youtube (16:9)'}.\n` +
            (style_or_subject ? `Subject / style / asset hint: ${style_or_subject}.\n` : '') +
            `\nWorkflow:\n` +
            `1. If a saved character, product, or style name was mentioned, call list_creator_assets first to reuse its permanent reference URL.\n` +
            `2. Craft a high-contrast focal-point prompt per orientation (16:9 for YouTube, 9:16 for TikTok/Reels/Douyin, 3:4 for Xiaohongshu, 21:9/wide for WeChat banner) with a short quoted headline (<= 5 English words or <= 8 Chinese characters) in clean negative space.\n` +
            `3. Render with generate_image (model "gpt-image-2.5" or "kling-image-4.0"), then call review_image to verify text legibility and composition; if garbled or cluttered, revise and regenerate once.\n` +
            `4. Offer to save any winning character or style to the user's Creator Kit with save_creator_asset.`,
        },
      }],
    }),
  )

  server.prompt(
    'story_drama_director_45s',
    'Direct a continuous 15–45s synced-audio AI story or drama episode using saved Creator Kit characters and multi-cut shot timelines.',
    {
      story_beat: z.string().describe('Scene plot, script beat, or dialogue idea for this episode.'),
      characters: z.string().optional().describe('Names of recurring characters in your Creator Kit (or new character descriptions to create and save first).'),
      duration_seconds: z.string().optional().describe('Target single-pass duration in seconds (2–45, default 20).'),
      aspect_ratio: z.string().optional().describe('Aspect ratio: "16:9" cinema, "9:16" vertical short drama, or "21:9" widescreen (default "16:9").'),
    },
    ({ story_beat, characters, duration_seconds, aspect_ratio }) => ({
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text:
            `Direct and generate a continuous ${duration_seconds || '20'}-second synced-audio story video (${aspect_ratio || '16:9'}).\n` +
            `Story beat: ${story_beat}\n` +
            (characters ? `Characters: ${characters}\n` : '') +
            `\nWorkflow:\n` +
            `1. Call list_creator_assets to check for saved character images or voice references; if a new recurring lead is needed, generate a clean character sheet with generate_image first and save it permanently via save_creator_asset.\n` +
            `2. Write a structured HappyWan multi-cut prompt: open with an explicit @Image1/@Image2 asset manifest (when passing reference_image_urls), split the scene into time-coded cuts (e.g. Shot 1 (0-7s)... Shot 2 (7-15s)...), wrap spoken dialogue in 「...」 (with optional 「<soft sigh> ...」 breath cues), and wrap sound effects in {...}.\n` +
            `3. Submit via generate_video with model "happywan" (Standard $0.05/$0.10/$0.20 per s) or "happywan-prime" (faster queue), passing reference_image_urls and duration=${duration_seconds || '20'}. Poll get_task until completed and return the MP4 URL.`,
        },
      }],
    }),
  )

  server.prompt(
    'faceless_shorts_producer',
    'Produce a vertical 9:16 faceless Short / Reel / TikTok / Douyin episode: hook script, expressive or cloned voiceover, visual scenes, and cover.',
    {
      topic: z.string().describe('Topic, hook, or article to turn into a 30–60s vertical short video.'),
      voice_preference: z.string().optional().describe('Saved voice alias in Creator Kit, language/tone preference, or audio sample URL to clone.'),
    },
    ({ topic, voice_preference }) => ({
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text:
            `Produce a high-retention 9:16 faceless short-form video package on: "${topic}".\n` +
            (voice_preference ? `Voice preference: ${voice_preference}\n` : '') +
            `\nWorkflow:\n` +
            `1. Check list_creator_assets (category "voice" or "style") for any saved narrator voice_id or channel visual style.\n` +
            `2. Draft a tight 3-beat script (0–3s scroll-stopping hook, 3–25s core visual story, 25–35s payoff) and confirm or proceed directly.\n` +
            `3. Generate the narrator voiceover with text_to_speech (using the user's saved voice_id, or "seed-tts-3.0" / "eleven-tts-v3"), and generate matching 9:16 synced video scene(s) with generate_video ("happywan", "kling-4.0-flash", or "veo-3.1-lite") plus a 9:16 cover image via generate_image.`,
        },
      }],
    }),
  )

  server.prompt(
    'ecommerce_product_video',
    'Turn a product image into studio lifestyle photos and a commercial reveal video (including Last-Frame-Only packshot landing).',
    {
      product: z.string().describe('Saved @product name in Creator Kit, product image URL, or product description + target audience.'),
      ad_angle: z.string().optional().describe('Commercial hook, scene setting, or aspect ratio (e.g. "9:16 TikTok ad" or "16:9 Shopify hero").'),
    },
    ({ product, ad_angle }) => ({
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text:
            `Create an e-commerce visual & video ad kit for: ${product}.\n` +
            (ad_angle ? `Ad angle & format: ${ad_angle}\n` : '') +
            `\nWorkflow:\n` +
            `1. Call list_creator_assets (category "product") if a product alias was given; if the user provided a fresh product URL/file, archive it permanently with save_creator_asset so future campaigns reuse the exact packshot.\n` +
            `2. Generate 1–2 high-converting lifestyle hero frames with generate_image (preserving product label & geometry).\n` +
            `3. Generate a 10–15s commercial product video via generate_video using "happywan" (pass last_frame_url for a clean final packshot reveal, or image_url + reference_image_urls with synced ambient foley {...}) and poll get_task until ready.`,
        },
      }],
    }),
  )

  server.prompt(
    'podcast_voice_clone_dub',
    'Transcribe and translate a video or podcast clip, then dub it in your cloned voice or render a lip-synced talking avatar.',
    {
      media_source: z.string().describe('Audio/video URL (or say "upload" to get a browser drag-and-drop upload link).'),
      target_language: z.string().describe('Target language for translation/dubbing, e.g. "en", "zh", "es", "ja", "pt".'),
      voice_or_avatar: z.string().optional().describe('Optional saved Creator Kit voice/character name, voice sample to clone, or "lip-sync" to dub video lips.'),
    },
    ({ media_source, target_language, voice_or_avatar }) => ({
      messages: [{
        role: 'user',
        content: {
          type: 'text',
          text:
            `Transcribe, translate, and dub this media into "${target_language}": ${media_source}\n` +
            (voice_or_avatar ? `Voice / avatar mode: ${voice_or_avatar}\n` : '') +
            `\nWorkflow:\n` +
            `1. If the user needs to upload a local file on a web/desktop client without shell access, call get_upload_url so they can drag-and-drop in the browser.\n` +
            `2. Call transcribe_audio (with timestamps or target_language) to extract an accurate transcript.\n` +
            `3. Check list_creator_assets for a saved cloned voice_id (or clone_voice + save_creator_asset if a new voice sample was provided), then synthesize natural localized speech via text_to_speech (or full video dubbing / lip-sync via generate_audio "seed-audio-1.5-video-dubbing" or generate_video "kling-lip-sync" / "omnihuman-2.0").`,
        },
      }],
    }),
  )

  return server
}

/** Helpers handed to the single-purpose hosted connectors in profiles.ts (no import cycle). */
const profileHelpers: ProfileHelpers = {
  version: VERSION,
  waitCap: () => runtime.waitCap,
  apiFetch,
  submitAndWait,
  pollTask,
  transcriptText,
  imagePreview,
  uploadLink: (filename: string) => {
    const name = basename(filename).replace(/[^\w.\-]/g, '_').slice(0, 120) || 'upload.bin'
    const base = (process.env.MCP_PUBLIC_URL || '').replace(/\/$/, '')
    return { url: `${base}/upload/${makeUploadToken(requireKey())}?name=${encodeURIComponent(name)}`, ttlMinutes: UPLOAD_TTL_MS / 60_000 }
  },
}
export const buildProfile = (p: Profile) => buildProfileServer(p, profileHelpers)

async function main() {
  if (!resolveKey()) console.error(`[apimodels-mcp] warning: ${NO_KEY_MSG}`)
  const transport = new StdioServerTransport()
  await buildServer().connect(transport)
  console.error('[apimodels-mcp] ready (stdio). Base URL:', BASE_URL)
}

// `apimodels-mcp install | uninstall | login | logout | status` — terminal commands, not the server.
// APIMODELS_MCP_NO_MAIN=1 imports the module without starting anything (scripts/selftest.mjs).
const cmd = process.argv[2]
if (process.env.APIMODELS_MCP_NO_MAIN === '1') {
  // test harness: buildServer() only
} else if (cmd === 'serve') {
  // Hosted mode: `apimodels-mcp serve [--port 8095]` (env MCP_PUBLIC_URL, MCP_AUTH_SERVER, MCP_UPLOAD_SECRET, MCP_HOST)
  runtime.remote = true
  runtime.waitCap = REMOTE_WAIT_CAP_S
  const i = process.argv.indexOf('--port')
  const port = Number(i > 0 ? process.argv[i + 1] : process.env.PORT) || 8095
  process.env.MCP_PUBLIC_URL ||= `http://localhost:${port}`
  import('./http.js').then(({ serve }) => serve({ buildServer, buildProfile, requestKey, apiBaseUrl: BASE_URL, uploadBytes, guessMime }, port)).catch((e) => {
    console.error('[apimodels-mcp] fatal:', e)
    process.exit(1)
  })
} else if (cmd === 'install' || cmd === 'uninstall') {
  // `apimodels-mcp install | uninstall` (0.10.0): add the server to every MCP client on this machine (install.ts)
  import('./install.js').then(({ runInstaller }) => runInstaller(cmd, process.argv.slice(3), BASE_URL)).then((code) => process.exit(code), (e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
} else if (cmd && CLI_COMMANDS.has(cmd)) {
  runCli(cmd, process.argv.slice(3), BASE_URL).then((code) => process.exit(code), (e) => {
    console.error(e instanceof Error ? e.message : e)
    process.exit(1)
  })
} else {
  main().catch((e) => {
    console.error('[apimodels-mcp] fatal:', e)
    process.exit(1)
  })
}
