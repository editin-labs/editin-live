<p align="center">
  <a href="https://editin.app/?utm_source=github&utm_medium=readme&utm_campaign=editin-live"><img src="docs/assets/editin-logo.png" alt="Editin" width="64" height="64"></a>
</p>

<h1 align="center">editin-live</h1>

<p align="center">
  <strong>Talk to a camera. Get an edited video back.</strong><br>
  Go live or record yourself. editin-live cuts the dead air, the long pauses, the "um"s and the retakes, burns in captions, writes chapters, and gives you a clean edited video.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-FFA800" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/price-free-2ea44f" alt="Free">
  <a href="#use-editin-live-from-claude-cursor-or-another-ai-agent-mcp"><img src="https://img.shields.io/badge/MCP-server-111111" alt="MCP server"></a>
  <img src="https://img.shields.io/badge/runs-locally-111111" alt="Runs locally">
</p>

<p align="center">
  <img src="docs/assets/hero.svg" alt="editin-live: a person talks to a camera on a live stream; the dead air, pauses, filler words and retakes are marked on the timeline; the result is an edited video with captions and chapters" width="100%">
</p>

<p align="center">
  <a href="#quick-start"><strong>Quick start</strong></a> ·
  <a href="#how-do-i-edit-a-live-stream-recording">Edit a live stream</a> ·
  <a href="#what-does-it-cut">What it cuts</a> ·
  <a href="#use-editin-live-from-claude-cursor-or-another-ai-agent-mcp">MCP for AI agents</a> ·
  <a href="#faq">FAQ</a>
</p>

---

## What is editin-live?

editin-live is a free, open source **video editor for people who talk to a camera**. You give it raw footage: a live stream, a vlog, a webinar, a podcast or a screen recording with your voice. It gives you back the same video, edited:

- **No dead air.** It cuts the silent start, the long pauses and the setup talk ("can you hear me?").
- **No "um"s, no retakes.** It cuts filler words, words said twice, and the first try when you say a sentence again.
- **Captions.** It burns in word-by-word captions and also writes an SRT file.
- **Chapters and a title.** It writes YouTube chapters and a title for the edited video.
- **Same format.** Your 16:9 video stays 16:9, at the same size. Nothing is cropped.

It is fast and cheap. In our test, 8 minutes of a raw live stream became a 6-minute edit in under 2 minutes on a laptop. It used **one** AI call, which cost less than $0.001. All the cuts come from the audio and the word timings. They do not use AI.

### Who is it for?

- **Streamers** who want a clean recording of each stream to post on YouTube.
- **Founders and teams** who record updates, demos and talks to camera.
- **Podcasters and webinar hosts** who want a tight episode without hours in an editor.
- **Teachers and course creators** who record lessons.
- **Developers and AI agents** who need an edit step that they can call from code or MCP.

## Quick start

