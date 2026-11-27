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
  | { cmd: "edit"; input: string; flags: ClipFlags; cut: { maxPause?: number; fillers: boolean; retakes: boolean; chapters: boolean } }
  | { cmd: "render"; workDir: string; targets: string[]; flags: ClipFlags }
  | { cmd: "mcp" }
  | { cmd: "doctor" }
  | { cmd: "ui"; port: number; open: boolean }
  | { cmd: "help" }
  | { cmd: "version" };

export class UsageError extends Error {}

export const TRANSCRIBERS = ["whisper", "groq", "openai", "deepgram"] as const;
const ASPECTS = ["9:16", "1:1", "16:9"] as const;

export const HELP = `editin-live: paste a live stream or video link, get short vertical clips with captions.

Usage
  editin-live edit <link|file> [options]      A talk to camera in, an edited video out
  editin-live <url> [options]                 Find the best moments, then render the ones you pick
  editin-live render <workDir> <n|id...>      Render moments from a saved job
  editin-live ui [--port 4317]                Open the local web page
  editin-live mcp                             Start the MCP server (stdio) for AI agents
  editin-live doctor                          Check the tools and keys that editin-live uses

Options
  --out <dir>          Output folder (default ./editin-live-out/<slug>)
  --max-pause <s>      edit: make silences longer than this shorter (default 0.7)
  --no-fillers         edit: keep "um" and "uh"
  --no-retakes         edit: keep retakes (a sentence said again)
  --no-chapters        edit: no chapters or title (no model call)
  --auto               Render each moment when it is found; do not ask
  --max <n>            Stop after n moments
  --rewind <s>         Live: seconds of the recent past to read first (default 900)
  --window <s>         Live: seconds in each window (default 180)
  --aspect <a>         9:16 (default), 1:1 or 16:9
  --hd                 Render at 1920 px high (default 1280)
  --no-captions        Do not burn captions into the video
  --transcriber <t>    whisper (local, free), groq, openai or deepgram
  --llm <p:model>      For example anthropic:claude-haiku-5-5 or ollama:qwen3
  --language <code>    Spoken language, for example en
  --json               Print JSON lines of job events (for scripts)
  -h, --help           Show this help
  -v, --version        Show the version

Keys come from the environment or a .env file in this folder.`;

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
  if (first === "edit") {
    const [input, ...more] = rest;
    if (!input || more.length) throw new UsageError("Usage: editin-live edit <link or file> [options]");
    const maxPause = num("max-pause", v["max-pause"]);
    return { cmd: "edit", input, flags, cut: { maxPause, fillers: !v["no-fillers"], retakes: !v["no-retakes"], chapters: !v["no-chapters"] } };
  }
  if (first === "render") {
    const [workDir, ...targets] = rest;
    if (!workDir || targets.length === 0) throw new UsageError("Usage: editin-live render <workDir> <n|momentId...>");
    return { cmd: "render", workDir, targets: targets.flatMap((t) => t.split(",")).filter(Boolean), flags };
  }
  if (rest.length > 0) throw new UsageError(`Give one link only (got ${pos.length} arguments)`);
  if (!/^https?:\/\//i.test(first) && !first.includes(".")) throw new UsageError(`"${first}" is not a link or a command. Run editin-live --help`);
  return { cmd: "clip", url: first, flags };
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
