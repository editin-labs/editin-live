// Command line arguments. No deps: node:util parseArgs.

import { parseArgs } from "node:util";

export type ClipFlags = {
  out?: string;
  auto: boolean;
  max?: number;
  rewind?: number;
  window?: number;
  aspect: "9:16" | "1:1" | "16:9";
  hd: boolean;
  captions: boolean;
  transcriber?: string;
  llm?: string;
  json: boolean;
  language?: string;
};

export type Command =
  | { cmd: "clip"; url: string; flags: ClipFlags }
  | { cmd: "edit"; input: string; flags: ClipFlags; cut: { maxPause?: number; fillers: boolean; retakes: boolean; chapters: boolean; duration?: number; keepWork: boolean }; look: LookFlags; editin?: EditinFlags }
  | { cmd: "send"; target: string; editin: EditinFlags }
  | { cmd: "render"; workDir: string; targets: string[]; flags: ClipFlags }
  | { cmd: "mcp" }
  | { cmd: "doctor" }
  | { cmd: "ui"; port: number; open: boolean }
  | { cmd: "help" }
  | { cmd: "version" };

export class UsageError extends Error {}

/** Open in Editin: where the edit goes in the Editin app. */
export type EditinFlags = {
  brandId?: string;
  folderId?: string;
  /** send: the MP4 shows no captions, so Editin adds caption items that you can restyle. */
  editableCaptions?: boolean;
};

/** The look flags of an edit. The brand file is read later, so these win over it. */
export type LookFlags = {
  brand?: string;
  captions?: "bold" | "clean" | "karaoke" | "none";
  font?: string;
  color?: string;
  highlight?: string;
  position?: "bottom" | "middle" | "top";
  box?: boolean;
  zoom?: boolean;
  watermark?: string;
  intro?: string;
  outro?: string;
};
const PRESETS = ["bold", "clean", "karaoke", "none"] as const;
const POSITIONS = ["bottom", "middle", "top"] as const;
const HEX = /^#[0-9a-f]{6}$/i;

export const TRANSCRIBERS = ["whisper", "groq", "openai", "deepgram"] as const;
const ASPECTS = ["9:16", "1:1", "16:9"] as const;

export const HELP = `editin-live: go live, get an edited video back.

Usage
  editin-live <stream link> [options]         Edit a live stream while it runs; the edit is ready when you end (Ctrl-C)
  editin-live <video link|file> [options]     Edit a recording: cut dead air, pauses, "um"s and retakes; add captions and chapters
  editin-live ui [--port 4317]                Open the local web page
  editin-live mcp                             Start the MCP server (stdio) for AI agents
  editin-live doctor                          Check the tools and keys that editin-live uses
  editin-live send <out dir>                  Open an earlier edit in Editin (needs EDITIN_API_KEY)

Options
  --out <dir>          Output folder (default ./editin-live-out/<name>-edit)
  --duration <s>       Live: end the recording after s seconds (else when the stream ends or on Ctrl-C)
  --rewind <s>         Live: start s seconds back (YouTube keeps the past; default: from the start)
  --max-pause <s>      Make silences longer than this shorter (default 0.7)
  --no-fillers         Keep "um" and "uh"
  --no-retakes         Keep retakes (a sentence said again)
  --captions <style>   bold (default), clean, karaoke or none (the SRT file is always written)
  --caption-font <f>   A .ttf font file for the captions
  --caption-color <c>  The text colour, for example #FFFFFF
  --highlight-color <c> The colour of the spoken word, for example #FFA800
  --caption-position <p> bottom (default), middle or top
  --caption-box        A soft dark box behind the captions (on by default for clean)
  --no-zoom            No zoom on every other cut
  --watermark <image>  A logo in the top right corner
  --intro <video>      A video before the edit
  --outro <video>      A video after the edit
  --brand <file>       A brand file (default: editin-live.json in this folder, if there is one)
  --no-captions        Same as --captions none
  --no-chapters        No chapters or title (no model call)
  --keep-work          Keep the .work folder (the download and the audio pieces) after the edit
  --to-editin          After the edit, open it in Editin: restyle the captions, add a brand template, post
                       (the MP4 then has no burned captions: Editin adds captions you can change)
  --editin-brand <id>  The Editin brand for the video (with --to-editin or send)
  --editin-folder <id> The Editin folder for the video (with --to-editin or send)
  --editable-captions  send: the MP4 has no burned captions; Editin adds captions you can change
  --transcriber <t>    whisper (local, free), groq, openai or deepgram
  --llm <p:model>      For example openrouter:deepseek/deepseek-v4.1-flash or ollama:qwen3:4b
  --language <code>    Spoken language, for example en
  -h, --help           Show this help
  -v, --version        Show the version
`;

