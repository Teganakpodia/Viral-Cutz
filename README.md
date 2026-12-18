# ViralCut

Paste a public YouTube link. Get **up to 10 strong clips** — only the moments that pass a retention bar — each scored **0–100**, with a title, hook, caption, hashtags, risk flags, and three rendered files: **9:16**, **16:9**, and **original full-frame**. Quality beats quantity: if only 6 clips pass, you get 6, never a padded set.

No stock footage, no placeholder results, no fake progress. If a stage fails, the job fails with a readable reason.

---

## Stack

| Layer | Choice |
| --- | --- |
| Web | Next.js 15 App Router, React 19, TypeScript strict |
| Styling | Tailwind CSS v4, shadcn-style primitives, lucide icons |
| Database | Postgres 17 + Drizzle ORM · **PGlite** fallback for zero-setup local dev |
| Queue | Redis + BullMQ · **in-process runner** fallback for local dev |
| Worker | Node 22, yt-dlp, FFmpeg |
| AI | OpenAI-compatible chat completions + Whisper API |
| Storage | Local disk in dev · S3/R2 in production |
| Progress | Server-Sent Events with polling fallback |

---

## Quick start (local, no Docker)

### 1. Prerequisites

- **Node.js 22+**
- **FFmpeg + ffprobe** on `PATH` (or set `FFMPEG_PATH` / `FFPROBE_PATH`)
- **yt-dlp** on `PATH` (or set `YTDLP_PATH`; `python -m yt_dlp` also works)
- An **LLM API key** for scoring. Whisper is only needed for videos without captions.

Windows PowerShell:

```powershell
winget install Gyan.FFmpeg
py -m pip install --user yt-dlp
```

macOS:

```bash
brew install ffmpeg yt-dlp
```

Ubuntu/Debian:

```bash
sudo apt-get install ffmpeg python3-pip
pipx install yt-dlp
```

### 2. Install and configure

```bash
npm install
copy .env.example .env.local   # Windows
# cp .env.example .env.local   # macOS / Linux
```

Open `.env.local` and set at least:

```dotenv
LLM_API_KEY=sk-...
```

Leave `DATABASE_URL` and `REDIS_URL` empty. The app will use embedded **PGlite** (`.data/pglite`) and run jobs **inside the Next.js process**. This is intended for local development only.

### 3. Verify the environment

```bash
npm run doctor
```

The doctor checks the database, FFmpeg, yt-dlp, storage, and API keys. It exits non-zero when a critical check fails.

### 4. Run

```bash
npm run dev
```

Open <http://localhost:3000>. Paste a public YouTube URL between **90 seconds and `MAX_VIDEO_DURATION_S`** (3 hours by default; the app shows the configured value on the landing page). Ended livestream replays are accepted from either `watch?v=…` or `live/…` URLs; streams that are still live or upcoming are rejected.

> Local jobs run in the web process, one at a time. Keep `npm run dev` running until the job finishes. With Redis configured, jobs run in a separate durable worker instead.

> Run only one ViralCut server at a time. With PGlite, a second server (for example `npm run dev` while `npm start` is already running) is refused because it cannot safely share `.data/pglite`. Development build output goes to `.next-dev`, so it never overwrites the production build.

---

## Production (Docker Compose)

```bash
# 1. Put your API keys in a .env file next to docker-compose.yml
LLM_API_KEY=sk-...
WHISPER_API_KEY=sk-...        # optional; falls back to LLM_API_KEY
POSTGRES_PASSWORD=change-me

# 2. Build and start Postgres, Redis, the web app, the worker, and cleanup
docker compose up --build -d

# 3. Check health
curl http://localhost:3000/api/health
```

The Compose stack runs:

- `app` — Next.js on port 3000
- `worker` — BullMQ worker (`npm run worker`)
- `cleanup` — deletes jobs and media older than `JOB_RETENTION_HOURS` every hour
- `postgres` — Postgres 17
- `redis` — Redis 7 with AOF persistence

Both `app` and `worker` mount the same `media-data` volume when `STORAGE_DRIVER=local`. For multi-host deployments, set `STORAGE_DRIVER=s3` and the `S3_*` variables so any worker can serve any clip.

### Production with S3 / R2

```dotenv
STORAGE_DRIVER=s3
S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com
S3_REGION=auto
S3_BUCKET=viralcut-media
S3_ACCESS_KEY_ID=...
S3_SECRET_ACCESS_KEY=...
```

Downloads become short-lived signed URLs. The app never proxies full files through its own bandwidth.

### Database migrations

The app bootstraps its schema idempotently on first connection, which is enough for this project. For managed Postgres with a migration pipeline:

```bash
npm run db:generate
npm run db:migrate
```

---

## How it works

