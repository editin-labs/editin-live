<p align="center">
  <a href="https://editin.app/?utm_source=github&utm_medium=readme&utm_campaign=editin-live"><img src="docs/assets/editin-logo.png" alt="Editin" width="64" height="64"></a>
</p>

<h1 align="center">editin-live</h1>

<p align="center">
  <strong>Turn a live stream into short clips while you are still live.</strong><br>
  Paste a YouTube or Twitch link. Click one button. Get vertical clips with captions for TikTok, YouTube Shorts and Instagram Reels.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-FFA800" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/price-free-FFA800" alt="Free">
  <a href="#use-editin-live-from-claude-cursor-or-another-ai-agent-mcp"><img src="https://img.shields.io/badge/MCP-server-111111" alt="MCP server"></a>
  <img src="https://img.shields.io/badge/runs-locally-111111" alt="Runs locally">
</p>

<p align="center">
  <img src="docs/assets/hero.svg" alt="editin-live: a live stream with chat plays; the best moments light up on its timeline with a score; each moment becomes a 9:16 clip with word captions for YouTube Shorts, TikTok and Instagram Reels" width="100%">
</p>

<p align="center">
  <a href="#quick-start"><strong>Quick start</strong></a> ·
  <a href="#how-do-i-make-clips-from-a-live-stream">Clip a live stream</a> ·
  <a href="#use-editin-live-from-claude-cursor-or-another-ai-agent-mcp">MCP for AI agents</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#faq">FAQ</a>
</p>

---

## What is editin-live?

editin-live is a free, open source **live stream clipper**. It watches a live stream or a past video and finds the moments that work alone as short clips. Then it cuts each moment into a **9:16 vertical video with word-by-word captions**, ready to post.

- **Live first.** It reads the last 15 minutes of a live stream at once, then it follows the stream. New moments arrive while you are live.
- **Fast.** The first moment shows in about 20 seconds. You do not wait for the stream to end.
- **One click.** Paste a link and click **Find clips**. The tool shows each moment first. It makes a clip only when you click **Make clip**.
- **Free and local.** It runs on your computer. Local Whisper and Ollama cost $0. Cloud models cost less than $0.01 for each video.
- **For AI agents.** An MCP server lets Claude, Cursor or any other MCP client clip videos and watch streams for you.

