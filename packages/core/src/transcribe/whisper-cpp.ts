// Local, free transcription with whisper.cpp (`whisper-cli`). Uses Metal on a Mac by default.
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, stat } from "node:fs/promises";
import { homedir, availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import type { AudioChunk, Segment, Transcriber, Word } from "../types.js";
import { lastErrorLine, run } from "../ingest/proc.js";
import { alignWordsToSegments, shiftSegments } from "./segments.js";

/** The folder for whisper models: ~/.editin-live/models (or $EDITIN_LIVE_HOME/models). */
export function modelsDir(): string {
  return join(process.env.EDITIN_LIVE_HOME ?? join(homedir(), ".editin-live"), "models");
}

const HF_BASE = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";

/**
 * Returns the path of the ggml model `name` (for example "base.en", "small", "large-v3-turbo").
 * Downloads it from the official ggerganov/whisper.cpp repo on Hugging Face when it is missing.
 * Prints the size before the download.
 */
export async function ensureWhisperModel(
  name = "base.en",
  opts: { signal?: AbortSignal; log?: (message: string) => void } = {},
): Promise<string> {
  const log = opts.log ?? ((m: string) => process.stderr.write(m + "\n"));
  if (!/^[a-z0-9.\-]+$/i.test(name)) throw new Error(`Bad whisper model name: ${name}`);
  const dir = modelsDir();
  const file = join(dir, `ggml-${name}.bin`);
  if (existsSync(file)) return file;
  await mkdir(dir, { recursive: true });

  const url = `${HF_BASE}/ggml-${name}.bin`;
  const res = await fetch(url, { signal: opts.signal, redirect: "follow" });
  if (!res.ok || !res.body) {
    throw new Error(`Could not download the whisper model "${name}" (HTTP ${res.status}). See ${HF_BASE.replace("/resolve/main", "")} for the names.`);
  }
  const size = Number(res.headers.get("content-length") ?? 0);
  log(`Downloading the whisper model ${name} (${size ? (size / 1e6).toFixed(0) + " MB" : "unknown size"}) to ${file}`);
  const part = `${file}.part`;
  try {
    await pipeline(Readable.fromWeb(res.body as unknown as WebReadableStream<Uint8Array>), createWriteStream(part), { signal: opts.signal });
    if (size) {
      const got = (await stat(part)).size;
      if (got !== size) throw new Error(`The model download is incomplete (${got} of ${size} bytes).`);
    }
    await rename(part, file);
  } catch (e) {
    await rm(part, { force: true });
    throw e;
  }
  log(`The whisper model ${name} is ready.`);
  return file;
}

// The parts of `whisper-cli -ojf` JSON that we use. Offsets are in milliseconds.
// t_dtw: the exact token time from DTW alignment, in 10 ms steps (-1 when DTW is off).
type WcToken = { text: string; offsets?: { from: number; to: number }; id?: number; p?: number; t_dtw?: number };
type WcSegment = { offsets: { from: number; to: number }; text: string; tokens?: WcToken[] };
export type WhisperCppJson = { transcription?: WcSegment[] };

/** Special tokens like [_BEG_], [_TT_150], <|endoftext|>. */
function isSpecial(text: string): boolean {
  return /^\s*(\[_[A-Z]+_?\d*\]|<\|.*\|>)\s*$/.test(text);
}

/** Turns whisper.cpp tokens into words: a token that starts with a space starts a new word. */
export function wordsFromWhisperCpp(json: WhisperCppJson): { words: Word[]; segments: { start: number; end: number; text: string }[] } {
  const words: Word[] = [];
  const segments: { start: number; end: number; text: string }[] = [];
  for (const seg of json.transcription ?? []) {
    const text = seg.text.trim();
    if (!text) continue;
    const segStart = seg.offsets.from / 1000;
    const segEnd = seg.offsets.to / 1000;
    const first = words.length;
    let cur: Word | null = null;
    for (const t of seg.tokens ?? []) {
      if (!t.text || isSpecial(t.text) || !t.offsets) continue;
      const startsWord = /^\s/.test(t.text) || cur === null;
      const piece = t.text.trim();
      if (!piece) continue;
      // DTW times are exact; the plain token offsets can be seconds off.
      const dtw = typeof t.t_dtw === "number" && t.t_dtw >= 0 ? t.t_dtw / 100 : null;
      const from = dtw ?? t.offsets.from / 1000;
      const to = dtw ?? t.offsets.to / 1000;
      if (startsWord && !/^[.,!?;:%)\]'’]/.test(piece)) {
        cur = { start: from, end: Math.max(from, to), text: piece };
        words.push(cur);
      } else if (cur) {
        cur.text += piece;
        if (/[\p{L}\p{N}]/u.test(piece)) cur.end = Math.max(cur.end, to);
      }
    }
    const mine = words.slice(first);
    const usedDtw = (seg.tokens ?? []).some((t) => typeof t.t_dtw === "number" && t.t_dtw >= 0);
    if (usedDtw && mine.length) {
      // DTW gives one time for each token, not an end: a word ends when the next one starts (at most 1 s later).
      for (let i = 0; i < mine.length; i++) {
        const w = mine[i]!;
        const nextStart = mine[i + 1]?.start ?? Math.min(segEnd, w.start + 0.6);
        w.end = Math.max(w.start + 0.08, Math.min(nextStart, w.start + 1));
      }
    }
    segments.push(usedDtw && mine.length ? { start: mine[0]!.start, end: mine[mine.length - 1]!.end, text } : { start: segStart, end: segEnd, text });
  }
  // Keep times in order and never let a word end before it starts.
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const next = words[i + 1];
    if (next && w.end > next.start) w.end = Math.max(w.start, next.start);
  }
  return { words, segments };
}