```
validate URL
  → yt-dlp metadata + most-replayed heatmap
  → captions (manual → auto → Whisper)
  → sentence-aligned 60–90s context windows with timestamped lines
  → heatmap / audio / keyword pre-score
  → LLM trims each window to a complete arc using line indices
  → retention-first gates + transcript-aware judge pass
  → server keeps up to 10 strong, non-overlapping clips (fewer is allowed)
  → FFmpeg trims silence, cuts dead air, adds fades, renders 9:16, 16:9, and original
  → files uploaded, source deleted, metadata stored
```

### Transcript

1. Prefer **manual English captions**, then **auto captions** (WebVTT).
2. Rolling auto-caption cues are de-duplicated.
3. Inline word timestamps are preserved for word-level caption grouping.
4. If no usable captions exist, audio is chunked to 10-minute MP3s and sent to **Whisper**.

### Candidate generation

Candidates are built from transcript sentences, never from model-invented timestamps. Each high-signal core is expanded into a **60–90 second context window** and sent with its timestamped lines. Length presets are targets, not hard caps:

| Preset | Target |
| --- | --- |
| Auto | 15–59.9s (30–50s typical for a full arc) |
| Short | 20–50s (action-arc style, 30–50s typical, 40s ideal) |
| Medium | 30–55s |
| Long | 45–59.9s |

A clip may exceed its preset when the extra time makes the arc clearer, strengthens the escalation, or lets the payoff land, but every clip stays **under 60 seconds** (15–59.9s) and is never padded. Each candidate receives a pre-score from YouTube's **most replayed** heatmap, per-second **audio RMS energy**, and keyword density. The strongest 60 context windows are sent to the LLM, with at least one from every ~90-second region so a quiet ending is not skipped just because the intro is hot. Short source videos are no longer capped at 30-second candidate windows.

#### Reference-derived style

The **Short** preset carries the action-arc style profile learned from
[the 22s reference analysis](docs/reference-shorts/PeCuGv91yaw.md): cold-open spoken stakes, one escalating physical beat, a reaction or punchline payoff, and no padding. The profile uses the reference's **structure, not its 22s runtime**: it targets 30–50s (40s ideal), allows up to 55s when the payoff needs room, and does not mark a tight 31–55s clip as too long. Silent action beats and natural pauses are treated as part of the moment, not dead air. The rules are injected into the scoring and judge prompts, and high-arousal action lines get a candidate pre-score signal. All presets share the general guidance to let a complete arc run past 30s instead of compressing it. The hard gates and score formula do not change.

### Scoring

The LLM chooses a start line and end line inside each context window, plus retention-first subscores. **The server maps line indices to timestamps and computes the final score**, so totals are reproducible:

```text
score = round(
  0.35 * retention +
  0.20 * hook +
  0.15 * payoff +
  0.10 * pacing +
  0.10 * emotion +
  0.05 * clarity +
  0.05 * rewatch
)
```

- `retention` is the predicted average view-through for a cold viewer; it carries the most weight.
- `hook`, `retention`, `payoff`, `pacing`, and `clarity` are hard gates. A clip with no payoff or missing context is rejected, not rounded up.
- `rewatch` uses the heatmap when available; otherwise it blends the model estimate with audio energy and the job is marked **low confidence**.
- Subscores are clamped to 0–100 and rounded.
- Titles, captions, and hashtags are sanitized and length-limited server-side.

### Selection

- Returns **up to 10** clips. Only clips that pass the retention gates are eligible.
- Every clip must be a complete, self-contained arc: cold-open hook, a turn, and a payoff before the end.
- Length is not a penalty. A complete 30–50s arc that lands its payoff is preferred over a rushed shorter cut, and the judge does not reject clips merely for exceeding 30s; `too_long` applies only above 59.9s or when a clip is genuinely padded or repetitive.
- Selected clips may not overlap by more than 1 second. There is no overlap or nested-window fallback.
- If 7 clips pass, the job completes with 7 and says so. If zero pass, the job fails with a clear **no strong moments** message.
- A transcript-aware judge pass ranks survivors by “would a cold viewer watch to the end?”, rejects incomplete arcs, and removes duplicate stories. If the judge is disabled or fails, the score order and gates still apply.
- Missing heatmap or audio energy lowers signal confidence; a smaller-than-10 result does not.

### Rendering

All three formats are rendered for every clip:

| Format | Output |
| --- | --- |
| Vertical | 1080×1920. `VERTICAL_MODE=blur` puts the full frame over a blurred background; `crop` center-crops. |
| Landscape | 1920×1080 with letterboxing, never stretched. |
| Original | Source dimensions, no crop. |