It works with YouTube Live, Twitch, past streams (VODs), podcasts, interviews, talks and webinars. It works with any link that [yt-dlp](https://github.com/yt-dlp/yt-dlp) can read.

### Why not a paid clip tool?

| | editin-live | Typical paid clip tools |
|---|---|---|
| Clips a stream **while it is live** | Yes | Usually after the stream ends |
| Price | Free | A monthly plan or credits |
| Where it runs | Your computer. You upload nothing | Their servers. You upload the video |
| Which AI model | Any: Claude, OpenRouter, OpenAI, Groq or local Ollama | Their model |
| AI agents (MCP) | Yes, 6 tools | Rarely |
| Open source | Yes, MIT | No |

### Who is it for?

- **Streamers** who want Shorts and TikToks from each stream, with no editor.
- **Podcasters and interviewers** who want the best minutes of each episode.
- **Marketing teams** who turn webinars, launches and talks into short videos.
- **Developers and AI agents** who need a clip tool that they can call from code or MCP.

## Quick start

You need [Node.js](https://nodejs.org) 20 or later, [pnpm](https://pnpm.io), and three free tools:

```bash
brew install yt-dlp ffmpeg whisper-cpp    # macOS. On Linux, use your package manager.
```

Get editin-live and open the page:

```bash
git clone https://github.com/editin-labs/editin-live.git
cd editin-live
pnpm install
pnpm cli doctor     # checks your setup and tells you what is missing
pnpm cli ui         # opens the page in your browser
```

Paste a link and click **Find clips**.

> The first run downloads a small Whisper model (148 MB) to `~/.editin-live/models`. This happens one time only.

### Choose a model for the moment finder

editin-live uses an AI model to find the best moments. Put one key in a `.env` file in the `editin-live` folder, or use Ollama for free:

| Option | `.env` line | Cost |
|---|---|---|
| OpenRouter (recommended) | `OPENROUTER_API_KEY=...` | Less than $0.001 for each call |
| Anthropic Claude | `ANTHROPIC_API_KEY=...` | Less than $0.002 for each call |
| OpenAI | `OPENAI_API_KEY=...` | Low |
| Groq | `GROQ_API_KEY=...` | Low |
| Ollama (local) | No key. Run `ollama pull qwen3:4b` | Free |

If you set more than one key, the tool uses the first one in this order: Anthropic, OpenRouter, Groq, OpenAI, Ollama. To choose a model yourself, set `EDITIN_LIVE_LLM=provider:model`, for example `EDITIN_LIVE_LLM=openrouter:deepseek/deepseek-v4.1-flash`.

## How do I make clips from a live stream?

1. Copy the link of the live stream (YouTube Live or Twitch).
2. Run `pnpm cli ui` and paste the link.
3. Click **Find clips**.

On YouTube, editin-live reads the last 15 minutes of the stream first. This takes about 40 seconds. Then it reads each new 3 minutes. Moments appear one by one. Click **Make clip** on the moments you want. Click **Stop** when you are done.

In the terminal:

```bash
pnpm cli "https://www.youtube.com/live/VIDEO_ID"
```

Press Ctrl-C to stop. The tool then asks which moments to render.

## How do I turn a YouTube video or a podcast into Shorts?

The same way. Paste the link of any past video:

```bash
pnpm cli "https://www.youtube.com/watch?v=arj7oStGLkU"
```

```text
 1  The Staircase Plan for a Thesis
    0:52 - 1:20  28 s  ·  score 76
    "But then came my 90-page senior thesis, a paper you're supposed to spend a year on."
    first moment in 20.4 s

 2  Best Thesis Ever Prank
    1:58 - 2:40  42 s  ·  score 92
    "I wrote 90 pages over 72 hours, pulling not one but two all-nighters"

Render which? (Enter = all, e.g. 1,3 or 2-4, n = none)
```

Your clips go to `./editin-live-out/<video-name>/clips/`. Each clip has an MP4 and an SRT file.

## How do I clip a Twitch stream?

Paste the Twitch link. Twitch does not keep a rewind of a live stream, so editin-live starts from the moment you click and tells you this. For a stream that ended, paste the link of the Twitch VOD. Then the tool reads the full stream.

## Use editin-live from Claude, Cursor or another AI agent (MCP)

editin-live has an [MCP](https://modelcontextprotocol.io) server. Your AI assistant can find moments, watch a live stream and render clips for you. Ask it, for example:

> "Find the 3 best clips in this stream and make vertical videos of them: https://youtube.com/live/..."

**Claude Code**

```bash
claude mcp add editin-live -e OPENROUTER_API_KEY=your-key -- pnpm --silent --dir /path/to/editin-live mcp
```

**Claude Desktop, Cursor, Windsurf and other clients.** Add this to the MCP settings file of your client:

```json
{
  "mcpServers": {
    "editin-live": {
      "command": "pnpm",
      "args": ["--silent", "--dir", "/path/to/editin-live", "mcp"],
      "env": { "OPENROUTER_API_KEY": "your-key" }
    }
  }
}
```

Change `/path/to/editin-live` to the folder where you cloned the repo.

| Tool | What it does |
|---|---|
| `clip_video` | Finds the best moments in a past video and returns them (start, end, title, hook, score). |
| `start_stream_watch` | Starts to watch a live stream. Returns a `job_id` at once. |
| `list_moments` | Gives the moments of a job. Use `since` to get only the new ones. |
| `render_clip` | Makes the 9:16 MP4 and the SRT of one moment. Returns the file paths. |
| `stop_stream_watch` | Stops a watch and keeps its moments. |
| `list_jobs` | Lists the jobs and their status. |

## How it works

```mermaid
flowchart LR
  A[Live stream<br>or video link] --> B[Audio only<br>yt-dlp + ffmpeg]
  B --> C[Transcript with<br>word times<br>Whisper]
  C --> D[Moment finder<br>AI model]
  D --> E[Moment cards<br>in about 20 s]
  E -- you click Make clip --> F[Cut only that part<br>9:16 crop + captions]
  F --> G[MP4 + SRT]
```

1. **Audio first.** The tool downloads only the audio, in pieces of a few minutes. Audio is small, so the first piece is ready in seconds.
2. **Transcript.** Whisper turns each piece into words with exact times. Transcription of the next piece starts while the model reads the current one.
3. **Moments.** An AI model reads the transcript in windows of 3 minutes that overlap. It finds the parts that work alone: a clear hook, a full thought and a payoff. Each moment gets a score from 0 to 100. A moment never cuts a word.
4. **Clips.** When you pick a moment, the tool downloads only those seconds of video. It crops the video to 9:16, burns in captions that highlight each spoken word, and saves an MP4 and an SRT.

## Options

```text
pnpm cli <url> [options]

  --auto               Render each moment when it is found; do not ask
  --max <n>            Stop after n moments
  --rewind <s>         Live: seconds of the recent past to read first (default 900)
  --window <s>         Live: seconds in each window (default 180)
  --aspect <a>         9:16 (default), 1:1 or 16:9
  --hd                 Render at 1920 px high (default 1280)
  --no-captions        Do not burn captions into the video
  --transcriber <t>    whisper (local, free), groq, openai or deepgram
  --llm <p:model>      For example openrouter:deepseek/deepseek-v4.1-flash or ollama:qwen3:4b
  --language <code>    Spoken language, for example en
  --out <dir>          Output folder (default ./editin-live-out/<slug>)
  --json               Print JSON lines of job events (for scripts)

Other commands:
  pnpm cli ui [--port 4317]            Open the local page
  pnpm cli render <folder> <n...>      Render moments from a saved job
  pnpm cli mcp                         Start the MCP server (stdio)
  pnpm cli doctor                      Check your setup
```

### Transcription

| Option | How to turn it on | Cost for each hour of audio |
|---|---|---|
| whisper.cpp (default) | Nothing to do | Free, runs on your computer |
| Groq | `GROQ_API_KEY=...` | About $0.04 |
| Deepgram | `DEEPGRAM_API_KEY=...` | About $0.26 |
| OpenAI | `OPENAI_API_KEY=...` | About $0.36 |

If you set a key, the tool uses that service: Groq first, then Deepgram, then OpenAI. Use `--transcriber` to choose one yourself. Prices change; check each provider's price page.

## FAQ

**Is editin-live free?**
Yes. It is open source under the MIT license. With local Whisper and Ollama, it costs nothing to run. With cloud models, one hour of stream costs a few cents.

**Is it an open source alternative to OpusClip, Klap or Vizard?**
Yes. It does the same main job: it finds the best moments in a long video and makes vertical clips with captions. It also works on live streams while they run. It runs on your computer, with no upload limits and no subscription.

**How long until I see the first clip?**
About 20 seconds to the first moment on a past video, on a normal laptop. On a YouTube live stream, the first moments come from the last 15 minutes of the stream. A clip takes about 20 to 60 seconds to render.

**Which sites does it work with?**
YouTube (videos, Shorts and live streams) and Twitch (live streams and VODs) are tested. Other sites that yt-dlp reads, for example Kick, X, Vimeo and podcast hosts, should work for past videos.

**Does it need a GPU?**
No. On a Mac with Apple Silicon, whisper.cpp uses the GPU on its own. On other computers, use a cloud transcriber (Groq is cheap) if local transcription is slow.

**Does the crop follow the speaker?**
Not yet. v0.1 uses one crop for each clip. Face tracking is next on the list.

**Can I use it in my own app?**
Yes. The engine is the package `@editin/live-core` in `packages/core`. Use `watch(url, options)` to get moments as events and `renderMoment(...)` to make a clip.

## Use it in a responsible way

Clip only content that you own or have permission to use. Obey the terms of each site and the rights of each creator. editin-live is a tool. You are responsible for what you clip and post.

## Want it done for you?

editin-live is made by [Editin](https://editin.app/?utm_source=github&utm_medium=readme&utm_campaign=editin-live). Editin can add your brand template, captions in your style, HD and auto-posting to TikTok, YouTube Shorts and Instagram Reels. It can also watch your channel and start by itself when you go live.

## Project layout

```text
packages/core   The engine: ingest, transcription, moment finder, render, pipeline
packages/cli    The editin-live command
packages/mcp    The MCP server
apps/ui         The local page (React)
docs/           Plans and assets
```

## Contribute

Issues and pull requests are welcome.

```bash
pnpm install
pnpm test          # all tests
pnpm typecheck
```

Some good first tasks:

- face tracking for the crop
- a rewind for live Twitch streams
- more caption styles
- a Docker image

## License

[MIT](LICENSE) © Editin. The footage in the hero image is from [Pexels](docs/assets/HERO.md).