/** Parses whisper.cpp JSON into segments in chunk time (not moved by the offset). */
export function parseWhisperCpp(json: WhisperCppJson): Segment[] {
  const { words, segments } = wordsFromWhisperCpp(json);
  return alignWordsToSegments(segments, words);
}

export type WhisperCppOptions = {
  /** A model name ("base.en") or a path to a .bin file. Default: $EDITIN_WHISPER_MODEL or "base.en". */
  model?: string;
  /** The binary (default "whisper-cli"). */
  binary?: string;
  threads?: number;
  log?: (message: string) => void;
};

/** The models that whisper.cpp has DTW alignment heads for. */
const DTW_PRESETS = new Set(["tiny", "tiny.en", "base", "base.en", "small", "small.en", "medium", "medium.en", "large.v1", "large.v2", "large.v3", "large.v3.turbo"]);

/** A Transcriber that runs whisper-cli on this machine. */
export function whisperCppTranscriber(opts: WhisperCppOptions = {}): Transcriber {
  const model = opts.model ?? process.env.EDITIN_WHISPER_MODEL ?? "base.en";
  const binary = opts.binary ?? "whisper-cli";
  const threads = opts.threads ?? Math.min(8, Math.max(2, availableParallelism() - 2));
  let modelPath: Promise<string> | null = null;
  const getModel = () => {
    if (model.endsWith(".bin") || model.includes("/")) return Promise.resolve(model);
    modelPath ??= ensureWhisperModel(model, { log: opts.log });
    modelPath.catch(() => (modelPath = null));
    return modelPath;
  };

  return {
    name: `whisper.cpp (${model})`,
    async transcribe(chunk: AudioChunk, o = {}) {
      const path = await getModel();
      const dir = await mkdtemp(join(tmpdir(), "editin-whisper-"));
      const outBase = join(dir, "out");
      // An English-only model (".en") cannot take another language.
      const lang = model.endsWith(".en") ? "en" : (o.language ?? "auto");
      try {
        // DTW gives exact word times. It needs the name of the model and flash attention off.
        const preset = (model.endsWith(".bin") ? (/ggml-(.+)\.bin$/.exec(model)?.[1] ?? "") : model).replace(/-q\d.*$/, "");
        const dtw = DTW_PRESETS.has(preset) ? ["-dtw", preset, "-nfa"] : [];
        const r = await run(binary, ["-m", path, "-f", chunk.path, "-t", String(threads), "-l", lang, "-ojf", "-of", outBase, "-np", ...dtw], { signal: o.signal });
        if (r.code !== 0) throw new Error(`whisper-cli failed: ${lastErrorLine(r.stderr) || `exit code ${r.code}`}`);
        const json = JSON.parse(await readFile(`${outBase}.json`, "utf8")) as WhisperCppJson;
        return shiftSegments(parseWhisperCpp(json), chunk.offset);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
