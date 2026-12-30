# apimodels-mcp

[![apimodels/apimodels-mcp MCP server](https://glama.ai/mcp/servers/apimodels/apimodels-mcp/badges/score.svg)](https://glama.ai/mcp/servers/apimodels/apimodels-mcp)

MCP server & Creator MCP Studio for **APIMODELS** ([apimodels.app](https://apimodels.app)) — connect zero-code via **Creator MCP Studio** ([apimodels.app/mcp](https://apimodels.app/mcp) · `https://api.apimodels.app/mcp`, with permanent cloud character & voice `Creator Kit` tools and `.mcpb` desktop bundle) or local `npx` to run **195+ LLM, image, 60s 2K video, speech, music, 30-language video dubbing, PDF OCR and vector SVG** models from Claude Desktop, Cherry Studio, ChatGPT, WorkBuddy, Claude Code, Cursor, Codex, VS Code, or any MCP client.

One prepaid USD balance unlocks GPT-6.3 Astra, Claude, Gemini, GLM, DeepSeek, Qwen, **Full ByteDance Seedance Series** (**`seedance-2.6`** 4–30s 720p/1080p/native 4K w/ up to 50 multimodal refs from `~$0.254/s` — 18%–19% below EvoLink; **`seedance-2.6-flash`** `~$0.102/s` 720p & `~$0.207/s` 1080p — **50.6%–60.0% below EvoLink**; **`seedance-2.0-fast`** `$0.050/s` 10% below official; **`seedance-2.0-mini`** `$0.028/s` 20% below official w/ real-person `asset://`; **`dreamina-seedance-2-0-mini`** `$0.0225/s` — `$0.11` 5s test clip inside `$0.20` free trial; **`seedance-2.5`** / **`2.5-flash`**; see [Full Seedance Pricing](https://apimodels.app/access/seedance-api-pricing), [Two-Stage 85% Cost Guide](https://apimodels.app/compare/seedance-2-0-mini-fast-vs-seedance-2-6), [10-Tier Pricing vs EvoLink](https://apimodels.app/compare/seedance-2-6-api-pricing) & [40-Case Prompt Gallery](https://apimodels.app/seedance-2-6-prompts)), **PixVerse V7** (`pixverse-v7` / `pixverse-7`, #1 Artificial Analysis T2V w/ Audio `Elo 1209`, 3–60s single-pass 480p–2K from `$0.043/s` w/ `0.1s` timeline cuts & `$0.00` audio / 1–9 `@image` ref surcharge; see [60s 2K Pricing](https://apimodels.app/access/pixverse-v7-api-pricing)), Nano Banana 3 (`nano-banana-3`, 0.5K–8K 10880px, native RGBA PNG, 3–6 layer split, binary mask inpainting & editable layered SVG), **Doubao Seedream 5.5** (`doubao-seedream-5-5`, 100-layer transparent split & free OCR), **Kling 4.5** (`kling-4.5` / `kling-4.5-preview`, 3–45s single-shot cinema, `$0.065/s` 480p draft & `$0.25/s` 1080p w/ 14-day `draft_task_id` 1080p upgrade & 52k-char storyboards; see [Pricing](https://apimodels.app/access/kling-4-5-api-pricing) & [553 X Prompts](https://apimodels.app/kling-4-5-prompts)), **Muse Video 2** (`muse-video-2`, `$0.037/s`), **Wan 3.0 Spicy** ([relaxed-moderation video & image APIs](https://apimodels.app/access/relaxed-moderation-video-api)), HappyWan (Alibaba Wan 4.0, 2–45s single-pass video & 70-asset omni-reference), 7 native 3D mesh models (Hunyuan 3D 3.6, Tripo H3.5/P2, Seed3D 3.0), Kling 4.0, Veo 3.1 Lite, Grok Imagine Video 1.5, ByteDance Seed Audio 1.5, Suno v5, MiniMax & ElevenLabs speech, Unlimited-OCR-2, Unlimited-SVG and more — backed by publicly verified 30-day success rates ([apimodels.app/reliability](https://apimodels.app/reliability)) and `$0.00` billing on failed tasks.

## Key features

- **Zero-install Hosted OAuth or local CLI** — connect directly to `https://api.apimodels.app/mcp` (Streamable HTTP + browser OAuth, plus focused `/mcp/transcribe`, `/mcp/social`, and `/mcp/design` connectors) or run `npx -y apimodels-mcp install` locally for direct file uploads.
- **23 tools across 190+ multimodal models** — frontier LLM chat, commercial video (`generate_video`), image generation + vision self-critique (`generate_image`, `review_image`), 30-language video dubbing, foley & stem splits (`generate_audio` with Seed Audio 1.5 & Suno v5), 12,000+ TTS voices & voice cloning, offline speech-to-text (`$0.0025/min`), PDF-to-Markdown OCR (`$0.001/page`), editable vector graphics (`$0.01`), and text / image to 3D models (`generate_3d`, GLB / OBJ / FBX / STL / USDZ).
- **Timeout-safe async polling** — long video and audio jobs return a `task_id` before client 60-second timeouts hit; `get_task` resumes waiting without duplicate submissions or double billing.
- **Production reliability & transparent USD billing** — multi-channel automatic failover, live 30-day reliability telemetry, pay-as-you-go rates below official list prices, `$0.20` signup trial credit, and `$0.00` charged on failed tasks.

## Install: one command for every client on your machine

```bash
npx -y apimodels-mcp install
```

Needs [Node.js](https://nodejs.org/en/download) 18 or later. It looks for the MCP clients installed on this computer (its command on PATH, its app, or its config file; a leftover folder alone does not count), lists them, and asks Y/n for each before adding apimodels to that client's own config. It adds the **hosted server** `https://api.apimodels.app/mcp`, so there is no key to copy: each client asks you to sign in to apimodels.app and click **Authorize** the first time it uses the server.

| Client | What the installer changes |
|--------|----------------------------|
| Claude Code | runs `claude mcp add --transport http --scope user apimodels https://api.apimodels.app/mcp` |
| Codex (CLI, IDE extension, desktop app) | runs `codex mcp add apimodels --url …`, then `codex mcp login apimodels`; without the `codex` command it adds `[mcp_servers.apimodels]` to `~/.codex/config.toml` |
| Claude Desktop | `claude_desktop_config.json` → `mcpServers.apimodels` = the local server `npx -y apimodels-mcp` (its config file only takes local servers), then `apimodels-mcp login` once if no key is saved yet |
| Cursor | `~/.cursor/mcp.json` → `mcpServers.apimodels` = `{ "url": … }` |
| VS Code | user `mcp.json` → `servers.apimodels` = `{ "type": "http", "url": … }` |
| Windsurf / Devin Desktop | `~/.config/devin/mcp_config.json` (Windows `%APPDATA%\devin\`) → `mcpServers.apimodels` = `{ "url": … }` |
| Gemini CLI | `~/.gemini/settings.json` → `mcpServers.apimodels` = `{ "httpUrl": … }` |
| OpenCode | `~/.config/opencode/opencode.json(c)` → `mcp.servers.apimodels` = `{ "type": "remote", "url": … }` |
| WorkBuddy, ChatGPT, Claude.ai | nothing to edit: add `https://api.apimodels.app/mcp` as a custom connector in the app (WorkBuddy: 连接器 → 自定义连接器) |

It never overwrites a config: it edits only the `apimodels` entry and keeps everything else in the file byte for byte, comments and formatting included. Before changing a file it writes a copy next to it, `<file>.apimodels-backup-<timestamp>`. An existing `apimodels` entry that differs is kept unless you confirm replacing it. Running it again changes nothing.

```bash
npx -y apimodels-mcp install --dry-run          # show the exact changes, write nothing
npx -y apimodels-mcp install --yes              # every client found, no questions
npx -y apimodels-mcp install --client cursor,vscode
npx -y apimodels-mcp install --local            # local server everywhere: it can read files on this machine
npx -y apimodels-mcp uninstall                  # remove apimodels again (also takes --yes / --dry-run / --client)
```

Other flags: `--replace` replaces a different existing entry without asking, `--no-login` skips the browser sign-in at the end. Client names for `--client`: `claude-code`, `codex`, `claude-desktop`, `cursor`, `vscode`, `windsurf`, `gemini`, `opencode`; a client named this way is set up even if it does not look installed.

## Fastest setup: the Codex / Claude Code plugin

Coding agents are good at planning — scripts, shot lists, prompts, editing with ffmpeg. The **apimodels plugin** gives them the part they cannot do: rendering the video, images and voice-over. It bundles this MCP server plus a skill that teaches the agent when to use it, how to pick a model, how to wait for long renders and when to ask before spending.

1. **Sign in once** (needs [Node.js](https://nodejs.org/en/download) 18+):
   ```bash
   npx -y apimodels-mcp login
   ```
   Your browser opens apimodels.app; click **Authorize**. A key named `CLI · <date>` is created for this machine and stored in `~/.apimodels/credentials.json`, where every client finds it — including desktop apps that do not see your shell's environment variables. Nothing to copy or paste, and the agent can run this step for you. On a machine without a browser use `--no-browser` (prints the link) or `--paste` (paste a key from <https://apimodels.app/console/api-keys>).
2. **Install the plugin.**
   - Claude Code (2.1.275 or later):
     ```
     /plugin install apimodels --marketplace apimodels/apimodels-mcp
     ```
     Older versions: `/plugin marketplace add apimodels/apimodels-mcp`, then `/plugin install apimodels@apimodels`.
   - Codex:
     ```bash
     codex plugin marketplace add apimodels/apimodels-mcp
     codex plugin add apimodels@apimodels
     ```
     Only have the Codex desktop app and no `codex` command? Use `npx -y @openai/codex` in place of `codex` — it runs the official CLI on the fly and shares the app's config.
     Then restart Codex. Codex asks you to approve each call that spends credits or changes something (the generation tools, `transcribe_audio`, `chat`, `review_image`, `embed`, `extract_media`, `jev_decide`, `upload_asset`, `delete_asset`, `clone_voice`, `delete_voice`, `write_lyrics`); checking progress, the model list, voices, assets and the balance never asks.
3. **Ask in plain words**, e.g. *"make a 5-second 16:9 video of a kitten slowly raising its head in morning light"* or *"plan a 20-second product video for this repo and render it shot by shot"*.

No Node.js yet? Install the plugin anyway and ask for a video: the skill has the agent check for Node.js and, with your OK, install the official LTS for you (`winget` on Windows, Apple's installer on macOS).

## Hosted server: no Node.js, sign in with OAuth

The same tools run at **`https://api.apimodels.app/mcp`** (Streamable HTTP). Nothing to install and no key to copy: add the URL to your client and it asks you to sign in to apimodels.app and click **Authorize**. The access token it gets is a dedicated API key named `MCP · <app> · <date>`; delete that key in the console to disconnect.

- **Codex** — add to `~/.codex/config.toml`, then run `codex mcp login apimodels`:
  ```toml
  [mcp_servers.apimodels]
  url = "https://api.apimodels.app/mcp"
  ```
- **Claude Code** — `claude mcp add --transport http apimodels https://api.apimodels.app/mcp`, then `/mcp` → apimodels → Authenticate.
- **Cline** — `cline mcp install apimodels --transport http https://api.apimodels.app/mcp`, or in VS Code add `{"type": "streamableHttp", "url": "https://api.apimodels.app/mcp"}` under `mcpServers.apimodels` in `cline_mcp_settings.json` and authorize. Step-by-step guide for agents: [llms-install.md](llms-install.md).
- **ChatGPT, Claude.ai, Cursor and other clients that take a remote MCP URL** — add it as a custom connector with this URL and sign in when asked.

### Two-Stage Seedance Series (`2.0 Mini` → `2.6 4K`) Inside Claude, ChatGPT & Cursor

Running 10 five-second 1080p prompt iterations directly on `seedance-2.6` costs `~$31.50`. With `https://api.apimodels.app/mcp` connected, instruct your agent to run a **two-stage draft-to-final workflow** (`-85%` total spend, full math at [Two-Stage Seedance Cost Guide](https://apimodels.app/compare/seedance-2-0-mini-fast-vs-seedance-2-6)):

1. **Stage 1 — Draft camera & motion (`$0.11–$0.14` per 5s clip, runnable inside `$0.20` free trial):** Call `generate_video` with `model: "seedance-2.0-mini"` (`480p $0.028/s`, 20% below official, accepts real-person URLs) or `model: "dreamina-seedance-2-0-mini"` (`480p $0.0225/s`). 10 five-second drafts cost `$1.13–$1.40`.
2. **Stage 2 — Final master (`1080p` or native `4K`, 4–30s, up to 50 references):** Once you pick the winning prompt/camera move, call `generate_video` with `model: "seedance-2.6-flash"` (`~$0.102/s` 720p · `~$0.207/s` 1080p, 50.6%–60.0% below EvoLink) or `model: "seedance-2.6"` (`~$0.630/s` 1080p · `~$1.023/s` native 4K).

### Generate Kling 4.5 (`Kling 4.5 Preview`) Videos Directly Inside ChatGPT, Claude & Cursor

Once `https://api.apimodels.app/mcp` is connected, you can generate 3–45s native-audio **Kling 4.5** (`kling-4.5` / permanent alias `kling-4.5-preview`) videos in chat using your shared APIMODELS prepaid balance (`$10` minimum top-up, no subscription, `$0.00` on failed jobs):

1. **Draft first at `$0.04165/s` through Dec 21 (`15%` below official; reg. `$0.065/s`, 480p Sample Mode):** *"Use APIMODELS `kling-4.5` at `480p` for `15` seconds (`16:9`) to create a product commercial from `https://.../product.png`. Show me the 480p MP4 link and `task_id` first, and ask before upgrading to 1080p."* (`3s` smoke test = `$0.125` promo, covered by `$0.20` signup credit; `15s` draft = `$0.6248` promo).
2. **Approve 1080p promotion (`$0.16745/s` promo through Dec 21; reg. `$0.25/s`):** Reply *"Upgrade that `task_id` to 1080p"* — the assistant passes `draft_task_id` (valid 14 days) to render the frame-locked 1080p master (`15s` 3-draft-pick-1 costs `$4.39` vs `$7.54` all-1080p during promo, saving **41.8%**).
3. **Full docs, ComfyUI & pricing:** [Kling 4.5 Playground](https://apimodels.app/models/kling-4.5) · [Kling 4.5 API Pricing vs fal.ai](https://apimodels.app/access/kling-4-5-api-pricing) · [7-Locale API Docs](https://apimodels.app/docs/kling-4-5) · [Unified `ComfyUI-APIMODELS` Nodes](https://github.com/apimodels/ComfyUI-APIMODELS) · [553 Verified Kling 4.5 Prompts](https://apimodels.app/kling-4-5-prompts).

Differences from the local server: the hosted one cannot read files on your machine — the agent calls `get_upload_url`, uploads the file with `curl -T` and passes the returned URL instead (local paths are refused with that hint) — and each call waits at most 50 seconds before handing back a task id for `get_task`. Signed in with a plain API key instead? Send it as `Authorization: Bearer sk_…`.

### Single-purpose connectors

Three smaller connectors run on the same server, each with only the tools for one job and the same OAuth sign-in:

| Connector | URL | What it does | Guide |
|---|---|---|---|
| Audio & Video Transcription (speech to text) | `https://api.apimodels.app/mcp/transcribe` | Transcribe audio and video files to text, with timestamps, speakers or translation | [docs/connectors/transcribe.md](docs/connectors/transcribe.md) |
| Transcripts for YouTube, TikTok & Instagram | `https://api.apimodels.app/mcp/social` | YouTube, TikTok, Instagram, X and Facebook video transcripts, captions, post text and channel lists; text only, no media links | [docs/connectors/social-video.md](docs/connectors/social-video.md) |
| apimodels Design Assets | `https://api.apimodels.app/mcp/design` | Logos, icons, slide visuals and UI mockups | [docs/connectors/design.md](docs/connectors/design.md) |

## Tools

| Tool | What it does |
|------|--------------|
| `get_balance` | Your apimodels balance in USD — the agent checks it before a batch. |
| `list_models` | Every model id, grouped by endpoint, with the tool that calls it. |
| `chat` | Chat / text completion with any LLM (`gpt-6.3-astra`, `gpt-6.1-sol`, `claude-opus-5-5`, `gemini-3-pro-preview`, `minimax-m4`, …), optionally about one image (`image_url`). Also document OCR with `unlimited-ocr-2` (an image or a PDF in, Markdown out, $0.001 per page) and image-to-SVG with `unlimited-svg` ($0.01). |
| `generate_image` | Text-to-image and edits, with up to 16 reference images (`image_urls`), masks and markup images, exact `size`, `n`, `quality` and `output_format` — including animated GIF (`frame_count`, `frame_duration_ms`) and SVG on `gpt-image-2.6-flare` / `-sunburst`. Returns the URL(s) plus a preview the model can look at. With `doubao-seedream-5-0-flash` it can keep a transparent background or split an image into named transparent layers. |
| `review_image` | A vision model critiques an image against your brief and proposes a revised prompt. |
| `generate_video` | Text-to-video, image-to-video, first + last frame, reference images / videos / audio (Meta Muse Video `muse-video` at $0.037/s 720p 4–20s w/ 1–4 free character refs & spoken dialogue, Seedance 2.5, Wan 3.0, Alibaba HappyWan / Wan 4.0 GA `happywan` & `happywan-prime` permanently available from $0.05/s, 2–45s, 70 refs), character replacement, video edit and extension (`happywan`, `gemini-omni-1.2-flash-edit` / `-extend`), talking avatars and lip sync (image or video + `audio_url`), motion transfer (image + driving video), upscaling and subtitle removal. |
| `generate_3d` | 3D models from text, one image, or several views: Tripo H3.1 / H3.5 / P1 / P2, Hunyuan 3D 3.6 / 3.6 Flash and Seed3D 3.0, textured or untextured, GLB plus OBJ / FBX / STL / USDZ on some models, with a preview render. From $0.14 per model. |
| `get_task` | Wait for / check on any image, video, audio, 3D or transcription task that came back as still running. |
| `text_to_speech` | Speech from MiniMax, ElevenLabs (`eleven-tts-v3`, `v4`, flash, turbo, multilingual), Fish, Kling, ByteDance `seed-tts-3.0` and `sparkvoice-1.0` voices; returns the audio URL (ElevenLabs can also be saved to a local file). |
| `list_voices` | Search 12,000+ MiniMax, ElevenLabs and Fish voices by language, gender or keyword, the Kling voices for `kling-tts`, or your own clones (`mine: true`). Free. |
| `clone_voice` · `delete_voice` | Clone a voice from an audio sample — MiniMax ($1.41), ElevenLabs (free, kept 24 hours) or Fish (first 20 free) — and delete clones you no longer need. |
| `generate_audio` | Music with `suno-v5` (from a description or your own lyrics), sound effects, a soundtrack for a video, multi-speaker dialogue, dubbing into another language, and voice isolation; ByteDance Seed Audio 1.5 for speech with ambient sound (up to six reference voices), sound for a video, video dubbing into 30 languages and splitting a recording into tracks. |
| `transcribe_audio` | Speech to text with `nemotron-3.5-transcribe`: the full text of an audio file or a video's audio track, plus a `transcript_url` to the complete JSON. Optional word-level timestamps with speaker labels (`timestamps`), or translation (`target_language`). $0.0025 per audio minute. |
| `write_lyrics` | Draft lyrics, a title and style tags for `suno-v5`. Free. |
| `embed` | Embedding vectors (`text-embedding-3-small` / `-large`). |
| `extract_media` | Direct video / image / audio links, captions and subtitles from YouTube, TikTok, Instagram, X, Bilibili, Douyin, Xiaohongshu and 1000+ other sites; whole profiles and playlists page by page. |
| `jev_decide` | Jev (TypeSafe System One): typed questions about a state, answered with calibrated probabilities. |
| `upload_asset` | Register an image, video or audio file in your asset library and get an `asset://` reference to reuse a person or product across video tasks ($0.01). |
| `list_assets` · `get_asset` · `delete_asset` | Browse, check and delete library assets. |
| `save_creator_asset` · `list_creator_assets` · `delete_creator_asset` | Permanent cloud **Creator Kit**: archive recurring characters, product photos, visual styles, intro clips, and cloned `voice_id` aliases under your account so they never expire after 30 days, sync across Claude Desktop / Cherry Studio / ChatGPT / Cursor / CLI, and work across every model (`$0.00`). |
| `get_upload_url` | Hosted server only: a 15-minute link to `curl -T` (or drag-and-drop in a browser) a local file to; returns its public URL. |

Built-in MCP Prompt Templates & Storyboard Workflows (available in the `+` / Prompts menu or one-click copy at [apimodels.app/mcp](https://apimodels.app/mcp)):
`youtube_social_cover_pack`, `story_drama_director_45s`, `faceless_shorts_producer`, `ecommerce_product_video`, `podcast_voice_clone_dub`, and `character_sheet_to_kling_series` (Nano Banana 3 `$0.02` 3-view character turnaround + 4-layer RGBA poster → 30s Kling 4.0 episode).

Creator MCP Studio is localized in **7 native SSR languages**: [English](https://apimodels.app/mcp) · [简体中文](https://apimodels.app/zh/mcp) · [Español](https://apimodels.app/es/mcp) · [Português](https://apimodels.app/pt/mcp) · [Русский](https://apimodels.app/ru/mcp) · [日本語](https://apimodels.app/ja/mcp) · [한국어](https://apimodels.app/ko/mcp).

### Why Creator MCP Studio vs Stateless 7-Day Ephemeral MCP Wrappers

| Dimension | APIMODELS Creator MCP Studio (`https://api.apimodels.app/mcp`) | Stateless 7-Day Ephemeral MCP Wrappers (e.g. SnapGen MCP) |
|---|---|---|
| **Character, Voice & Output Persistence** | **Permanent `$0` Cloud Creator Asset Kit** (`save_creator_asset` / `list_creator_assets`) + **30-day CDN retention** on every render | **Stateless single-shot links expiring in 7 days**; recurring characters and voice IDs are lost between chat sessions |
| **Output Cleanliness & Watermarks** | **100% enterprise watermark-free masters** out of the box (Veo 3.1 from `$0.08/clip`, Gemini Omni 1.2 Flash `$0.10/s`, Grok Video 1.5 Lite `$0.01/s`, Nano Banana 3 `$0.02`) | Consumer pool leaks (`✦` watermarks) or separate paid `/remove-logo` post-processing |
| **Parameter Fidelity & Multi-Channel Failover** | Strict aspect-ratio (`9:16` / `16:9` / `21:9`), `negative_prompt`, and `seed` enforcement + automatic failover (`$0.00` on failed tasks) | Silent fallback to `16:9`, dropped `negative_prompt` / `seed`, single-point queue failures |
| **Unified Balance Across Web + MCP + API** | One **non-expiring `$10` pay-as-you-go balance** shared across Web Playgrounds (`/models`), MCP, and `/v1` REST API | Monthly web passes often block API/MCP access and reset unused credits every 30 days |

Full benchmark & 5-minute migration guide: [APIMODELS vs SnapGen / GeminiGen](https://apimodels.app/snapgen-alternative) · [7-Language AI Video API Pricing & Reliability Leaderboard](https://apimodels.app/compare/ai-video-api-pricing).

Not exposed: the realtime voice model (`grok-voice-3.0`, a WebSocket session) — MCP tool calls cannot carry a live audio stream.

### Long generations do not get lost

Every generation is asynchronous on apimodels, and video is slow: a median of about 2.5 minutes, 9 in 10 within 8 minutes (production, week to 2026-09-22). Images take about 50 seconds. Meanwhile Codex aborts an MCP tool call after 60 seconds by default, and the MCP SDK's own client timeout is 60 seconds too. A tool that blocks until the video is ready therefore gets killed mid-wait — the task keeps running, the account is billed when it finishes, and the assistant never sees the URL. Versions up to 0.2.x did exactly that.

Since 0.3.0 the generation tools wait at most `wait_seconds` (default 50) and then return the task id with a "still running" note; the assistant calls `get_task`, which waits up to another `wait_seconds` and returns the URL(s) — with the image preview for image tasks — or "still running" again. Nothing is resubmitted and nothing is billed twice. The assistant does this on its own; you just ask for the video.

- **Codex**: keep the default. Or raise `tool_timeout_sec` for this server in `config.toml` and pass a larger `wait_seconds`.
- **Claude Code / Claude Desktop / Cursor**: no 60-second limit, so `wait_seconds: 600` on `generate_video` gets the URL in one call. `APIMODELS_WAIT_SECONDS=600` in the server's env makes that the default.

### The model can check its own work

Ask for an image and let the assistant iterate until it is right — "make a 16:9 banner that says SAVE 10%, check the spelling, fix it if needed":

1. `generate_image` returns the URL **and a preview of the image itself** (max 1024px JPEG). Clients that pass tool-result images to the model — Claude Desktop, Claude Code, Cursor — let it see what it made. Pass `return_image: false` to skip the preview.
2. `review_image` works everywhere, including clients that show tool-result images to you but not to the model (Cherry Studio is one). It sends the image and your brief to a vision model and returns what matches, what is wrong (garbled text, composition, aspect ratio, artifacts) and a revised prompt. One review costs well under $0.01 on the default `gpt-5.6-luna`.

The assistant picks `aspect_ratio` and `resolution` itself from what you ask for, so "make it 16:9" in plain words is enough.

### Speech to text

`transcribe_audio` turns a recording into text — "transcribe ~/Downloads/interview.m4a and list the action items":

- The answer is the text itself, with the audio duration and a `transcript_url`: the complete result as JSON, kept 30 days.
- `timestamps: true` adds word-level start / end times and speaker labels (up to 8 speakers) to that JSON: `words[]`, `diarization[]` and `text_with_speakers`.
- `target_language` translates the speech instead (32 language codes; only translation to or from English is guaranteed). It cannot be combined with `timestamps: true` — the tool refuses that pair before sending anything.
- $0.0025 per audio minute ($0.15 per hour), billed by the second. Timestamps, speaker labels and translation cost nothing extra; failed jobs are not billed.
- Up to 60 minutes and 200 MB per file: mp3, wav, m4a, aac, flac, ogg, opus, webm, or mp4 / mov with an audio track. Whole-file, offline transcription — not realtime.
- A local file is uploaded first, and that upload takes audio up to 10 MB and video up to 100 MB. For a larger recording, put it at a public URL and pass the URL.

A long recording that is still being processed comes back as a task id; `get_task` then returns the same text.

### Local files just work

Every input that takes a file — `image_url`, `image_urls`, `video_url`, `audio_url`, reference lists, `source` on `upload_asset` — takes any of these (images and audio up to 10 MB, video up to 100 MB):

- a public `https://…` URL — passed through untouched
- **a local file path** — `/Users/me/photo.png`, `./ref.jpg`, `~/Pictures/x.webp`
- **a URL on your own machine** — `http://127.0.0.1:8000/photo.png`, `http://localhost:3000/…`
- a `data:image/png;base64,…` URI
- an `asset://…` reference from `upload_asset` — passed through untouched

The last three are uploaded for you first, and the resulting public URL is what gets
generated from. This has to happen here rather than server-side: the file exists only on
your machine, and `127.0.0.1` means *our* server when our server resolves it — which is why
passing one to the REST API directly fails with `private/reserved IP addresses not allowed`.
This MCP server runs next to your files, so it can do what our servers cannot.

Uploads land in your account's R2 space and are auto-deleted after 30 days.

## Setup

1. Run `npx -y apimodels-mcp login` and click **Authorize** in the browser — or create a key at <https://apimodels.app/console/api-keys> (it looks like `sk_…`) and put it in the server's environment as `APIMODELS_API_KEY`, as the examples below do.
2. Add the server to your MCP client (`npx -y apimodels-mcp install --local` does this for every client it finds), or by hand as below. `npx -y apimodels-mcp status` shows which key is in use and your balance.

### Claude Desktop

Edit `claude_desktop_config.json` (Settings → Developer → Edit Config):

```json
{
  "mcpServers": {
    "apimodels": {
      "command": "npx",
      "args": ["-y", "apimodels-mcp"],
      "env": {
        "APIMODELS_API_KEY": "sk_your_key_here"
      }
    }
  }
}
```

Restart Claude Desktop. You can now ask it to "generate an image of …" or "make a 5-second video of …".

### Cursor

`Settings → MCP → Add new MCP server`, or add to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "apimodels": {
      "command": "npx",
      "args": ["-y", "apimodels-mcp"],
      "env": { "APIMODELS_API_KEY": "sk_your_key_here" }
    }
  }
}
```

### Codex CLI

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.apimodels]
command = "npx"
args = ["-y", "apimodels-mcp"]
env = { APIMODELS_API_KEY = "sk_your_key_here" }
# Optional. Codex aborts a tool call after 60 s by default; the tools stay under that
# on their own (see "Long generations do not get lost"), so this is only needed if you
# want generate_video to return the URL in one call — then also pass wait_seconds: 600.
# tool_timeout_sec = 660
```

Two things to know in Codex:

- **Approvals.** Codex asks you to approve any tool call that is not marked read-only. Since 0.4.3, `list_models` and `get_task` are marked read-only, so waiting on a video no longer prompts on every check (0.8.0 adds `list_voices`, `list_assets` and `get_asset`); the tools that bill your account or change your asset library still ask once per call. To skip those prompts as well, add `default_tools_approval_mode = "approve"` under `[mcp_servers.apimodels]`.
- **Name the tool.** Codex loads MCP tools on demand rather than listing them all up front, so say which one you want — e.g. *"use apimodels generate_video to make a 5-second 16:9 clip of …"*. A bare "make me a video" may not make it look.

### Cherry Studio

In `Settings → MCP Servers`, add a new server of type **stdio**:

- Command: `npx`
- Arguments: `-y apimodels-mcp`
- Environment variables: `APIMODELS_API_KEY=sk_your_key_here`

Enable the server, then select it for your conversation from the MCP control under the chat box. Use a chat model that supports tool calls (Claude, GPT, Gemini …) as the conversation model — it calls the image model for you. Cherry Studio needs Node.js installed for `npx`; on Windows install it from <https://nodejs.org>.

Any other MCP client works the same way — run `npx -y apimodels-mcp` over stdio with `APIMODELS_API_KEY` in the environment.

## Models, docs and pricing

Everything the tools call is documented on apimodels.app:

- [API documentation](https://apimodels.app/docs) · [pricing](https://apimodels.app/pricing) · [full model catalog](https://apimodels.app/models)
- Image: [Nano Banana 3 API](https://apimodels.app/docs/nano-banana-3) (`nano-banana-3` — 0.5K/1K `$0.02`, 2K `$0.03`, 4K `$0.06`, 8K 10880px `$0.10`, native 4-channel RGBA PNG, 3–6 layer split, `mask_url` inpainting & editable layered SVG; [model page](https://apimodels.app/models/nano-banana-3) · [pricing comparison](https://apimodels.app/access/nano-banana-3-api-pricing) · [6-test benchmark](https://apimodels.app/blog/nano-banana-3-deep-review)), [GPT Image 2.5 API](https://apimodels.app/docs/gpt-image-2-5) ([model page](https://apimodels.app/models/gpt-image-2.5-flare)), [GPT Image 2 API](https://apimodels.app/docs/gpt-image-2), [Nano Banana 2.1 API](https://apimodels.app/docs/nano-banana-2-1) ([model page](https://apimodels.app/models/nano-banana-2-1)), [all image models](https://apimodels.app/docs/image)
- Video: [HappyWan (Alibaba Wan 4.0) 2–45s API](https://apimodels.app/docs/happywan) (`happywan` Standard **10% off official `$0.045/$0.09/$0.18 per s` until Dec 14, 00:00 UTC** [regular GA `$0.05/$0.10/$0.20 per s`] & `happywan-prime` 10% off from `$0.07344/s`, up to 70 omni-reference assets, 1080P video edit & extend, plus [HappyWan prompting guide](https://apimodels.app/happywan-guide)), [Seedance 2.5 API](https://apimodels.app/docs/seedance-2-5) (480p/720p/1080p, up to 50 refs, plus [Seedance 2.5 Lite](https://apimodels.app/docs/seedance-2-5-lite) $2.50 flat 15s/30s 720p), [Kling 4.0 and Kling 4.0 Flash API](https://apimodels.app/docs/kling-4-0) (`kling-4.0`: $0.157/$0.235 per s start-middle-end keyframes & `@subject`; `kling-4.0-flash`: 720p, 3–20 s, $0.094/s), [Grok Imagine Video 1.5 & 1.5 Lite API](https://apimodels.app/docs/grok-imagine-video) ($0.01–$0.08/s synced audio, 50–71% below SpaceXSI list), [Google Veo API](https://apimodels.app/docs/google-veo) ($0.08/clip), [MiniMax H3 API](https://apimodels.app/docs/minimax-h3), [FlashVSR video upscaling](https://apimodels.app/docs/flashvsr), and [HappyWan vs Seedance 2.5 benchmark](https://apimodels.app/happywan-vs-seedance-2-5)
- Chat and speech: [LLM API (GPT, Claude, Gemini, DeepSeek, GLM, Qwen)](https://apimodels.app/docs/llm), [Claude Sonnet 5.5](https://apimodels.app/models/claude-sonnet-5-5), [audio and text-to-speech](https://apimodels.app/docs/audio), [Nemotron 3.5 Transcribe (speech to text)](https://apimodels.app/docs/nemotron-3-5-transcribe)
- Other ways in: [Claude Code setup](https://apimodels.app/docs/claude-code), [chat clients](https://apimodels.app/docs/clients), [Agent Skills](https://apimodels.app/docs/skills), [free calculators and tools](https://apimodels.app/tools)
- Prompt libraries with example outputs: [Nano Banana 3 32-prompt & RGBA layer library](https://apimodels.app/nano-banana-3-prompts) ([MIT open dataset](https://github.com/apimodels/nano-banana-3-prompts)), [HappyWan (Wan 4.0) 184-clip prompts](https://apimodels.app/happywan-prompts), [GPT Image 2.5 prompts](https://apimodels.app/gpt-image-2-5-prompts), [GPT Image 2 prompts](https://apimodels.app/gpt-image-2-prompts), [Seedance 2.5 prompts](https://apimodels.app/seedance-2-5-prompts), [MiniMax H3 prompts](https://apimodels.app/minimax-h3-prompts)

## Configuration

| Env var | Default | Description |
|---------|---------|-------------|
| `APIMODELS_API_KEY` | — | Your `sk_…` key. Optional when you have run `apimodels-mcp login`; if both exist, this one wins. |
| `APIMODELS_CREDENTIALS_FILE` | `~/.apimodels/credentials.json` | Where `apimodels-mcp login` saves the key and where the server looks for it. |
| `APIMODELS_BASE_URL` | `https://api.apimodels.app/v1` | API base URL. |
| `APIMODELS_WAIT_SECONDS` | `50` | Default `wait_seconds` for `generate_image`, `generate_video`, `text_to_speech`, `generate_audio`, `transcribe_audio` and `get_task`: how long a call waits before handing back a task id. Max 900. |
| `APIMODELS_TIMEOUT_MS` | — | Deprecated (0.2.x): the same wait in milliseconds. Still honoured if set. |

## Local development

```bash
pnpm install
pnpm build
pnpm test                                     # offline self-test (mocked API) + installer test (fake HOME), no network, no cost
pnpm test:mutations                           # breaks the installer 19 ways; each break must turn the installer test red
APIMODELS_API_KEY=sk_... node dist/index.js   # runs over stdio
```

The installer test never touches your real home directory: every run gets a temporary HOME / APPDATA / XDG_CONFIG_HOME and a PATH with stand-in `claude` / `codex` commands.

## Changelog

- **0.15.0** — `generate_3d`: text, image or multi-view to 3D with `tripo-h3.1` (default), `tripo-h3.5`, `tripo-p1`, `tripo-p2`, `hunyuan-3d-3.6`, `hunyuan-3d-3.6-flash` and `seed3d-3.0`; returns labelled GLB / OBJ / FBX / STL / USDZ links and a preview render. `list_models` groups the 3D models and points them at `generate_3d`; `get_task` waits on 3D tasks.
- **0.14.0** — `generate_image` supports `nano-banana-3` across `0.5K` / `1K` (`$0.02`), `2K` (`$0.03`), `4K` (`$0.06`), and `8K` up to `10880px` (`$0.10`), including native 4-channel RGBA transparent PNG (`background: "transparent"`), 3–6 layer raster decomposition (`layers: true`), binary mask editing (`mask_url`), and editable layered vector output (`output_format: "svg"`).
- **0.12.0** — `chat` takes one image or PDF (`image_url`, `pages`): document OCR with `unlimited-ocr-2`, image-to-SVG with `unlimited-svg`, and questions about a picture for vision LLMs. `generate_audio` covers Seed Audio 1.5 (voice samples in `reference_audio_urls`, a reference `image_url`, `target_lang` for dubbing). Image-to-video now starts from the picture on `kling-3.0-turbo`, `magi-2`, `gemini-omni-1.1-flash`, `wan-3.0-spicy` and `happywan` (they used it as a reference), and `wan-2.2-animate` receives it at all. Tool descriptions list the models added since 0.11 (HappyWan, Seed TTS 3.0, SparkVoice, MiniMax M4, Kling 3.0 Turbo, Kling image models, Muse, Qwen Image 2.1 …).
- **0.10.0** — `apimodels-mcp install` / `uninstall`: adds the server to Claude Code, Codex, Claude Desktop, Cursor, VS Code, Windsurf / Devin Desktop, Gemini CLI and OpenCode in one go — hosted server with OAuth where the client supports it, local server elsewhere; merges instead of overwriting, keeps comments, writes a backup first, `--dry-run` shows the exact changes.

- **0.9.0** — `transcribe_audio`: speech to text with `nemotron-3.5-transcribe` (word-level timestamps, speaker labels, translation); `get_task` prints the text of a transcription task. `kling-4.0-flash` listed for `generate_video`.
- **0.8.0** — every `/v1` endpoint as a tool (music, sound effects, dubbing, embeddings, media extraction, Jev), the asset library, voice cloning.

## Inspect and test on Glama

You can browse all 22 tool schemas, check the live endpoint health and quality score on the [Glama MCP server listing](https://glama.ai/mcp/servers/apimodels/apimodels-mcp) (and the [hosted OAuth MCP connector](https://glama.ai/mcp/connectors/io.github.stimQQ/apimodels-mcp)), or test tool calls directly in the browser with [MCP Inspector](https://glama.ai/mcp/inspector) before installing locally.

## License

MIT


## Kling 25-Model Suite & Companion Open-Source Video Pipelines

In addition to calling `generate_video` (`kling-4.0`, `kling-4.0-flash`, `kling-3.0-motion-control`, `kling-lip-sync`, `kling-avatar`) directly through **Creator MCP Studio (`https://api.apimodels.app/mcp`)** with permanent `Creator Kit` character & voice memory, APIMODELS maintains turnkey integrations for high-throughput batch pipelines:

- **[kling-4-0-studio-benchmarks](https://github.com/apimodels/kling-4-0-studio-benchmarks)** — [Interactive Pay-As-You-Go vs Subscription Expiry Calculator](https://apimodels.github.io/kling-4-0-studio-benchmarks/) & [25-Model Pricing Hub](https://apimodels.app/access/kling-api-pricing)
- **[openwebui-kling-video](https://github.com/apimodels/openwebui-kling-video)** — Self-hosted Open WebUI team video studio ([guide](https://apimodels.app/blog/open-webui-kling-4-0-video-generation-setup))
- **[moneyprinterturbo-kling](https://github.com/apimodels/moneyprinterturbo-kling)** — Generative 9:16 Kling 4.0 Flash Shorts B-roll ([guide](https://apimodels.app/blog/moneyprinterturbo-kling-ai-faceless-shorts-pipeline))
- **[toonflow-kling-provider](https://github.com/apimodels/toonflow-kling-provider)** — 60-episode AI short-drama storyboard provider ([guide](https://apimodels.app/blog/ai-short-drama-kling-4-0-toonflow-storyboard-guide))
- **[remotion-kling-starter](https://github.com/apimodels/remotion-kling-starter)** — Vercel AI SDK v7 `generateVideo` + Remotion React UGC ads & `npx skills add apimodels/remotion-kling-starter` ([guide](https://apimodels.app/blog/vercel-ai-sdk-remotion-kling-4-0-video-pipeline))
- **[activepieces-piece-kling](https://github.com/apimodels/activepieces-piece-kling)** — Shopify & Airtable product video automation ([guide](https://apimodels.app/blog/automate-shopify-product-videos-kling-activepieces-dify))
- **[SillyTavern-Kling-Avatar](https://github.com/apimodels/SillyTavern-Kling-Avatar)** — 1-click talking video avatar extension ([guide](https://apimodels.app/blog/sillytavern-talking-video-avatar-kling-extension-guide))