- Retention edit: trims leading/trailing silence and keeps 0.08s of speech padding. In speech-dense clips it keeps natural pauses up to 2.5s and cuts longer internal gaps while retaining a short 0.8s pause around the cut. In low-speech action clips (under 60% speech), internal gaps are preserved as visual action and only the edges are trimmed. Adds 0.2s fades at both ends.
- H.264, CRF 20, `yuv420p`, `+faststart`
- AAC 192 kbps, loudness normalized to **−14 LUFS**
- Optional burned-in captions generated as ASS, grouped by word timestamps when available and remapped to the edited timeline
- If caption burn-in fails, the clip is retried without captions instead of failing the job
- Thumbnails are extracted at 640×360

---

## API

| Method | Route | Purpose |
| --- | --- | --- |
| `POST` | `/api/jobs` | Validate a URL, fetch metadata, create and enqueue a job |
| `GET` | `/api/jobs/:id` | Job, video, and clips as JSON |
| `GET` | `/api/jobs/:id/events` | SSE progress stream |
| `POST` | `/api/jobs/:id/cancel` | Cancel a queued or running job |
| `POST` | `/api/jobs/:id/retry` | Re-run a failed or canceled job |
| `GET` | `/api/clips/:id` | Single clip metadata |
| `GET` | `/api/clips/:id/download?format=vertical` | MP4 with HTTP range support; add `download=1` for attachment |
| `GET` | `/api/clips/:id/thumb` | JPEG thumbnail |
| `GET` | `/api/health` | Dependency health check |

Create a job:

```bash
curl -X POST http://localhost:3000/api/jobs \
  -H "Content-Type: application/json" \
  -d '{"url":"https://www.youtube.com/watch?v=dQw4w9WgXcQ","lengthPreset":"auto","captionsEnabled":true}'
```

Errors are structured:

```json
{ "error": { "code": "VIDEO_TOO_LONG", "message": "Videos longer than 3 hours are not supported yet." } }
```

---

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `DATABASE_URL` | empty | Empty = PGlite. Production: `postgresql://…` |
| `PGLITE_DIR` | `.data/pglite` | Local embedded database directory |
| `REDIS_URL` | empty | Empty = in-process queue. Production: `redis://…` |
| `LLM_API_KEY` | — | Required for scoring |
| `LLM_BASE_URL` | `https://api.openai.com/v1` | Any OpenAI-compatible endpoint |
| `LLM_MODEL` | `gpt-4.1-mini` | Must support JSON responses |
| `LLM_REASONING_EFFORT` | empty | Optional `low`, `medium`, or `high`. Set `low` for reasoning models such as Gemini 3 to avoid spending the output budget on thinking tokens. |
| `WHISPER_API_KEY` | falls back to LLM key | Used only without captions |
| `WHISPER_MODEL` | `whisper-1` | |
| `ENABLE_JUDGE_PASS` | `true` | Second LLM ranking pass |
| `FFMPEG_PATH` / `FFPROBE_PATH` | `ffmpeg` / `ffprobe` | Absolute path if not on `PATH` |
| `YTDLP_PATH` | auto | Auto-detects `yt-dlp`, then `python -m yt_dlp` |
| `YTDLP_COOKIES_FILE` | — | Netscape cookies file for age-gated public videos |
| `STORAGE_DRIVER` | `local` | `local` or `s3` |
| `MEDIA_DIR` | `.data/media` | Local media root |
| `S3_ENDPOINT` / `S3_REGION` / `S3_BUCKET` | — | S3 or R2 |
| `MAX_VIDEO_DURATION_S` | `10800` | Maximum source length. The landing page and job errors show the active value. |
| `MIN_VIDEO_DURATION_S` | `90` | Minimum source length. |
| `RATE_LIMIT_PER_HOUR` | `5` | Per IP, in-memory (use Redis/edge limits when scaling) |
| `JOB_RETENTION_HOURS` | `24` | Cleanup window |
| `CAPTION_FONT` | `Arial` | Must exist on the render machine |
| `VERTICAL_MODE` | `blur` | `blur` or `crop` |
| `VIDEO_ENCODER` | `libx264` | `libx264`, or `h264_qsv` for Intel Quick Sync. Falls back to `libx264` automatically. |

---

## Testing

```bash
npm run typecheck
npm test
npm run check        # both
```

Tests cover:

- YouTube URL parsing, SSRF host allowlist, live/private/age/duration rejection
- The exact retention-first virality formula, clamping, heatmap math, keyword scoring
- Line-index trim mapping, quality gates, no-padding selection, overlap rejection, judge ordering
- Timeline coverage when the heatmap is concentrated in one region
- Silence trimming, dead-air cuts, merge thresholds, full-window fallback
- WebVTT parsing, rolling-caption de-duplication, word timestamps
- Storage path traversal protection and utility formatting

