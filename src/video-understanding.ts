/**
 * Video understanding with GPT-6.3 Astra (2026-12-15) — the `analyze_video` tool.
 *
 * GPT-6.3 Astra reads video through the Responses API `video_read` tool. OpenAI offers two modes:
 *  - server: upload the video to OpenAI's Files API (purpose user_data) and reference its file_id. Our
 *    upstream channels (TeamoRouter, EvoLink) do not expose the Files API (404), so this mode does not work.
 *  - client: the caller keeps the video. The model first asks for its metadata (video_metadata_call), then
 *    asks for segments (video_read_call: start/end seconds, fps, frame size, frames and/or audio), and the
 *    caller answers with JPEG frames and a WAV clip as data URLs. Verified 2026-12-15 on both upstreams and
 *    through api.apimodels.app/v1/responses (6 s test clip, correct colours / timings / sound, $0.0095).
 * This module runs the client loop: fetch the video, read its metadata with ffmpeg, answer every read with
 * ffmpeg, and return the model's answer. Requests are stateless (store:false + reasoning.encrypted_content),
 * so a failover between upstream channels mid-loop does not lose the conversation.
 */
import { spawn, spawnSync } from 'node:child_process'
import { lookup } from 'node:dns/promises'
import { createWriteStream } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { isIP } from 'node:net'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export const VIDEO_MODELS = ['gpt-6.3-astra']
const MAX_VIDEO_BYTES = 200 * 1024 * 1024
const MAX_TURNS = 16
const MAX_FRAMES_PER_READ = 240
const MAX_FRAME_EDGE = 1536

export type VideoMeta = { duration_seconds: number; width: number; height: number; source_fps: number; has_audio: boolean }
export type AnalyzeOptions = {
  source: string
  prompt: string
  model: string
  reasoningEffort?: string
  maxOutputTokens?: number
  remote: boolean
  apiFetch: (path: string, init?: RequestInit) => Promise<any>
  onProgress?: (message: string) => Promise<void> | void
}
export type AnalyzeResult = { text: string; turns: number; reads: number; seconds: number; inputTokens: number; outputTokens: number; meta: VideoMeta }

export function ffmpegAvailable(): boolean {
  try { return spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 } catch { return false }
}

// ── fetching the video ──────────────────────────────────────────────────────────────────────────────

function privateAddress(ip: string): boolean {
  const v = ip.toLowerCase().replace(/^::ffff:/, '')
  if (isIP(v) === 4) {
    const [a, b] = v.split('.').map(Number)
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224
  }
  return v === '::' || v === '::1' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe8') || v.startsWith('fe9') || v.startsWith('fea') || v.startsWith('feb')
}

/** The hosted server only fetches public addresses (every redirect hop is checked too). */
async function assertPublic(url: URL): Promise<void> {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('video_url must be an http(s) URL.')
  const addrs = isIP(url.hostname) ? [{ address: url.hostname }] : await lookup(url.hostname, { all: true }).catch(() => [])
  if (!addrs.length) throw new Error(`Could not resolve ${url.hostname}.`)
  if (addrs.some((a) => privateAddress(a.address))) throw new Error('video_url points at a private address; the hosted server only fetches public URLs.')
}

async function download(raw: string, dest: string, remote: boolean): Promise<void> {
  let url = new URL(raw)
  for (let hop = 0; hop < 6; hop++) {
    if (remote) await assertPublic(url)
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(180_000), headers: { 'User-Agent': 'apimodels-mcp' } })
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location')!, url)
      continue
    }
    if (!res.ok || !res.body) throw new Error(`Could not download the video (HTTP ${res.status}).`)
    const len = Number(res.headers.get('content-length') || 0)
    if (len > MAX_VIDEO_BYTES) throw new Error(`The video is ${Math.round(len / 1048576)} MB; the limit is ${MAX_VIDEO_BYTES / 1048576} MB.`)
    let seen = 0
    const guard = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, ctl) {
        seen += chunk.byteLength
        if (seen > MAX_VIDEO_BYTES) ctl.error(new Error(`The video is larger than ${MAX_VIDEO_BYTES / 1048576} MB.`))
        else ctl.enqueue(chunk)
      },
    })
    await pipeline(Readable.fromWeb(res.body.pipeThrough(guard) as any), createWriteStream(dest))
    return
  }
  throw new Error('Too many redirects while downloading the video.')
}