You need [Node.js](https://nodejs.org) 20 or later, [pnpm](https://pnpm.io), and three free tools:

```bash
brew install yt-dlp ffmpeg whisper-cpp    # macOS. On Linux, use your package manager.
```

Get editin-live and edit your first video:

```bash
git clone https://github.com/editin-labs/editin-live.git
cd editin-live
pnpm install
pnpm cli doctor                         # checks your setup and tells you what is missing
pnpm cli ~/Movies/my-recording.mp4      # a local file
pnpm cli "https://www.youtube.com/watch?v=VIDEO_ID"   # or a link
```

```text
Stream Setup and Shoutouts
8:00 raw  →  6:21 edited  (21% cut, 78 cuts)

Chapters
   0:00  Starting the stream
   0:52  Fixing monetization settings
   2:00  Setting donation goals
   3:50  Shoutout to Taylor
   5:23  New camera and merch

  editin-live-out/raw-edit/stream-setup-and-shoutouts.mp4
  editin-live-out/raw-edit/stream-setup-and-shoutouts.srt
  editin-live-out/raw-edit/stream-setup-and-shoutouts.chapters.txt
  editin-live-out/raw-edit/edit.json
```

> The first run downloads a small Whisper model (148 MB) to `~/.editin-live/models`. This happens one time only.

### Chapters and the title (optional)

The cuts need no AI. Only the chapters and the title use one model call. Put one key in a `.env` file in the `editin-live` folder, or use Ollama for free:

| Option | `.env` line | Cost for each video |
|---|---|---|
| OpenRouter (recommended) | `OPENROUTER_API_KEY=...` | Less than $0.001 |
| Anthropic Claude | `ANTHROPIC_API_KEY=...` | Less than $0.002 |
| OpenAI | `OPENAI_API_KEY=...` | Low |
| Groq | `GROQ_API_KEY=...` | Low |
| Ollama (local) | No key. Run `ollama pull qwen3:4b` | Free |
| No chapters | Add `--no-chapters` | Free, no model call |

## How do I edit a live stream recording?

When your stream ends, give editin-live the link of the recording (YouTube, Twitch VOD, or any site that [yt-dlp](https://github.com/yt-dlp/yt-dlp) reads):

```bash
pnpm cli "https://www.youtube.com/watch?v=STREAM_ID"
```

The tool downloads the recording, finds the cuts, and renders the edited video with captions and chapters. For a 1-hour stream, expect a few minutes on a laptop.

Edit while you stream is next on the list: the tool will find the cuts during the stream, so the edit is ready a minute after you end.

## How do I remove silences and "um"s from a video automatically?

```bash
pnpm cli my-video.mp4
```

That is all. To change how tight the edit is:

```bash
pnpm cli my-video.mp4 --max-pause 1.2    # keep more of the natural pauses
pnpm cli my-video.mp4 --no-fillers       # keep the "um"s
pnpm cli my-video.mp4 --no-retakes       # keep every take
```

## What does it cut?

| Cut | How it finds it | AI? |
|---|---|---|
| Dead air at the start and the end | Before the first word, after the last word | No |
| Long pauses | Real silence in the audio (ffmpeg), longer than `--max-pause` | No |
| "Um", "uh", "erm" | The word timings of the transcript | No |
| A word said twice ("the the") | The word timings of the transcript | No |
| Retakes | A sentence, then the same sentence again soon after: the tool keeps the second try | No |
| Setup talk | "Can you hear me?", "Is this on?" in the first minutes | No |

Each kept word has a small safety margin, so a cut never takes speech. `edit.json` lists every cut, with its time and its reason, so you can check or undo it.

## Use editin-live from Claude, Cursor or another AI agent (MCP)

editin-live has an [MCP](https://modelcontextprotocol.io) server. Your AI assistant can edit a video for you. Ask it, for example:

> "Edit my stream from yesterday and give me the chapters: https://youtube.com/watch?v=..."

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
| `edit_video` | Edits a talk to camera (a link or a local file). Returns the MP4, the SRT, the chapters and the title. |
| `get_edit` | Gives the status and the files of an edit that is still running. |

## How it works

```mermaid
flowchart LR
  A[Live stream recording<br>or video file] --> B[Transcript with<br>word times<br>Whisper]
  A --> C[Real silences<br>ffmpeg]
  B --> D[Cut plan<br>rules, no AI]
  C --> D
  B --> E[Chapters + title<br>one AI call]
  D --> F[One render pass<br>cuts + captions]
  E --> G[MP4 + SRT +<br>chapters]
  F --> G
```

1. **Transcript.** Whisper turns the audio into words with exact times. It runs on your computer.
2. **Silences.** ffmpeg measures where the audio is really silent.
3. **Cut plan.** Simple rules decide what to cut: long silences, filler words, words said twice, retakes and setup talk. No AI.
4. **Chapters.** One AI call reads the edited transcript and writes chapters and a title.
5. **Render.** One ffmpeg pass cuts the video, burns in the captions, and keeps the original size and format.

## Options

```text
pnpm cli <link|file> [options]

  --max-pause <s>      Make silences longer than this shorter (default 0.7)
  --no-fillers         Keep "um" and "uh"
  --no-retakes         Keep retakes (a sentence said again)
  --no-captions        Do not burn captions into the video (the SRT file is still written)
  --no-chapters        No chapters or title (no model call)
  --transcriber <t>    whisper (local, free), groq, openai or deepgram
  --llm <p:model>      For example openrouter:deepseek/deepseek-v4.1-flash or ollama:qwen3:4b
  --language <code>    Spoken language, for example en
  --out <dir>          Output folder (default ./editin-live-out/<name>-edit)

Other commands:
  pnpm cli mcp         Start the MCP server (stdio)
  pnpm cli doctor      Check your setup
```

### Transcription

| Option | How to turn it on | Cost for each hour of audio |
|---|---|---|
| whisper.cpp (default) | Nothing to do | Free, runs on your computer |
| Groq | `GROQ_API_KEY=...` | About $0.04 |
| Deepgram | `DEEPGRAM_API_KEY=...` | About $0.26. It finds the most filler words |
| OpenAI | `OPENAI_API_KEY=...` | About $0.36 |

If you set a key, the tool uses that service: Groq first, then Deepgram, then OpenAI. Use `--transcriber` to choose one yourself. Prices change; check each provider's price page.

## FAQ

**Is editin-live free?**
Yes. It is open source under the MIT license. With local Whisper, it costs nothing to run. With a cloud model for the chapters, one video costs less than one cent.

**Is it an open source alternative to Descript, Gling, Recut or TimeBolt?**
Yes, for the main job: it removes silences, filler words and retakes from a talk to camera, and adds captions. It runs on your computer, with no upload and no subscription.

**Does it make Shorts or vertical clips?**
No. editin-live edits your full video and keeps its format.

**How long does an edit take?**
Under 2 minutes for 8 minutes of footage on a MacBook. Most of the time is the render.

**Does it need a GPU?**
No. On a Mac with Apple Silicon, whisper.cpp uses the GPU on its own. On other computers, use a cloud transcriber (Groq is cheap) if local transcription is slow.

**Why does it miss some "um"s?**
Local Whisper often leaves filler words out of the transcript. Use `--transcriber deepgram` to catch more of them.

**Can I check or change the cuts?**
Yes. `edit.json` lists each cut with its time and reason. Change the options and run it again. Timeline export for Premiere, Resolve and Final Cut is on the list.

**Can I use it in my own app?**
Yes. The engine is the package `@editin/live-core` in `packages/core`. Call `edit(input, options)`.

## Use it in a responsible way

Edit only footage that you own or have permission to use. Obey the terms of each site.

## Want more than a clean edit?

editin-live is made by [Editin](https://editin.app/?utm_source=github&utm_medium=readme&utm_campaign=editin-live). Editin turns what you say into polished explainer videos with your brand, and can publish them for you.

## Project layout

```text
packages/core   The engine: ingest, transcription, cut plan, chapters, render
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

- edit while you stream
- timeline export (FCPXML, Premiere XML, EDL)
- soft cuts (short crossfades) and zoom cuts
- more caption styles

## License

[MIT](LICENSE) © Editin. The footage in the hero image is from [Pexels](docs/assets/HERO.md).