function num(name: string, v: string | undefined, min = 0): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min) throw new UsageError(`--${name} needs a number of ${min} or more (got "${v}")`);
  return n;
}

export function parseCli(argv: string[]): Command {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        out: { type: "string", short: "o" },
        auto: { type: "boolean" },
        max: { type: "string" },
        rewind: { type: "string" },
        window: { type: "string" },
        aspect: { type: "string" },
        hd: { type: "boolean" },
        "no-captions": { type: "boolean" },
        transcriber: { type: "string" },
        llm: { type: "string" },
        json: { type: "boolean" },
        language: { type: "string" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
        port: { type: "string" },
        "no-open": { type: "boolean" },
        "max-pause": { type: "string" },
        "no-fillers": { type: "boolean" },
        "no-retakes": { type: "boolean" },
        "no-chapters": { type: "boolean" },
        duration: { type: "string" },
        captions: { type: "string" },
        "caption-font": { type: "string" },
        "caption-color": { type: "string" },
        "highlight-color": { type: "string" },
        "caption-position": { type: "string" },
        brand: { type: "string" },
        "no-zoom": { type: "boolean" },
        "caption-box": { type: "boolean" },
        watermark: { type: "string" },
        intro: { type: "string" },
        outro: { type: "string" },
        "to-editin": { type: "boolean" },
        "editin-brand": { type: "string" },
        "editin-folder": { type: "string" },
        "editable-captions": { type: "boolean" },
        "keep-work": { type: "boolean" },
      },
    });
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e));
  }
  const { values: v, positionals: pos } = parsed;
  if (v.help) return { cmd: "help" };
  if (v.version) return { cmd: "version" };

  const aspect = (v.aspect ?? "9:16") as ClipFlags["aspect"];
  if (!ASPECTS.includes(aspect)) throw new UsageError(`--aspect must be one of ${ASPECTS.join(", ")}`);
  if (v.transcriber && !(TRANSCRIBERS as readonly string[]).includes(v.transcriber)) {
    throw new UsageError(`--transcriber must be one of ${TRANSCRIBERS.join(", ")}`);
  }
  if (v.llm && !/^[a-z0-9_-]+(:.+)?$/i.test(v.llm)) throw new UsageError(`--llm must look like provider:model`);
  const max = num("max", v.max, 1);
  const flags: ClipFlags = {
    out: v.out,
    auto: v.auto ?? false,
    max: max === undefined ? undefined : Math.floor(max),
    rewind: num("rewind", v.rewind),
    window: num("window", v.window, 10),
    aspect,
    hd: v.hd ?? false,
    captions: !v["no-captions"],
    transcriber: v.transcriber,
    llm: v.llm,
    json: v.json ?? false,
    language: v.language,
  };

  const [first, ...rest] = pos;
  if (!first) return { cmd: "help" };
  if (first === "mcp") return { cmd: "mcp" };
  if (first === "doctor") return { cmd: "doctor" };
  if (first === "ui") {
    const port = num("port", v.port, 0) ?? 4317;
    if (!Number.isInteger(port) || port > 65535) throw new UsageError("--port must be a whole number from 0 to 65535");
    return { cmd: "ui", port, open: !v["no-open"] };
  }
  if (first === "help") return { cmd: "help" };
  const editin: EditinFlags = { brandId: v["editin-brand"], folderId: v["editin-folder"], editableCaptions: v["editable-captions"] ?? false };
  if (first === "send") {
    const [target, ...extra] = rest;
    if (!target || extra.length) throw new UsageError("Usage: editin-live send <out dir or edit.json>");
    return { cmd: "send", target, editin };
  }
  if (first === "moments") {
    // The older moment finder. Not in the help.
    const [url] = rest;
    if (!url) throw new UsageError("Usage: editin-live moments <url>");
    return { cmd: "clip", url, flags };
  }
  if (first === "render") {
    const [workDir, ...targets] = rest;
    if (!workDir || targets.length === 0) throw new UsageError("Usage: editin-live render <workDir> <n|momentId...>");
    return { cmd: "render", workDir, targets: targets.flatMap((t) => t.split(",")).filter(Boolean), flags };
  }
  // The main command: edit a talk to camera. "editin-live edit <x>" also works.
  const [input, ...more] = first === "edit" ? rest : pos;
  if (!input || more.length) throw new UsageError("Usage: editin-live <link or file> [options]");
  if (!/^https?:\/\//i.test(input) && !input.includes(".") && !input.includes("/")) throw new UsageError(`"${input}" is not a link, a file or a command. Run editin-live --help`);
  const maxPause = num("max-pause", v["max-pause"]);
  if (v.captions && !(PRESETS as readonly string[]).includes(v.captions)) throw new UsageError(`--captions must be one of ${PRESETS.join(", ")}`);
  if (v["caption-position"] && !(POSITIONS as readonly string[]).includes(v["caption-position"])) throw new UsageError(`--caption-position must be one of ${POSITIONS.join(", ")}`);
  for (const k of ["caption-color", "highlight-color"] as const) if (v[k] && !HEX.test(v[k]!)) throw new UsageError(`--${k} must be a colour like #FFA800`);
  const look: LookFlags = {
    brand: v.brand,
    captions: v["no-captions"] ? "none" : (v.captions as LookFlags["captions"]),
    font: v["caption-font"],
    color: v["caption-color"],
    highlight: v["highlight-color"],
    position: v["caption-position"] as LookFlags["position"],
    box: v["caption-box"] ? true : undefined,
    zoom: v["no-zoom"] ? false : undefined,
    watermark: v.watermark,
    intro: v.intro,
    outro: v.outro,
  };
  return { cmd: "edit", input, flags, cut: { maxPause, fillers: !v["no-fillers"], retakes: !v["no-retakes"], chapters: !v["no-chapters"], duration: num("duration", v.duration, 10), keepWork: v["keep-work"] ?? false }, look, ...(v["to-editin"] ? { editin } : {}) };
}