There is no mocked happy-path test that claims a real clip was rendered. Rendering requires FFmpeg and is exercised through the live pipeline.

---

## Retention and cleanup

- Work directories are deleted in a `finally` block, even when a job fails.
- Source video and audio are removed when the job ends.
- `npm run cleanup` deletes jobs, clips, and media older than `JOB_RETENTION_HOURS`.
- Docker Compose runs cleanup hourly.

Run it manually or from cron:

```bash
npm run cleanup
```

---

## Security and guardrails

- **SSRF boundary:** only allowlisted YouTube hosts and 11-character video IDs are accepted.
- **No shell interpolation:** every subprocess uses an argument array with `shell: false`.
- **No DRM or paywall bypass:** private, members-only, age-restricted, live, and unavailable videos are rejected.
- **Secrets stay server-side:** API keys are never included in client bundles.
- **Zod at every boundary:** request bodies, LLM JSON, and persisted JSON are validated.
- **Idempotent jobs:** duplicate execution is skipped; retries reset clips and progress.
- **Rate limiting:** per-IP job creation, in-memory by default.
- **Structured logs:** job ID, stage, timings, and error codes; no API keys.
- **24-hour retention:** no permanent hosting of full source videos.

---

## Known limitations

- **All three formats are rendered eagerly.** The product brief allows on-demand exports; rendering everything up front makes downloads instant and lets the app delete the source immediately. It costs more CPU per job.
- **Face-aware vertical framing is not implemented.** `blur` keeps the full frame visible over a blurred background; `crop` is a center crop. Auto-reframing around faces is a future improvement.
- **English captions are prioritized.** Other languages fall back to Whisper, which can transcribe many languages but is not explicitly validated yet.
- **The judge pass is optional and best-effort.** If it fails, the retention gates and score order still decide the result.
- **Rate limiting is per-process.** Use a shared store (Redis or an edge limiter) before running multiple app replicas.
- **Scores are editorial estimates.** They are consistent and auditable, not guarantees of views.

---

## Troubleshooting

**“FFmpeg is not installed”** — install FFmpeg, or set an absolute `FFMPEG_PATH` and `FFPROBE_PATH`. Run `npm run doctor`.

**“yt-dlp is not installed”** — install it with pip, or set `YTDLP_PATH` to the executable. The app also tries `python -m yt_dlp`.

**“LLM_NOT_CONFIGURED”** — add `LLM_API_KEY` to `.env.local` and restart.

**“The LLM API key was rejected”** — the key is invalid, revoked, or belongs to a different provider. Replace `LLM_API_KEY` (and check `LLM_BASE_URL` / `LLM_MODEL`) and retry.

**“Could not download the video audio” / `DOWNLOAD_FAILED`** — YouTube may have blocked the media request. Retry in a minute. If it keeps failing, update yt-dlp and optionally set `YTDLP_COOKIES_FILE` to a Netscape-format cookies file. The app already retries captions, audio, and video with fallback formats.

**“No captions were found”** — add `WHISPER_API_KEY` (or an LLM key that supports audio transcriptions).

**Progress sits at 18% for a long time** — the job is downloading audio and transcribing 10-minute chunks with Whisper. Long videos can take several minutes. Progress now advances per chunk; if the job fails, the error names the stage.

**Job stuck in “Queued”** — with Redis, start `npm run worker`. Without Redis, the job runs in the Next.js process, so keep `npm run dev` alive. Restarting the local server marks queued and running jobs failed with `SERVER_RESTARTED`; open the job and click **Retry**.

**“Lost connection to the server”** — the browser could not reach the Next.js process. Check that exactly one server is running on port 3000. The job page keeps polling and reconnects the event stream automatically once the server is back.

**PGlite lock errors / “ViralCut cannot start”** — only one process may open `.data/pglite`, and the app now enforces it. A second server exits with the PID of the process holding the database. Stop that process instead of starting a second server. If the reported PID is definitely gone, delete `.data/pglite.lock` and start again. Use Redis + Postgres when you need separate web and worker processes.

**Port already in use** — stop the server that is already running instead of starting a second one on another port. On Windows: `Get-NetTCPConnection -LocalPort 3000 | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ }`. On macOS/Linux: `lsof -ti :3000 | xargs kill`.

---

## Project layout

```
src/app/                 Next.js pages and API routes
src/components/          UI primitives, landing form, job view, clip modal
src/lib/                 env, db, youtube, ytdlp, transcript, audio,
                         scoring, analysis, llm, render, storage, queue, pipeline
worker/index.ts          BullMQ worker entry point
scripts/doctor.ts        Environment check
scripts/cleanup.ts       24-hour retention job
tests/                   Unit tests (vitest)
```

---

## License

Private project. Only process videos you have the right to reuse.
