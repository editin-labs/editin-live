<p align="center">
  <a href="https://editin.app/?utm_source=github&utm_medium=readme&utm_campaign=editin-live"><img src="docs/assets/editin-logo.png" alt="Editin" width="64" height="64"></a>
</p>

<h1 align="center">editin-live</h1>

<p align="center">
  <strong>Go live. Get an edited video back.</strong><br>
  editin-live edits your live stream while you talk. About a minute after you end, your edited video is ready: no dead air, no long pauses, no "um"s, no retakes, with captions and chapters.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-FFA800" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/price-free-2ea44f" alt="Free">
  <a href="#use-editin-live-from-claude-cursor-or-another-ai-agent-mcp"><img src="https://img.shields.io/badge/MCP-server-111111" alt="MCP server"></a>
  <img src="https://img.shields.io/badge/runs-locally-111111" alt="Runs locally">
</p>

<p align="center">
  <img src="docs/assets/hero.svg" alt="editin-live: a person talks to a camera on a live stream; while the stream runs, the dead air, pauses, filler words and retakes are marked; about a minute after the stream ends, the edited video with captions and chapters is ready" width="100%">
</p>

<p align="center">
  <a href="#quick-start"><strong>Quick start</strong></a> ·
  <a href="#how-do-i-edit-a-live-stream-while-it-runs">Edit a live stream</a> ·
  <a href="#how-do-i-change-the-captions-and-the-look">Captions and look</a> ·
  <a href="#what-does-it-cut">What it cuts</a> ·
  <a href="#use-editin-live-from-claude-cursor-or-another-ai-agent-mcp">MCP for AI agents</a> ·
  <a href="#faq">FAQ</a>
</p>

---

## What is editin-live?

editin-live is a free, open source **live stream editor**. You give it the link of your live stream. While you talk, it records the stream, writes down every word, and finds what to cut. When you end the stream, it only has the last minute left to do, so your edited video is ready about a minute later:

- **No dead air.** It cuts the silent start, the long pauses and the setup talk ("can you hear me?").
- **No "um"s, no retakes.** It cuts filler words, words said twice, and the first try when you say a sentence again.
- **Captions in your style.** It burns in word-by-word captions (bold, clean or karaoke, in your colours and font) and also writes an SRT file.
- **Your brand.** A brand file adds your watermark, intro and outro, and a small zoom on every other cut makes the jump cuts look edited.
- **Chapters and a title.** It writes YouTube chapters and a title for the edited video.
- **Same format.** Your 16:9 stream stays 16:9, at the same size. Nothing is cropped.

It is cheap. All the cuts come from the audio and the word timings, with no AI. Only the chapters and the title use **one** AI call, which costs less than $0.001. Local transcription is free.

### Who is it for?

- **Streamers** who want a clean video of each stream to post on YouTube, with no editing.
- **Founders and teams** who go live for updates, demos and launches.
- **Podcasters and webinar hosts** who stream and want the episode ready when they end.
- **Teachers and course creators** who teach live.
- **Developers and AI agents** who need a live edit step that they can call from code or MCP.

## Quick start