async function obtainVideo(source: string, dir: string, remote: boolean): Promise<string> {
  const raw = source.trim()
  if (/^https?:\/\//i.test(raw)) {
    const dest = join(dir, 'input-video')
    await download(raw, dest, remote)
    return dest
  }
  if (remote) throw new Error('This is the hosted server: pass a public https:// URL of the video. To use a local file, call get_upload_url first, upload it, and pass the URL it prints.')
  const path = raw.startsWith('~') ? join(homedir(), raw.slice(1)) : raw
  const st = await stat(path).catch(() => null)
  if (!st?.isFile()) throw new Error(`No readable video file at "${raw}". Pass a public https:// URL or a local file path.`)
  if (st.size > MAX_VIDEO_BYTES) throw new Error(`The video is ${Math.round(st.size / 1048576)} MB; the limit is ${MAX_VIDEO_BYTES / 1048576} MB.`)
  return path
}

// ── ffmpeg ──────────────────────────────────────────────────────────────────────────────────────────

function run(args: string[], maxBytes = 256 * 1024 * 1024): Promise<{ out: Buffer; err: string; code: number }> {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-nostdin', '-hide_banner', ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    let size = 0
    let err = ''
    p.stdout.on('data', (c: Buffer) => { size += c.length; if (size <= maxBytes) out.push(c); else p.kill('SIGKILL') })
    p.stderr.on('data', (c: Buffer) => { if (err.length < 64_000) err += c.toString() })
    p.on('error', reject)
    p.on('close', (code) => resolve({ out: Buffer.concat(out), err, code: code ?? 1 }))
  })
}

/** Metadata from `ffmpeg -i` (no ffprobe needed). */
export async function probe(file: string): Promise<VideoMeta> {
  const { err } = await run(['-i', file])
  const dur = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(err)
  const vid = /Stream #[^\n]*Video:[^\n]*?(\d{2,5})x(\d{2,5})[^\n]*/.exec(err)
  if (!dur || !vid) throw new Error('This does not look like a video file ffmpeg can read.')
  const fps = /([\d.]+) fps/.exec(vid[0]) || /([\d.]+) tbr/.exec(vid[0])
  return {
    duration_seconds: Math.round((Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3])) * 1000) / 1000,
    width: Number(vid[1]),
    height: Number(vid[2]),
    source_fps: fps ? Number(fps[1]) : 30,
    has_audio: /Stream #[^\n]*Audio:/.test(err),
  }
}

function splitJpegs(buf: Buffer): Buffer[] {
  const out: Buffer[] = []
  let i = 0
  while (i < buf.length - 1) {
    const s = buf.indexOf(Buffer.from([0xff, 0xd8]), i)
    if (s < 0) break
    const e = buf.indexOf(Buffer.from([0xff, 0xd9]), s + 2)
    if (e < 0) break
    out.push(buf.subarray(s, e + 2))
    i = e + 2
  }
  return out
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)