/** A short folder name from the link: the YouTube video id, or the host and path. */
export function slugFor(url: string): string {
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    const host = u.hostname.replace(/^www\./, "").replace(/^m\./, "");
    const id =
      u.searchParams.get("v") ??
      (host === "youtu.be" ? u.pathname.slice(1) : null) ??
      u.pathname.match(/\/(?:live|shorts|embed)\/([^/?#]+)/)?.[1] ??
      null;
    const raw = id ? `${host.split(".")[0]}-${id}` : `${host}${u.pathname}`;
    return clean(raw);
  } catch {
    return clean(url);
  }
}

function clean(s: string): string {
  return (
    s
      .replace(/[^a-zA-Z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "clip"
  );
}

/**
 * The answer to "which moments?": Enter or "all" = all, "none" or "0" = none,
 * otherwise numbers and ranges such as "1,3" or "2-4". Returns 1-based numbers.
 */
export function parseSelection(input: string, count: number): number[] {
  const s = input.trim().toLowerCase();
  if (s === "" || s === "all" || s === "a" || s === "y" || s === "yes") return range(1, count);
  if (s === "none" || s === "0" || s === "n" || s === "no" || s === "q") return [];
  const out = new Set<number>();
  for (const part of s.split(/[\s,]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) throw new UsageError(`"${part}" is not a number or a range`);
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    for (const n of range(Math.min(a, b), Math.max(a, b))) {
      if (n < 1 || n > count) throw new UsageError(`There is no moment ${n} (1 to ${count})`);
      out.add(n);
    }
  }
  return [...out].sort((x, y) => x - y);
}

function range(a: number, b: number): number[] {
  const r: number[] = [];
  for (let i = a; i <= b; i++) r.push(i);
  return r;
}
