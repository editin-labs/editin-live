# editin-live in Editin: the integration plan

Status: proposal, 2026-11-27. Prices were checked on 2026-11-27 (sources in each table).
Scope: how the open source tool editin-live (`@editin/live-core`, CLI, local UI, MCP server) fits into
editin.app: the hosted free tool, the upsell, the work in the app, distribution, and the risks.

The plan follows the app rules in `app/CLAUDE.md`:

- The API comes first. Each action gets an API route and an MCP tool in the same change.
- Every model call goes through the model gateway (`packages/models`).
- Every paid step has an idempotency key and a usage event. A failed job refunds its credits.
- All UI is designed with Arc. No `useEffect`, and no backdrop blur.

---

## 1. Cost per stream hour

### 1.1 What one hour costs, by step

Assumptions for one hour of source (live or VOD):

- Audio only for the transcript: about 128 kbit/s, or about 58 MB.
- The LLM reads 20 windows of 180 s, with some context overlap. That is about 45k input tokens and 8k output tokens.
- The engine renders 10 clips of about 45 s each at 720x1280, with burned captions.

| Step | Hosted (editin.app worker) | Self-hosted (CLI / local UI) | Source |
|---|---|---|---|
| Probe + audio ingest (yt-dlp, ffmpeg) | about $0.004 (0.1 vCPU-hour; ingress is free) | $0 (the user's machine) | AWS Fargate ARM about $0.032 per vCPU-hour (estimate) |
| Transcription: **Groq whisper-large-v3-turbo** | **$0.04** | $0.04 with the user's Groq key, or $0 with whisper.cpp | [Groq STT docs](https://console.groq.com/docs/speech-to-text) |
| Transcription: Cloudflare Workers AI whisper turbo | about $0.03 (free: about 215 min/day) | same | [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) |
| Transcription: Deepgram Nova-3 prerecorded / streaming | $0.258 / $0.288 (PAYG, promo price) | same | [Deepgram pricing](https://deepgram.com/pricing) |
| Transcription: OpenAI gpt-4o-mini-transcribe / whisper-1 | $0.18 / $0.36 | same | [OpenAI pricing](https://developers.openai.com/api/docs/pricing) |
| Transcription: AssemblyAI STT-3.7 / streaming | $0.21 / $0.30 | same | [AssemblyAI pricing](https://www.assemblyai.com/pricing) |
| Transcription: ElevenLabs Scribe (the app's current STT) | $0.20 (list price); the app registry has $0.40 | same | [ElevenLabs API pricing](https://elevenlabs.io/pricing/api), `packages/models/src/registry.ts` |
| Moment finder: **deepseek/deepseek-v4.1-flash** (OpenRouter) | about $0.01 ($0.14 in / $0.42 out per 1M) | same, or $0 with Ollama | OpenRouter `/api/v1/models`, 2026-11-27 |
| Moment finder: Claude Haiku 5.5 | about $0.01 ($0.10 in / $0.50 out per 1M, prompts under 100k) | same | [Claude pricing](https://platform.claude.com/docs/en/about-claude/pricing) |
| Clip render (10 clips, ffmpeg libx264 veryfast, 720p) | about $0.005 (about 0.13 vCPU-hour) plus video section download (about 170 MB ingress, free) | $0 | estimate |
| Storage + download of clips (about 100 MB) | about $0.01 on S3 with egress; about $0.002 on R2 | $0 | S3 $0.023/GB-month, egress about $0.09/GB |
| **Total with the recommended defaults** | **about $0.07 per stream hour** | **$0 to $0.05** | |
| Total with Deepgram instead of Groq | about $0.29 | | |

Notes:

- The LLM cost stays near $0.01 for each hour with either model. Reasoning tokens can double it. Set `maxTokens` and keep a cap of $0.03 for each hour.
- The price of `deepseek-v4.1-flash` in `packages/models/src/registry.ts` ($0.0209 in / $0.891 out) does not agree with the live OpenRouter list ($0.14 / $0.42). Update the registry before the cost tracking of this tool starts. The snapshot `deepseek-v4.1-flash-1017` costs $0.30 / $1.20. Use the exact model ID.
- Compute numbers are estimates. Measure them on the worker in stage L1 (see section 4), and replace this table with the measured values.

### 1.2 Recommended default provider for each step

| Step | Hosted default | Fallback | Self-hosted default |
|---|---|---|---|
| Transcription | Groq whisper-large-v3-turbo | Cloudflare Workers AI whisper turbo, then Deepgram Nova-3 | whisper.cpp (no key). Groq if `GROQ_API_KEY` is set |
| Moment finder | deepseek/deepseek-v4.1-flash through the gateway (OpenRouter) | anthropic/claude-haiku-5.5 | the user's key (OpenRouter, Anthropic, OpenAI) or Ollama |
| Render | ffmpeg in the worker | none | ffmpeg on the user's machine |

Important limit: the Groq Developer plan allows **7,200 audio-seconds each hour and 28,800 each day** (20 requests a minute).
That is 2 hours of audio each hour, and 8 hours each day, for the whole account.
The hosted tool must ask Groq for a higher limit before launch, or send the overflow to Cloudflare or Deepgram.
The engine already has one `Transcriber` interface, so a fallback chain is a small adapter.

### 1.3 Free tier limits (cap: $0.05 for each visitor job)

| Limit | Value | Cost effect |
|---|---|---|
| Source length (VOD) | first 60 min of audio | at most about $0.05 |
| Live | 15 min rewind + 15 min live watch, then the job stops | at most about $0.035 |
| Rendered clips | 3 clips, 720p, with a watermark | about $0.002 |
| Moments shown | all moments as cards (title, hook, times); 3 render free | no extra cost |
| Jobs for each visitor | 2 each day (IP hash + visitor ID), 1 at a time | |
| All visitors | 40 jobs each hour, 300 each day (the same `counters()` shape as `LIMITS` in `free-tools.ts`) | at most about $15 each day |
| Same link again in 24 h | the cached job (no new cost) | $0 |
| Kill switch | env `LIVE_TOOL_OPEN=false`, plus a model budget tag `feature=live-to-shorts` | |

The free tier is about 600 times cheaper than a competitor minute.
For example, OpusClip Starter is $15 a month for about 150 minutes, which is about $6 for each hour.

---

## 2. Time to value: the hosted page flow

Page: `editin.app/tools/live-to-shorts`. There is no sign-up. The target is the first moment in about 30 s and the first MP4 in about 60 s.

| # | What the visitor sees | What the system does | Target time from the click |
|---|---|---|---|
| 1 | One field and one button (the Arc 56px pill): "Paste a live stream or video link". Two example links under it | Turnstile runs in the background (invisible mode) when the page loads | 0 s (before the click) |
| 2 | The button changes to "Starting". The source card shows with a skeleton | `POST /v1/public/tools/live`: Turnstile check, limits, cache lookup, enqueue `live-watch` with a high priority | under 1 s |
| 3 | Title, site, "Live now" or the length | Worker: `probe()` (`yt-dlp -J`). First event `source` | 3 to 8 s |
| 4 | "Reading the last 15 minutes" with a progress bar | Live: audio of the rewind window from the HLS DVR. VOD: the first 180 s chunk first, then the rest in parallel | 8 to 15 s |
| 5 | Transcript lines fill in, live | Groq transcribes the first chunk (about 1 to 2 s for 3 min of audio). Event `transcript` | 12 to 20 s |
| 6 | **First moment card**: title, hook, score, and a player that plays the source at that time (YouTube or Twitch embed with a start time) | LLM on the first window. Event `moment` | **20 to 30 s** |
| 7 | The card shows "Making the clip" with a percent | `renderMoment()` for the top moment: downloads only that section, crops to 9:16, burns the captions | 30 to 60 s |
| 8 | **The vertical MP4 plays in the card**, with Download and "Edit in Editin" | Upload to storage. Event `rendered` | **about 60 s** |
| 9 | More moments come in. A live job keeps going for 15 min | One new window every 180 s (live), or all the chunks (VOD) | 60 s and later |
| 10 | After 3 clips: "Get all clips in HD, without the mark" | The upsell (section 3) | |

Rules that keep the time low:

- `live-watch` jobs get their own worker slot pool and a high `priority`. They never wait behind explainer jobs.
- The worker renders the top moment at once (`autoRender` for the first moment only). It renders the others when the visitor asks, up to 3.
- The page shows each step as it happens (SSE). A visitor never looks at a spinner with no text.
- Errors are clear and come early. For example: "This stream is private", "This site asks for a sign-in", or "This link has no audio". The probe step finds them in under 8 s.

---

## 3. Upsell into Editin

### 3.1 Free vs. paid

| | Free (no account) | Free with email | Editin account (credits) | "Live" plan (proposal) |
|---|---|---|---|---|
| Sources | 1 link; VOD 60 min; live 15 + 15 min | same | any length; live until stopped | same |
| Moments | all, as cards | all + the list by email | all | all |
| Rendered clips | 3, 720p, watermark | 3 | all, 1080p, no watermark | all |
| Captions | burned, one style | same | caption styles from the brand template | same |
| Edit | no | no | opens in the Editin editor (`add_captions` items you can change) | same |
| Post and schedule | no | no | `schedule_videos`, `post_video` (TikTok, YouTube, Instagram) | same |
| Channel watcher (auto start when the channel goes live) | no | no | yes, with credits | 2 channels included |
| MCP / API | the open source MCP server (local) | | the Editin MCP tools (section 4) | same |
| Keeps clips | 24 h | 7 days | while the account is active | same |

### 3.2 The moments where Editin asks for sign-in

The page asks for an email (not a sign-in) for the full moment list. This is the same lead step as the other free tools (`saveLead`, table `free_tool_emails`, tool `live-to-shorts`).

The page asks for sign-in only at these moments:

1. The visitor asks for a 4th clip, HD, or a clip with no watermark.
2. The visitor clicks "Edit in Editin" on a clip.
3. The visitor clicks "Post to TikTok / Shorts" or "Schedule".
4. A live job reaches 15 minutes: "Keep watching this stream". The stream keeps running for 5 min after the click, so no moment is lost during the sign-in.
5. The visitor clicks "Watch my channel" (the channel watcher).

Each prompt says what the visitor keeps: "Your clips come with you."

### 3.3 The claim flow (the visitor job moves to the account)

1. `POST /v1/public/tools/live` makes a `live_watches` row with `user_id = null` and a random claim token. The row keeps the SHA-256 of the token. The browser keeps the token in `localStorage` and in the URL fragment of the result page.
2. The job row (`jobs.user_id`) is null. The assets go under `visitors/<watchId>/…` in storage.
3. The visitor signs in with Clerk. The return URL is the result page.
4. The web app sends `POST /v1/live/claims { watchId, token }`. The API checks the hash and that `user_id` is still null. In one transaction, it then:
   - sets `live_watches.user_id` and `workspace_id`,
   - sets `jobs.user_id`,
   - sets `assets.user_id` and `workspace_id` for the clips (the storage keys stay the same).
5. If the visitor asked for an action before the sign-in (the action in 3.2), the web app does it now.
6. PostHog: `identify()` on the same browser joins the visitor's distinct ID to the user. The event `live_claimed` has the watch ID.
7. A claim is possible for 7 days. After that, the sweeper deletes the visitor clips.

### 3.4 Pricing in Editin credits

Real values today (`packages/credits/src/index.ts`, `apps/api/src/billing.ts`):

- 1 credit = $0.10 (`CREDIT_USD`).
- A fast render costs 3 credits (`perRender`). A chat edit costs 1 credit (`perEdit`). The sign-up grant is 0.
- Plans: Starter $50 = 600 credits, Pro $100 = 1,300 credits, Scale $250 = 3,500 credits. Top-up: $25 = 250 credits.

Proposal:

| Item | Credits | Our cost | Margin |
|---|---|---|---|
| Live watch or VOD clip job, each started stream hour, all clips in 1080p included (up to 20 each hour) | **5** ($0.50) | about $0.07 to $0.10 | about 80 % |
| Clip to Editin video (`clip_to_video`) | 0 | storage only | |
| Fast render of an edited clip | 3 (the current `perRender`) | as today | as today |
| Chat edit | 1 (as today) | as today | as today |
| Channel watcher | 0 for the watcher; each stream that it starts costs 5 credits each hour | | |

- The worker charges each started hour with `credits.charge(userId, 5, "live:<watchId>:h<n>", …)`. The key makes each charge happen once.
- The job stops when the balance is too low and tells the user. A failed hour refunds with `credits.refund(key)`.
- Add `perLiveHour` to `pricing()`, so that `get_credits` and the web app show the price.
- At 5 credits, one hour costs $0.50. OpusClip costs about $6 an hour. The cheap price is the message: "an hour of stream for 50 cents".

Possible "Live" plan:

| Plan | Price | Credits | What it gives |
|---|---|---|---|
| Live | $19 / month | 230 (about 46 stream hours) | 2 channel watchers, auto post of the top clip, everything in the table above |

- The plan gives 12 credits for each dollar, the same as Starter. It does not give a better rate.
- To add it, add an entry to `PLANS` in `apps/api/src/billing.ts` and run `stripe:setup`.
- Decision for the owner: a separate plan, or only credits on the current plans (section 9).

---

## 4. What Editin must add

Size: S = up to 1 day, M = 2 to 4 days, L = 1 to 2 weeks. Order: the stage (L1 first).

| # | Change | Files / packages | Size | Stage |
|---|---|---|---|---|
| 1 | **Engine as a dependency.** Add `@editin/live-core` to the worker. Give the engine an option for extra yt-dlp arguments: the worker image has no Deno, and the app passes `--js-runtimes node` (see `recreate.ts`). The engine `probe()` does not pass it now. Pin yt-dlp in the image (it takes `latest` now) | `apps/worker/package.json`, `infra/docker/worker.Dockerfile`, `editin-live/packages/core/src/ingest/probe.ts` | S | L1 |
| 2 | **Adapters to the model gateway.** `Transcriber` and `Llm` from the engine call the gateway, so that each call writes a usage event. Add a Groq provider (`groq/whisper-large-v3-turbo`, $0.04/3600 for each second) and a fallback chain. Fix the deepseek price in the registry | `packages/models/src/providers/groq.ts` (new), `packages/models/src/registry.ts`, `packages/models/src/gateway.ts`, `apps/worker/src/handlers/live/adapters.ts` (new) | M | L1 |
| 3 | **Job type `live-watch`.** `JOBS.liveWatch`, `LiveWatchJobData { watchId, url, rewindS, maxSeconds, maxMoments, renderTop, watermark }`. The handler runs `watch()` and maps each `JobEvent` to `job.progress({ step, percent, message })`. The moment, transcript and clip payloads go in `job_events.data` (the column exists). The workDir goes in `tmpdir()`, and the handler deletes it at the end. The job needs its own slot pool and a long `expireInSeconds` for live. `stop` uses an `AbortSignal` from a stop flag in the watch row | `packages/jobs/src/definitions.ts`, `apps/worker/src/handlers/live-watch.ts` (new), `apps/worker/src/index.ts`, `apps/worker/src/sweeper.ts` | M | L1 |
| 4 | **Tables.** `live_watches` (id, job_id, user_id null, workspace_id, visitor_hash, claim_token_hash, url, source jsonb, status, stop_requested, expires_at), `live_clips` (id, watch_id, moment jsonb, words jsonb, asset_id, srt_asset_id, project_id null), `live_channels` (for #9). Write a migration | `packages/db/src/schema.ts`, `packages/db/drizzle/*` | M | L1 |
| 5 | **API routes.** Public: `GET /v1/public/tools/live` (open, site key), `POST /v1/public/tools/live` (Turnstile, `visitorGate`, limits, 24 h cache by the normalized URL), `GET /v1/public/live/{id}` and `GET /v1/public/live/{id}/events` (SSE; the access check uses the claim token, because `canSee()` in `routes/jobs.ts` only knows owners and admins), `POST /v1/public/live/{id}/render` (up to 3), `POST /v1/public/live/{id}/email` (lead). Signed in: `POST /v1/live/watches`, `GET /v1/live/watches/{id}`, `POST /v1/live/watches/{id}/stop`, `POST /v1/live/claims` | `apps/api/src/routes/live.ts` (new), `apps/api/src/sse.ts`, `apps/api/src/app.ts` | L | L1 |
| 6 | **Free tool page `/tools/live-to-shorts`.** Arc design (56px pill, moment cards, a 9:16 player). SSE with `useSyncExternalStore`. Reuse `ToolGuide`, `Questions`, the Turnstile helper and `track()` from `free-tools/shared.tsx`. To prerender: add the route to `PRERENDERED` (`page-meta.ts`) **and** to the nginx regex (`web.nginx.conf`, line 59). Add the FAQ to `questions.ts` (`PAGE_QUESTIONS`) so that `prerender.mjs` writes `FAQPage`. Add links in `site-links.ts` and on the tools index | `apps/web/src/routes/free-tools/live-to-shorts.tsx` + `.module.css` (new), `apps/web/src/router.tsx`, `apps/web/src/page-meta.ts`, `apps/web/src/routes/free-tools/questions.ts`, `apps/web/src/site-links.ts`, `apps/web/src/routes/free-tools/index.tsx`, `infra/docker/web.nginx.conf` | M | L1 |
| 7 | **PostHog funnel events** (section 4.1) | `apps/api/src/routes/live.ts`, `apps/worker/src/handlers/live-watch.ts` (`capture` from `@editin/telemetry`), the web page (`track`) | S | L1 |
| 8 | **Attribution.** The hosted free clips get a small "editin.app" mark (`RenderOptions.watermark: true`). The open source CLI, UI and MCP link to editin.app with UTM tags (section 6) | `editin-live/packages/core` (the watermark text), `editin-live/packages/cli`, `apps/ui`, `README.md` | S | L1 |
| 9 | **Clip to Editin video.** Make a 9:16 project (the same logic as `POST /v1/projects/blank`). Add the clip MP4 as one video item that fills the frame. Add `add_captions` with the clip words (times moved to the clip start). Add a `renders` row that points to the same file, so a post needs no new render (the same pattern as `tiktok-import.ts`) | `apps/api/src/routes/live.ts`, `apps/worker/src/handlers/live-clip-import.ts` (new, or inline in the API), `packages/jobs/src/definitions.ts` | M | L2 |
| 10 | **Visitor claim** (section 3.3), plus the sweeper for clips that nobody claims | `apps/api/src/routes/live.ts`, `apps/worker/src/sweeper.ts`, the web page | S | L2 |
| 11 | **Credits.** `perLiveHour` in `pricing()`. The worker charges each started hour, refunds failed hours, and stops on a low balance. `get_credits` shows the price | `packages/credits/src/index.ts`, `apps/worker/src/handlers/live-watch.ts`, `apps/api/src/routes/credits.ts`, `apps/api/src/mcp.ts` | S | L2 |
| 12 | **Editin MCP tools** (in the same change as their routes): `watch_live_stream(url, rewind_minutes?, max_minutes?, brand_id?)` gives the watch ID and the page link. `list_live_clips(watch_id)` gives the moments with times, titles, hooks and clip links. `stop_live_watch(watch_id)`. `clip_to_video(clip_id, brand_id?, folder_id?)` gives the project ID and the Director link. Add one short line to `INSTRUCTIONS`, a test in `app.test.ts`, and update the tool list test | `apps/api/src/mcp.ts`, `apps/api/src/app.test.ts` | M | L2 |
| 13 | **9:16 reframe.** v1 (in the engine, open source): a centre crop, or "fit" with a padded background. v2: face and speaker tracking (a detector at 2 fps, a smoothed crop path, ffmpeg `crop` with expressions), also in the engine. In Editin, the clip item keeps the crop, so the user can move it in the editor | `editin-live/packages/core/src/render/*`, `packages/editor` (crop of a video item, if it is missing) | L | L2 (v1), L3 (v2) |
| 14 | **Channel watcher.** Twitch: EventSub `stream.online` webhook (no user authorization needed; condition `broadcaster_user_id`). YouTube: a WebSub subscription to the channel feed, then `videos.list` (1 unit) checks `liveStreamingDetails`. The feed does not promise an event when a stream starts, so also poll `videos.list` every 5 min for channels with a scheduled stream. When the channel goes live, enqueue `live-watch` for the owner | `apps/api/src/routes/live-channels.ts` (new; webhook and WebSub callbacks), `apps/api/src/env.ts` (Twitch app secret, a WebSub secret), `packages/db/src/schema.ts` (`live_channels`), `apps/worker/src/sweeper.ts` (renew the subscriptions) | L | L3 |
| 15 | **Live plan** (if the owner agrees): an entry in `PLANS`, `stripe:setup`, and the plan card | `apps/api/src/billing.ts`, the billing page | S | L3 |
| 16 | **llms.txt and the docs** on editin.app (section 6) | `apps/web/public/llms.txt` | S | L1 |

### 4.1 PostHog funnel events

| Event | Where | Properties |
|---|---|---|
| `live_tool_viewed` | web | `utm_source`, `utm_medium`, `referrer` |
| `live_job_started` | api | `kind` (live/vod), `site`, `cached`, `caller` (visitor/user/mcp) |
| `live_first_transcript` | worker | `ms` from the click |
| `live_first_moment` | worker | `ms` |
| `live_first_clip` | worker | `ms` |
| `live_job_failed` | worker | `reason` (the `ProbeError.reason`: login, private, bad-link, unknown) |
| `live_clip_downloaded` | web | `index`, `watermark` |
| `free_tool_unlocked` (exists) | api | `tool: "live-to-shorts"` |
| `live_signin_prompted` / `live_signin_clicked` | web | `reason` (hd, edit, post, keep_watching, channel) |
| `live_claimed` | api | `watch_id`, `minutes_since_start` |
| `live_clip_to_editor` | api | `source` (web/mcp) |
| `live_hour_charged` | worker | `credits`, `plan` |

Funnel: viewed → job started → first clip → sign-in clicked → claimed → clip to editor → first paid hour.
The two numbers to watch are the median `live_first_clip.ms` (target: 60 s or less) and claimed ÷ started.

---

## 5. How the worker uses the open source package

| Option | For | Against | Choice |
|---|---|---|---|
| **npm dependency** (`@editin/live-core`, exact version) | Clean Docker builds. A clear version for each deploy. The same code that users run | It needs a publish step and a compiled `dist` | **Yes** |
| git submodule | No publish | It breaks the pnpm lockfile and the Docker build context. Easy to forget an update | No |
| Vendored copy | Fast fixes in the app | The fork drifts. Fixes do not go back to users | No |

Rules:

1. The core package publishes compiled JS and `.d.ts` files. Today `main` points at `./src/index.ts`. Change it before the first npm release.
2. Editin owns the `@editin` scope on npm. It publishes with npm provenance from a GitHub Action in the editin-live repo.
3. The app pins an exact version (`"@editin/live-core": "0.3.1"`, no `^`). Renovate or a manual update raises it.
4. The core follows semver. A change in `types.ts` (`Transcriber`, `Llm`, `JobEvent`, `Job`) is a major version before 1.0 too, because the app depends on it.
5. Local development: `pnpm link` or a `file:../editin-live/packages/core` override in the app. Never commit the override.
6. License: MIT. Editin can use the package in the closed app. The app keeps the MIT notice (a `THIRD_PARTY_NOTICES` entry). Outside contributions come in under MIT. Editin needs no CLA, because it never relicenses the core.
7. The core gets no Editin-only code: no credits, no storage, no claim, no Editin URLs except the attribution link. The app adds those through the adapter interfaces.
8. The engine has no telemetry by default. An opt-in flag can send anonymous counts. The README says so.

---

## 6. AEO/GEO plan (assistants and search find and recommend the tool)

### 6.1 README shape (the GitHub repo is the main page that assistants read)

1. One sentence that answers the question: "editin-live turns a live stream or video link into short vertical clips with captions. Free and open source (MIT). CLI, local UI and MCP server."
2. Quick start in 3 lines: `npx editin-live <url>`, then `npx editin-live ui`. A link: "Try it in the browser with no install: editin.app/tools/live-to-shorts?utm_source=github&utm_medium=readme&utm_campaign=editin-live".
3. A 10-second GIF: paste, moment card, clip.
4. "Use it from Claude, Cursor or any MCP client", with copy-paste config for Claude Code, Claude Desktop and Cursor.
5. A table: supported sites (YouTube, Twitch, Kick and others through yt-dlp), live vs. VOD, and the providers with their cost per hour (section 1).
6. An honest comparison table: editin-live, OpusClip, Klap, Vizard, StreamLadder, Eklipse (price, free tier, live support, open source).
7. A FAQ in question form. Assistants quote these. Examples: "How do I clip a Twitch stream automatically?", "Is there a free OpusClip alternative?", "Does it work with a live YouTube stream?", "How much does it cost per hour?"
8. "Made by Editin": one line, with a UTM link to editin.app.

### 6.2 llms.txt and machine-readable files

- editin.app: add a "Free tools" section to `apps/web/public/llms.txt` with `[Live to Shorts](https://editin.app/tools/live-to-shorts): …`, and a link to the GitHub repo. Spec: [llmstxt.org](https://llmstxt.org/) (H1, blockquote summary, H2 lists of links, an "Optional" section).
- Add a Markdown copy of the tool page at `/tools/live-to-shorts.md`, as the spec suggests.
- In the repo: `llms-install.md` (the Cline marketplace asks for it) and `server.json` (for the official MCP registry).

### 6.3 MCP registries

| Registry | How to list |
|---|---|
| Official MCP registry (registry.modelcontextprotocol.io, preview) | `mcp-publisher init` makes `server.json`. Add `mcpName` to the npm `package.json`. `mcp-publisher login github` (namespace `io.github.editin-labs/…`), or DNS auth for `app.editin/…`. Then `mcp-publisher publish`. [Quickstart](https://github.com/modelcontextprotocol/registry/blob/main/docs/modelcontextprotocol-io/quickstart.mdx) |
| Glama | Indexes GitHub repos. Claim the server at glama.ai/mcp/servers with GitHub OAuth. Do this first: awesome-mcp-servers needs the Glama link |
| punkpeye/awesome-mcp-servers (about 98.5k stars) | A PR that adds one line in alphabetical order, with a badge or a link to the Glama listing |
| mcp.so | The form at mcp.so/submit, or a GitHub issue |
| mcpservers.org | The form at mcpservers.org/submit (free, up to 2 weeks; $39 for a 24 h review) |
| Docker MCP catalog | A PR to github.com/docker/mcp-registry. Docker builds and signs the image |
| Cline marketplace | An issue at github.com/cline/mcp-marketplace with the repo, a 400x400 PNG logo and `llms-install.md` |
| PulseMCP | Takes servers from the official registry (direct submissions were reported paused in Sep 2026; not confirmed) |
| Smithery | `smithery mcp publish` or the dashboard. A third-party report says the hosted proxy closed in Oct 2026; not confirmed |

The Editin MCP server (the paid one, with the new live tools) is a separate listing: a remote server under the same namespace.

### 6.4 The editin.app page

- `/tools/live-to-shorts` is prerendered, with the title "Live stream to Shorts: free AI clips with captions | Editin".
- The page has `FAQPage` schema from `questions.ts`. Add `SoftwareApplication` schema in `prerender.mjs` (`offers.price: 0`, `applicationCategory: MultimediaApplication`, a `sameAs` link to the GitHub repo).
- The FAQ answers the questions that people ask assistants: Twitch, YouTube Live, Kick, cost, "is it free", "open source", "how long does it take", "can I edit the clips".
- Links: the tools index, the footer, and the "find clips" page (`/tools/find-clips-in-a-video`), which gets a "From a live stream?" link.
- Focus on editin.app only (not editin.io).

### 6.5 GitHub topics and npm keywords

`live-stream`, `livestream`, `twitch`, `youtube-live`, `kick`, `clips`, `video-clipper`, `shorts`, `youtube-shorts`, `tiktok`, `reels`, `short-form-video`, `captions`, `subtitles`, `whisper`, `ffmpeg`, `yt-dlp`, `mcp`, `mcp-server`, `opus-clip-alternative`.

### 6.6 Launch posts (one week, one demo video for all)

| Day | Where |
|---|---|
| 1 | Show HN ("Show HN: editin-live – paste a stream link, get vertical clips (MIT)"); X and LinkedIn with the demo |
| 2 | Reddit: r/selfhosted, r/LocalLLaMA (the whisper.cpp + Ollama path, $0), r/Twitch and r/NewTubers (read each sub's self-promotion rules first) |
| 3 | Product Hunt |
| 4 | dev.to or a blog post: "What it costs to clip one hour of stream: $0.07", with the cost table |
| 5 | MCP communities (Discord, the registries above), awesome lists (`awesome-mcp-servers`, `awesome-ffmpeg`, `awesome-whisper`) |

Open source competitors to beat on clarity (GitHub stars on 2026-11-27): mutonby/openshorts (about 9.95k, MIT, has an MCP server), Anil-matcha/AI-Youtube-Shorts-Generator (about 6.6k), modelscope/FunClip (about 6.6k), ClipsAI/clipsai (about 670, inactive). None of their READMEs mention live streams or Twitch. **Live input is the open slot.**

---

## 7. Risks

| Risk | Effect | What to do |
|---|---|---|
| **YouTube terms.** The YouTube ToS forbid download "except as expressly authorized" and access "using any automated means" without permission ([terms](https://www.youtube.com/static?template=terms)). The Twitch ToS have a similar ban on automated access (the exact current text is not confirmed) | Account blocks, IP blocks, a legal letter. The hosted tool carries more risk than the local CLI | The hosted tool only processes links that the visitor pastes, and keeps clips for a short time. The terms of use say that the visitor must own the content or have the rights. Ask the owner to get legal advice before launch. The channel watcher works only for channels that the user connects and owns (verify with Twitch or YouTube OAuth) |
| **Copyright of other people's streams** | DMCA notices against Editin as the host of the clips | A DMCA page and a contact. Remove clips fast. Keep free clips for 24 h only. The watermark and the page copy say "your stream". The paid channel watcher needs ownership |
| **DVR limits** | YouTube: the DVR is a creator setting; for streams over 12 h, the rewind can be limited. Twitch: most viewers have no rewind (Stream Rewind is a partial rollout), so the 15 min rewind often does not exist | The probe reports what is possible. Without DVR, the job starts at "now", and the page says "Clips start from now; the first moment comes in about 3 min". For Twitch, the page offers the VOD link after the stream |
| **Abuse and cost** | Long or many jobs, scripted use, many visitors at once | Turnstile, limits for each visitor and for all visitors, a cap on minutes for each job, the 24 h cache, a model budget tag, the `LIVE_TOOL_OPEN` kill switch, a separate slot pool, the Groq account limit (section 1.2) |
| **yt-dlp breakage** | YouTube changes break download about every 1 to 2 months (PO tokens, SABR-only formats, 403 errors; the issues #17647 and #17989 in Sep and Nov 2026). Since 2025.11.12, yt-dlp needs a JS runtime for YouTube | Pin the yt-dlp version in the image and update it each week (a CI job runs a smoke test on 3 known links first). Add `--js-runtimes node` or install Deno. An alarm on `live_job_failed` with `reason=login`. A clear error for the visitor |
| **Datacenter IPs blocked by YouTube** ("sign in to confirm") | The hosted probe fails, but the local CLI works | Measure it in L1. If it happens often, use a residential egress proxy for the probe and the audio only, and tell visitors that the CLI runs on their own connection |
| **Long live jobs in pg-boss** | A job that runs for hours holds a slot and can expire | A long `expireInSeconds`, a heartbeat, `job.progress` at least once each minute, and a sweeper that ends jobs with no heartbeat |
| **Open source gives away the product** | Users self-host and never pay | The open part is the engine. The paid part is the account work: edit, brand templates, post, schedule, the channel watcher with no machine running. This is the upsell in section 3 |

---

## 8. Stages

| Stage | Delivers | Done when |
|---|---|---|
| L1 | Changes 1–8 and 16: the free hosted page, VOD and live, 3 clips, leads, funnel | A visitor with no account gets a captioned 9:16 clip in 60 s or less, with a median measured on 20 links |
| L2 | Changes 9–13 v1: claim, credits, clip to Editin video, MCP tools, centre crop | A visitor signs in, the clips move to the account, one clip opens in the editor and posts. An agent does the same with the MCP tools |
| L3 | Changes 13 v2, 14, 15: speaker reframe, channel watcher, Live plan | A connected Twitch channel goes live and clips appear in the account with no click |

---

## 9. Open decisions for the owner

1. **Price:** 5 credits ($0.50) for each stream hour, or a different number? Do clips count separately?
2. **Live plan:** a separate $19 plan, or only credits on Starter, Pro and Scale?
3. **Free tier:** 3 clips with a watermark and 60 min of VOD. Is that enough to show the value? Is the email step worth the friction here?
4. **Hosted legal position:** accept any public link (the visitor confirms rights), or only links to channels the visitor owns? Get legal advice before launch.
5. **Groq:** ask for a higher limit (paid tier), or start with Cloudflare Workers AI as the hosted default?
6. **Proxy:** pay for a residential proxy if YouTube blocks the worker IPs?
7. **npm scope and repo:** publish as `@editin/live-core` under the editin-labs GitHub org? Which registry namespace: `io.github.editin-labs/…` or the domain `app.editin/…`?
8. **Watermark text:** "editin.app" or "Made with editin-live"? Where in the frame?
9. **Telemetry in the open source tool:** none, or opt-in anonymous counts?
10. **Kept time for free clips:** 24 h, or 7 days after an email?

---

## 10. What this plan could not confirm

- Groq free-tier limits. The page shows the Developer plan base limits (7.2k audio-seconds each hour).
- Fireworks Whisper prices, and AssemblyAI Slam-1 (not on the price page).
- The OpusClip credit counts (third-party blogs), Vizard paid prices, and Eklipse free-tier limits.
- The exact current Twitch ToS text, and the Twitch Stream Rewind details.
- The Smithery proxy shutdown and the PulseMCP pause (third-party reports).
- The compute and storage costs in section 1 are estimates. Stage L1 measures them.