/** One video_read_call → its video_read_call_output (JPEG frames + one WAV clip, as data URLs). */
export async function answerRead(file: string, meta: VideoMeta, call: any): Promise<Record<string, unknown>> {
  const base = { type: 'video_read_call_output', call_id: call.call_id, execution: 'client', status: 'completed' }
  try {
    const start = Math.max(0, Number(call.start_seconds ?? 0))
    const end = Math.min(meta.duration_seconds, Number(call.end_seconds ?? meta.duration_seconds))
    if (!(end > start)) return { ...base, output: 'The requested segment is outside the video.' }
    const mods: string[] = Array.isArray(call.modalities) && call.modalities.length ? call.modalities : ['frames']
    const output: Record<string, unknown> = {}
    if (mods.includes('frames')) {
      let fps = Math.max(0.05, Number(call.frames?.fps ?? 1))
      if (fps * (end - start) > MAX_FRAMES_PER_READ) fps = MAX_FRAMES_PER_READ / (end - start)
      let w = Number(call.frames?.size?.width ?? meta.width), h = Number(call.frames?.size?.height ?? meta.height)
      const scale = Math.min(1, MAX_FRAME_EDGE / Math.max(w, h))
      w = even(w * scale); h = even(h * scale)
      const crop = call.frames?.crop
      const filters = [
        ...(crop && [crop.x, crop.y, crop.width, crop.height].every((v: unknown) => Number.isFinite(Number(v)))
          ? [`crop=${Math.round(crop.width)}:${Math.round(crop.height)}:${Math.round(crop.x)}:${Math.round(crop.y)}`] : []),
        `fps=${fps}`,
        `scale=${w}:${h}`,
      ]
      const r = await run(['-ss', String(start), '-t', String(end - start), '-i', file, '-an', '-vf', filters.join(','), '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '4', 'pipe:1'])
      const jpgs = splitJpegs(r.out)
      output.frames = jpgs.map((b, i) => ({
        timestamp_seconds: Math.round((start + i / fps) * 1000) / 1000,
        image_url: `data:image/jpeg;base64,${b.toString('base64')}`,
      })).filter((f) => f.timestamp_seconds < end)
    }
    if (mods.includes('audio') && meta.has_audio && end - start >= 0.0125) {
      const r = await run(['-ss', String(start), '-t', String(end - start), '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-f', 'wav', 'pipe:1'], 64 * 1024 * 1024)
      if (r.code === 0 && r.out.length > 44) output.audio = { start_seconds: start, audio_url: `data:audio/wav;base64,${r.out.toString('base64')}` }
    }
    return { ...base, output }
  } catch {
    return { ...base, output: 'This segment could not be read.' }
  }
}

// ── the loop ────────────────────────────────────────────────────────────────────────────────────────

export async function analyzeVideo(o: AnalyzeOptions): Promise<AnalyzeResult> {
  if (!ffmpegAvailable()) {
    throw new Error(o.remote
      ? 'Video analysis is temporarily unavailable on the hosted server (ffmpeg missing).'
      : 'analyze_video needs ffmpeg on this machine (macOS: brew install ffmpeg; Windows: winget install ffmpeg). Or connect the hosted server https://api.apimodels.app/mcp, which has it.')
  }
  const dir = await mkdtemp(join(tmpdir(), 'apimodels-video-'))
  const t0 = Date.now()
  try {
    await o.onProgress?.('downloading the video')
    const file = await obtainVideo(o.source, dir, o.remote)
    const meta = await probe(file)
    let input: any[] = [{ role: 'user', content: [
      { type: 'input_video_reference', execution: 'client', video_id: 'video-1' },
      { type: 'input_text', text: o.prompt },
    ] }]
    let inputTokens = 0, outputTokens = 0, reads = 0
    for (let turn = 1; turn <= MAX_TURNS; turn++) {
      const body = {
        model: o.model,
        store: false,
        include: ['reasoning.encrypted_content'],
        max_output_tokens: o.maxOutputTokens ?? 4000,
        ...(o.reasoningEffort ? { reasoning: { effort: o.reasoningEffort } } : {}),
        tools: [{ type: 'video_read', execution: 'client' }],
        input,
      }
      const j = await o.apiFetch('/responses', { method: 'POST', body: JSON.stringify(body) })
      inputTokens += Number(j?.usage?.input_tokens ?? 0)
      outputTokens += Number(j?.usage?.output_tokens ?? 0)
      const items: any[] = Array.isArray(j?.output) ? j.output : []
      const results: Record<string, unknown>[] = []
      for (const it of items) {
        if (it?.type === 'video_metadata_call') results.push({ type: 'video_metadata_call_output', call_id: it.call_id, execution: 'client', output: meta })
        else if (it?.type === 'video_read_call') {
          reads++
          await o.onProgress?.(`watching ${it.start_seconds ?? 0}–${it.end_seconds ?? meta.duration_seconds}s`)
          results.push(await answerRead(file, meta, it))
        }
      }
      if (!results.length) {
        const text = items.filter((it) => it?.type === 'message').flatMap((it) => it.content || [])
          .filter((c: any) => c?.type === 'output_text').map((c: any) => c.text).join('\n').trim()
        return { text: text || String(j?.output_text || '').trim(), turns: turn, reads, seconds: Math.round((Date.now() - t0) / 1000), inputTokens, outputTokens, meta }
      }
      input = [...input, ...items, ...results]
    }
    throw new Error(`The model kept asking for more of the video after ${MAX_TURNS} rounds; try a shorter clip or a narrower question.`)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