You need [Node.js](https://nodejs.org) 20 or later, [pnpm](https://pnpm.io), and three free tools:

```bash
brew install yt-dlp ffmpeg whisper-cpp    # macOS. On Linux, use your package manager.
```

Get editin-live:

```bash
git clone https://github.com/editin-labs/editin-live.git
cd editin-live
pnpm install
pnpm cli doctor          # checks your setup and tells you what is missing
```

Go live, then give it your stream link:

```bash
pnpm cli "https://www.twitch.tv/yourchannel"
```

```text
Live. This stream keeps no past, so the edit starts from now.
● Live  1:38 recorded · 1:25 ready to edit  · Ctrl-C to end and edit
● Live  2:49 recorded · 2:35 ready to edit  · Ctrl-C to end and edit
Stream ended. 3:26 recorded, 2:35 already transcribed.

Backstab Build Breakdown
3:26 raw  →  2:43 edited  (21% cut, 13 cuts)

Chapters
   0:00  What is a backstab build
   0:44  Opening with cheap shot
   1:39  Intermission and reactions

  editin-live-out/yourchannel-edit/backstab-build-breakdown.mp4
  editin-live-out/yourchannel-edit/backstab-build-breakdown.srt
  editin-live-out/yourchannel-edit/backstab-build-breakdown.chapters.txt
```

This is a real run on a live Twitch stream. The edit was ready 78 seconds after the stream ended.

> The first run downloads a small Whisper model (148 MB) to `~/.editin-live/models`. This happens one time only.

### Chapters and the title (optional)

The cuts need no AI. Only the chapters and the title use one model call. Put one key in a `.env` file in the `editin-live` folder, or use Ollama for free:

| Option | `.env` line | Cost for each stream |
|---|---|---|
| OpenRouter (recommended) | `OPENROUTER_API_KEY=...` | Less than $0.001 |
| Anthropic Claude | `ANTHROPIC_API_KEY=...` | Less than $0.002 |
| OpenAI | `OPENAI_API_KEY=...` | Low |
| Groq | `GROQ_API_KEY=...` | Low |
| Ollama (local) | No key. Run `ollama pull qwen3:4b` | Free |
| No chapters | Add `--no-chapters` | Free, no model call |

## How do I edit a live stream while it runs?

1. Go live on YouTube or Twitch.
2. Run `pnpm cli "<your stream link>"`.
3. Talk. The tool records and transcribes every minute.
4. End your stream, or press Ctrl-C. The edited video is ready about a minute later.

- **YouTube Live** keeps the past of a stream, so editin-live starts from the beginning even if you start it late. Use `--rewind 600` to start only 10 minutes back.
- **Twitch** keeps no past, so editin-live starts from the moment that you run it. Start it when you go live.
- To record for a fixed time, add `--duration 3600` (one hour).

If YouTube asks you to "confirm you're not a bot", set `EDITIN_COOKIES_FROM_BROWSER=chrome` (or `firefox`, `safari`) so that yt-dlp uses your browser's sign-in.

## Can it edit a recording too?

Yes. Give it a link to a past stream or video, or a file on your computer:

```bash
pnpm cli "https://www.youtube.com/watch?v=VIDEO_ID"
pnpm cli ~/Movies/my-recording.mp4
```

To change how tight the edit is:

```bash
pnpm cli my-video.mp4 --max-pause 1.2    # keep more of the natural pauses
pnpm cli my-video.mp4 --no-fillers       # keep the "um"s
pnpm cli my-video.mp4 --no-retakes       # keep every take
```

## How do I change the captions and the look?

Pick a caption style:

```bash
pnpm cli <link> --captions bold       # default: large, the spoken word in colour
pnpm cli <link> --captions clean      # smaller subtitles on a soft dark box
pnpm cli <link> --captions karaoke    # big, 3 words at a time, the spoken word in colour
pnpm cli <link> --captions none       # no burned captions (the SRT file is still written)
```

Change the colours, the font and the position:

```bash
pnpm cli <link> --highlight-color "#FFA800" --caption-font ~/Fonts/Inter-Bold.ttf --caption-position middle
```

Add `--caption-box` to put a soft dark box behind any style. It is the easiest to read on busy footage. The captions use Inter, which ships with editin-live (SIL Open Font License), so they look the same on every computer.

Every other cut gets a small zoom, so the jump cuts look edited. Use `--no-zoom` to turn it off.

### A brand file for your channel

Put an `editin-live.json` file in the folder where you run editin-live. Each edit then uses your look:

```json
{
  "captions": { "style": "karaoke", "font": "fonts/MyBrand-Bold.ttf", "highlight": "#FFA800", "position": "bottom", "box": true },
  "watermark": { "image": "logo.png", "position": "top-right", "width": 8, "opacity": 0.85 },
  "intro": "intro.mp4",
  "outro": "outro.mp4",
  "zoom": true
}
```

File paths are relative to the brand file. Flags win over the brand file. The intro moves the captions and the chapters, so they stay in sync.

editin-live checks the brand file before the edit starts, and stops with a clear error if a value is wrong:

- Colours are `#RRGGBB`.
- `captions.style` is `bold`, `clean`, `karaoke` or `none`. `captions.position` is `bottom`, `middle` or `top`. `captions.size` is 1 to 20 (a percent of the video height).
- `watermark.position` is `top-right`, `top-left`, `bottom-right` or `bottom-left`. `watermark.opacity` is 0 to 1. `watermark.width` is 1 to 50 (a percent of the video width).
- `zoom` is `true`, `false` or `{ "amount": 1 to 2 }`.
- The font is a `.ttf` file. The watermark is a `.png`, `.jpg`, `.jpeg` or `.webp` file. The intro and the outro are `.mp4`, `.mov`, `.m4v`, `.mkv` or `.webm` files. Each file must exist.

The flags get the same checks.

Want more styles, B-roll and brand templates that you change in an editor? [Open the edit in Editin](https://editin.app/?utm_source=github&utm_medium=readme&utm_campaign=editin-live-captions).

## Open the edit in Editin

[Editin](https://editin.app/?utm_source=github&utm_medium=readme&utm_campaign=editin-live-send) is the paid app from the makers of editin-live. Send an edit there to change it in an editor:

- Restyle the captions: Editin makes captions from the word times, so you can change the font, the colours and the place.
- Put a brand template on the video.
- Add B-roll, images, texts and sounds.
- Post the video to your channels.

1. Make an API key in Editin: Settings > API keys (https://editin.app/settings/api-keys).
2. Put it in your environment or in `.env`: `EDITIN_API_KEY=ek_...`
3. Add `--to-editin` to the edit:

```bash
editin-live talk.mp4 --to-editin
```

The edit then has no burned captions in the MP4, because Editin draws them. At the end, the tool prints `Opened in Editin: <link>`.

To send an earlier edit, give its output folder: `editin-live send ./editin-live-out/talk-edit`. That MP4 usually shows its captions, so Editin adds none. If you made the edit with `--no-captions`, add `--editable-captions`. `--editin-brand <id>` and `--editin-folder <id>` put the video in a brand or a folder. Agents use the `send_to_editin` MCP tool. It sends only the edits that the MCP server made (an `edit_id`, or an `out_dir` in `~/.editin-live/edits`).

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

editin-live has an [MCP](https://modelcontextprotocol.io) server. Your AI assistant can edit your stream for you. Ask it, for example:

> "I'm live now at twitch.tv/mychannel. Edit the stream, and when I say stop, give me the video and the chapters."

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

The MCP server reads local video files only from `~/Movies`, `~/Downloads` and `~/Desktop`. To allow other folders, set `EDITIN_LIVE_INPUT_DIRS` in the MCP config to a list of folders (split by `:` on macOS and Linux, `;` on Windows). The server never reads files in dot folders (such as `~/.ssh`) or in `~/Library`, also when `EDITIN_LIVE_INPUT_DIRS` names them. The CLI reads any file that you give it.

The MCP server does not read `editin-live.json` from its folder. To give it a brand file, set the full path in the `EDITIN_LIVE_BRAND` env var of the MCP config, for example `"EDITIN_LIVE_BRAND": "/Users/you/brand/editin-live.json"`.

| Tool | What it does |
|---|---|
| `edit_video` | Starts to edit a live stream (or a recording, or a local file). Returns the files when it is done, or an `edit_id`. |
| `get_edit` | Gives the status of an edit: minutes recorded and transcribed, then the MP4, SRT, chapters and title. |
| `stop_edit` | Ends the live recording. The edit is ready about a minute later. |

## How it works

```mermaid
flowchart LR
  A[Your live stream] --> B[Recorder<br>a file that grows]
  B --> C[Every minute:<br>transcribe the new part<br>Whisper]
  C --> D[Stream ends]
  D --> E[Real silences<br>ffmpeg]
  D --> F[Cut plan<br>rules, no AI]
  D --> G[Chapters + title<br>one AI call]
  E --> F
  F --> H[One render pass<br>cuts + captions]
  G --> I[MP4 + SRT +<br>chapters]
  H --> I
```

1. **Record.** The tool copies your stream into one file that it can read while it grows.
2. **Transcribe while you talk.** Every minute, Whisper turns the new audio into words with exact times. It runs on your computer.
3. **When the stream ends.** The tool transcribes the last minute, measures where the audio is really silent, and plans the cuts with simple rules. No AI.
4. **Chapters.** One AI call reads the edited transcript and writes chapters and a title.
5. **Render.** One ffmpeg pass cuts the video, burns in the captions, and keeps the original size and format.

## Options

```text
pnpm cli <stream link|video link|file> [options]

  --duration <s>       Live: end the recording after s seconds (else when the stream ends or on Ctrl-C)
  --rewind <s>         Live: start s seconds back (YouTube keeps the past; default: from the start)
  --max-pause <s>      Make silences longer than this shorter (default 0.7)
  --no-fillers         Keep "um" and "uh"
  --no-retakes         Keep retakes (a sentence said again)
  --captions <style>   bold (default), clean, karaoke or none (the SRT file is always written)
  --highlight-color <c>  The colour of the spoken word, for example #FFA800
  --caption-color <c>  The text colour
  --caption-font <f>   A .ttf font file
  --caption-position <p>  bottom (default), middle or top
  --caption-box        A soft dark box behind the captions (on by default for clean)
  --no-zoom            No zoom on every other cut
  --watermark <image>  A logo in the top right corner
  --intro <video>      A video before the edit
  --outro <video>      A video after the edit
  --brand <file>       A brand file (default: editin-live.json in this folder)
  --no-chapters        No chapters or title (no model call)
  --keep-work          Keep the .work folder (the download and the audio pieces) after the edit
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
Yes. It is open source under the MIT license. With local Whisper, it costs nothing to run. With a cloud model for the chapters, one stream costs less than one cent.

**Which live platforms does it work with?**
YouTube Live and Twitch are tested. Other platforms that [yt-dlp](https://github.com/yt-dlp/yt-dlp) reads as a live HLS stream should work.

**How soon is the edit ready after I end?**
About a minute for a short stream: the transcript is already done, so only the last minute, the chapters and the render are left. The render time grows with the length of the stream.

**Can I start it after I went live?**
On YouTube, yes: it reads the stream from the start. On Twitch, it starts from the moment that you run it.

**Is it an open source alternative to Descript, Gling, Recut or TimeBolt?**
Yes, for the main job: it removes silences, filler words and retakes, and adds captions. The difference is that editin-live does it while you are live, on your own computer, with no upload and no subscription.

**Does it make Shorts or vertical clips?**
No. editin-live edits your full stream and keeps its format.

**Does it need a GPU?**
No. On a Mac with Apple Silicon, whisper.cpp uses the GPU on its own. On other computers, use a cloud transcriber (Groq is cheap) if local transcription cannot keep up with the stream.

**Why does it miss some "um"s?**
Local Whisper often leaves filler words out of the transcript. Use `--transcriber deepgram` to catch more of them.

**Are there limits?**
Yes, so that one link cannot fill your disk. A recording can be up to 4 hours and 4 GB, and a link must be one video (not a playlist). A live recording stops after 6 hours: set `EDITIN_LIVE_MAX_HOURS` for a longer one. The MCP server runs up to 2 edits at the same time. When an edit is done, editin-live deletes its `.work` folder; use `--keep-work` to keep it.

**Can it read a stream on my own network?**
Not by default. editin-live does not read links to this computer or to a private network (for example 127.0.0.1, 192.168.x.x or 169.254.169.254), so a link from an agent or a web page cannot reach your local services. yt-dlp and ffmpeg send their requests through a small guard proxy on 127.0.0.1, so redirects, media links in pages and HLS segments get the same check. To edit a stream on your own network, set `EDITIN_LIVE_ALLOW_PRIVATE_LINKS=1`. Local files work as usual.

**Can I use it in my own app?**
Yes. The engine is the package `@editin/live-core` in `packages/core`. Call `liveEdit(url, options)` for a stream, or `edit(input, options)` for a recording.

## Use it in a responsible way

Edit only streams and footage that you own or have permission to use. Obey the terms of each site.

## Want more than a clean edit?

editin-live is made by [Editin](https://editin.app/?utm_source=github&utm_medium=readme&utm_campaign=editin-live). Read more about how to [edit live streams automatically](https://editin.app/tools/auto-edit-live-streams?utm_source=github&utm_medium=readme&utm_campaign=editin-live-tool). Editin turns what you say on stream into polished explainer videos with your brand, and can publish them for you.

More free tools from Editin: [editin-news](https://github.com/editin-labs/editin-news) searches a video archive in plain words and cuts the first version of a news package, and [editin-record](https://github.com/editin-labs/editin-record) lets Claude record a clean demo of your web app.

## Project layout

```text
packages/core   The engine: live recorder, transcription, cut plan, chapters, render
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

- a live preview of the cuts while you stream
- timeline export (FCPXML, Premiere XML, EDL)
- soft cuts (short crossfades) and zoom cuts
- more caption presets

## License

[MIT](LICENSE) © Editin. The footage in the hero image is from [Pexels](docs/assets/HERO.md). The Inter font in `packages/core/assets/fonts` is © The Inter Project Authors, under the [SIL Open Font License](packages/core/assets/fonts/Inter-LICENSE.txt).
