// edit(): a talk to camera in, an edited video out.
// Steps: get the video, transcribe it, plan the cuts (rules, no AI), write chapters (one model call), render.

import { mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { run } from "../ingest/proc.js";
import { ytdlpBaseArgs } from "../ingest/ytdlp.js";
import { checkUrl, FFMPEG_FILE_PROTOCOLS } from "../ingest/safe-url.js";
import { bin, probeMedia, RenderError, ffmpegError } from "../render/tools.js";
import { pickEngine, slugify } from "../render/render.js";
import { buildAss, groupWords as captionLines, timeLines, type GroupOptions } from "../render/captions.js";
import { rasterCaptions } from "../render/raster.js";
import { captionFont, captionStyleFor, checkLook, zoomRanges, type Look } from "./look.js";
import type { Llm, Segment, Transcriber, Word } from "../types.js";
import { cleanSegments, snapToSpeech, cutSummary, editedSegments, planCuts, toEdited, type CutOptions, type CutPlan } from "./cuts.js";

export type Chapter = { start: number; title: string };

export type EditOptions = CutOptions & {
  /** The output folder. */
  outDir: string;
  transcriber: Transcriber;
  /** For chapters and the title. Without it, the edit has no chapters. */
  llm?: Llm | null;
  language?: string;
  /** The level (dB) under which audio counts as silence. Default -35. */
  silenceDb?: number;
  /** Burn captions into the video (default true). The SRT file is always written. */
  captions?: boolean;
  /** The look: caption style, brand font and colours, watermark, intro and outro, zoom cuts. */
  look?: Look;
  /** Seconds of audio in each transcription piece. Default 300. */
  chunkSeconds?: number;
  /** Keep the .work folder (the download, the audio pieces, the caption files) after the edit. Default false. */
  keepWork?: boolean;
  onStatus?: (message: string) => void;
  signal?: AbortSignal;
};

export type EditResult = {
  title: string;
  mp4: string;
  srt: string;
  chapters: Chapter[];
  chaptersFile: string | null;
  planFile: string;
  plan: CutPlan;
  /** Seconds that each step took. */
  timings: Record<string, number>;
};

const now = () => performance.now();

/** A local file path, or null for a link. */
function asFile(input: string): string | null {
  if (/^https?:\/\//i.test(input)) return null;
  const p = input.startsWith("file://") ? new URL(input).pathname : input;
  return resolve(p);
}

/**
 * Reads the title and the file path that yt-dlp prints. Each value is on its own line, as JSON, so a
 * title with a tab or a new line cannot change the path. The path must be in `dir`.
 */
export function parseDownloadOutput(stdout: string, dir: string): { path: string | null; title: string | null } {
  let path: string | null = null;
  let title: string | null = null;
  for (const line of stdout.split("\n")) {
    const m = /^([TF]) (".*")$/.exec(line.trim());
    if (!m) continue;
    let value: unknown;
    try {
      value = JSON.parse(m[2]!);
    } catch {
      continue;
    }
    if (typeof value !== "string") continue;
    if (m[1] === "T") title = value;
    else path = value;
  }
  const root = resolve(dir);
  if (path !== null && !resolve(path).startsWith(root + sep)) path = null;
  return { path: path && resolve(path), title };
}

/** The download limits: one video, up to 4 GB, up to 4 hours (or live). Two --match-filters match when one of them is true. */
export const DOWNLOAD_LIMITS = ["--no-playlist", "--max-filesize", "4G", "--match-filters", "duration<=?14400", "--match-filters", "is_live"];

/** Downloads the video of a link (up to 1080p) into the folder. Returns the file and the title. */
async function download(url: string, dir: string, signal?: AbortSignal): Promise<{ path: string; title: string }> {
  const out = join(dir, "source.%(ext)s");
  const r = await run(bin.ytdlp, [...(await ytdlpBaseArgs()), "-f", "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/b[height<=1080][ext=mp4]/bv*[height<=1080]+ba/b", "--merge-output-format", "mp4", "--no-part", ...DOWNLOAD_LIMITS, "--print", "after_move:T %(title)j", "--print", "after_move:F %(filepath)j", "-o", out, url], { signal });
  const { path, title } = parseDownloadOutput(r.stdout, dir);
  // A video over the limits passes with code 0 and no file.
  if (r.code === 0 && !path) throw new RenderError("The video was not downloaded. editin-live edits videos of up to 4 hours and 4 GB, and one video at a time (not a playlist).", "download");
  if (r.code !== 0 || !path || !existsSync(path)) throw new RenderError(`Could not download the video: ${r.stderr.trim().split("\n").pop() ?? "unknown error"}`, "download");
  return { path, title: title || "video" };
}

/** Transcribes a local media file in pieces. */
export async function transcribeRange(file: string, from: number, to: number, opts: EditOptions, dir: string): Promise<Segment[]> {
  const size = opts.chunkSeconds ?? 300;
  const all: Segment[] = [];
  for (let at = from; at < to - 0.5; at += size) {
    const len = Math.min(size, to - at);
    const wav = join(dir, `audio-${Math.round(at)}.wav`);
    const r = await run(bin.ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-ss", String(at), "-t", String(len), ...FFMPEG_FILE_PROTOCOLS, "-i", file, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav], { signal: opts.signal });
    if (r.code !== 0) throw new RenderError(`Could not read the audio: ${ffmpegError(r.stderr)}`, "input");
    all.push(...(await opts.transcriber.transcribe({ path: wav, offset: at, duration: len }, { language: opts.language, signal: opts.signal })));
  }
  return all;
}

async function transcribe(file: string, duration: number, opts: EditOptions, dir: string): Promise<Segment[]> {
  const size = opts.chunkSeconds ?? 300;
  const all: Segment[] = [];
  for (let at = 0; at < duration; at += size) {
    const len = Math.min(size, duration - at);
    const wav = join(dir, `audio-${Math.round(at)}.wav`);
    const r = await run(bin.ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", "-ss", String(at), "-t", String(len), ...FFMPEG_FILE_PROTOCOLS, "-i", file, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav], { signal: opts.signal });
    if (r.code !== 0) throw new RenderError(`Could not read the audio: ${ffmpegError(r.stderr)}`, "input");
    opts.onStatus?.(`Transcribing ${fmt(at)} to ${fmt(at + len)} of ${fmt(duration)}`);
    const segs = await opts.transcriber.transcribe({ path: wav, offset: at, duration: len }, { language: opts.language, signal: opts.signal });
    all.push(...segs);
  }
  return all;
}

/**
 * The real silences of the audio, from ffmpeg silencedetect. `noise` is the level (dB) under which
 * the sound counts as silence. Music under the voice keeps the level up, so fewer pauses are cut: the safe side.
 */
export async function detectSilences(file: string, minSeconds: number, noise = -35, signal?: AbortSignal): Promise<{ start: number; end: number }[]> {
  const r = await run(bin.ffmpeg, ["-hide_banner", "-nostats", ...FFMPEG_FILE_PROTOCOLS, "-i", file, "-vn", "-af", `silencedetect=noise=${noise}dB:d=${minSeconds}`, "-f", "null", "-"], { signal });
  const out: { start: number; end: number }[] = [];
  let start: number | null = null;
  for (const line of r.stderr.split("\n")) {
    const a = /silence_start: (-?[\d.]+)/.exec(line);
    if (a) start = Math.max(0, Number(a[1]));
    const b = /silence_end: ([\d.]+)/.exec(line);
    if (b && start !== null) {
      out.push({ start, end: Number(b[1]) });
      start = null;
    }
  }
  return out;
}

/** "m:ss" or "h:mm:ss". */
export function fmt(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

const CHAPTER_SYSTEM = `You edit videos of people who talk to a camera. You get the transcript of an edited video, with times in seconds.
Give a short, clear title for the video, and chapters for YouTube.
Rules: the first chapter starts at 0. A chapter is at least 30 seconds long. Use 3 to 12 chapters for a long video, fewer for a short one.
Chapter titles are 2 to 6 words, plain and specific, in sentence case. No numbering, no emoji.`;

/** One model call: the title and the chapters, in edited times. */
export async function writeChapters(llm: Llm, segments: Segment[], duration: number, signal?: AbortSignal): Promise<{ title: string; chapters: Chapter[] }> {
  let lines = segments.map((s) => `[${Math.round(s.start)}] ${s.text}`).join("\n");
  if (lines.length > 60000) {
    // A very long transcript: keep every n-th line, so the model still sees all parts.
    const step = Math.ceil(lines.length / 60000);
    lines = segments.filter((_, i) => i % step === 0).map((s) => `[${Math.round(s.start)}] ${s.text}`).join("\n");
  }
  const schema = { type: "object", properties: { title: { type: "string" }, chapters: { type: "array", items: { type: "object", properties: { start: { type: "number" }, title: { type: "string" } }, required: ["start", "title"], additionalProperties: false } } }, required: ["title", "chapters"], additionalProperties: false };
  const { data } = await llm.json<{ title: string; chapters: Chapter[] }>({ system: CHAPTER_SYSTEM, user: `Length: ${Math.round(duration)} s\n<transcript>\n${lines.replace(/[<>]/g, "")}\n</transcript>`, schema, maxTokens: 4000, signal });
  const chapters = data.chapters
    .filter((c) => Number.isFinite(c.start) && c.start >= 0 && c.start < duration - 10 && c.title.trim())
    .sort((a, b) => a.start - b.start)
    .filter((c, i, arr) => i === 0 || c.start - arr[i - 1]!.start >= 20);
  if (chapters.length) chapters[0]!.start = 0;
  return { title: data.title.trim(), chapters: chapters.map((c) => ({ start: Math.round(c.start), title: c.title.trim() })) };
}

/** An SRT file of the edited video, in short lines (up to 7 words), like the burned captions. */
export function srtOf(segments: Segment[]): string {
  const words = segments.flatMap((s) => s.words);
  if (words.length) {
    const lines = timeLines(captionLines(words, WIDE_LINES), words[words.length - 1]!.end + 1);
    return srtCues(lines.map((l) => ({ start: l.start, end: l.end, text: l.words.map((w) => w.text.trim()).join(" ") })));
  }
  return srtCues(segments);
}

function srtCues(segments: { start: number; end: number; text: string }[]): string {
  const t = (sec: number) => {
    const ms = Math.max(0, Math.round(sec * 1000));
    const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000);
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms % 1000).padStart(3, "0")}`;
  };
  return segments.map((s, i) => `${i + 1}\n${t(s.start)} --> ${t(Math.max(s.end, s.start + 0.5))}\n${s.text}\n`).join("\n");
}

/** Lines for a wide video: up to 7 words, like lower-third subtitles. */
const WIDE_LINES: GroupOptions = { maxWords: 7, maxChars: 34, maxGap: 0.7, breakOnClause: true };

/** The caption layer for the edited video: an ASS file, or PNG files with an ffconcat list. Null when there is no way to burn captions. */
async function captionLayer(words: Word[], size: { width: number; height: number }, duration: number, dir: string, look: Look): Promise<{ ass?: string; fontsDir?: string; list?: string; y?: number } | null> {
  if (look.captions?.style === "none" || !words.length) return null;
  const font = captionFont(look);
  // A brand font draws with the raster engine, so it does not depend on the system fonts that libass sees.
  const engine = look.captions?.font ? (font ? "raster" : "none") : await pickEngine(undefined);
  if (engine === "none") return null;
  const { style, lines: groups } = captionStyleFor(look, size, font?.font.family ?? "Arial");
  const lines = timeLines(captionLines(words, groups), duration);
  if (engine === "ass") {
    const ass = join(dir, "captions.ass");
    await writeFile(ass, buildAss(lines, { style, watermark: null }));
    return { ass, fontsDir: font ? dirname(font.path) : undefined };
  }
  if (!font) return null;
  const caps = await rasterCaptions(font.font, lines, style, duration, dir);
  return caps.list ? { list: caps.list, y: caps.y } : null;
}

/** A path in an ffmpeg filter: escape the characters that the filter parser uses. */
const fpath = (p: string) => p.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "\\'");

export type CutMedia = { width: number; height: number; fps: number };

/**
 * Renders the kept parts into one video, at the size and format of the source, in one ffmpeg pass:
 * the cuts, the zoom cuts, the captions, the watermark, then the intro and the outro.
 */
export async function renderCut(file: string, keep: { start: number; end: number }[], out: string, dir: string, signal?: AbortSignal, captions?: { words: Word[]; size: { width: number; height: number }; duration: number } | null, lookIn: Look = {}, media?: CutMedia): Promise<{ captions: boolean; introSeconds: number }> {
  // The look values go into the filter graph: check them here too, for callers that skip loadLook.
  const look = checkLook(lookIn);
  const expr = keep.map((r) => `between(t,${r.start.toFixed(3)},${r.end.toFixed(3)})`).join("+");
  const m = media ?? { ...(await probeMedia(file, signal)) };
  const W = m.width & ~1, H = m.height & ~1, FPS = Math.min(60, Math.round(m.fps || 30));
  const layer = captions ? await captionLayer(captions.words, captions.size, captions.duration, dir, look) : null;
  // Each file input gets FFMPEG_FILE_PROTOCOLS: a local playlist or list cannot open links.
  const inputs: string[] = [...FFMPEG_FILE_PROTOCOLS, "-i", file];
  let n = 1;
  const graph: string[] = [];
  let v = "vs";
  graph.push(`[0:v]select='${expr}',setpts=N/FRAME_RATE/TB[vs]`);

  // Zoom cuts: every other kept part is a little closer.
  if (look.zoom !== false) {
    const amount = typeof look.zoom === "object" && look.zoom.amount ? look.zoom.amount : 1.08;
    const zr = zoomRanges(keep);
    if (zr.length) {
      const z = zr.map((r) => `between(it,${r.start.toFixed(3)},${r.end.toFixed(3)})`).join("+");
      graph.push(`[${v}]zoompan=z='if(${z},${amount},1)':d=1:x='(iw-iw/zoom)/2':y='(ih-ih/zoom)*0.4':s=${W}x${H}:fps=${FPS}[vz]`);
      v = "vz";
    }
  }
  // Captions.
  if (layer?.ass) {
    graph.push(`[${v}]ass=${fpath(layer.ass)}${layer.fontsDir ? `:fontsdir=${fpath(layer.fontsDir)}` : ""}[vc]`);
    v = "vc";
  } else if (layer?.list) {
    inputs.push(...FFMPEG_FILE_PROTOCOLS, "-f", "concat", "-safe", "0", "-i", layer.list);
    graph.push(`[${n}:v]format=rgba[cap];[${v}][cap]overlay=0:${layer.y ?? 0}:eof_action=pass:format=auto[vc]`);
    v = "vc";
    n++;
  }
  // Watermark.
  if (look.watermark?.image) {
    if (!existsSync(look.watermark.image)) throw new RenderError(`The watermark image is not there: ${look.watermark.image}`, "input");
    inputs.push(...FFMPEG_FILE_PROTOCOLS, "-loop", "1", "-i", look.watermark.image);
    const w = Math.round((W * (look.watermark.width ?? 10)) / 100) & ~1;
    const mx = Math.round(W * 0.03), my = Math.round(H * 0.04);
    const pos = look.watermark.position ?? "top-right";
    const x = pos.endsWith("right") ? `W-w-${mx}` : `${mx}`;
    const y = pos.startsWith("bottom") ? `H-h-${my}` : `${my}`;
    graph.push(`[${n}:v]scale=${w}:-1,format=rgba,colorchannelmixer=aa=${look.watermark.opacity ?? 0.85}[wm];[${v}][wm]overlay=${x}:${y}:shortest=1:format=auto[vw]`);
    v = "vw";
    n++;
  }
  graph.push(`[0:a]aselect='${expr}',asetpts=N/SR/TB[as]`);

  // Intro and outro: scaled to the same size and frame rate, then joined.
  let introSeconds = 0;
  const extra = [look.intro, look.outro].filter((x): x is string => Boolean(x));
  if (extra.length) {
    const parts: string[] = [];
    const norm = (label: string) => `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${FPS},format=yuv420p[${label}]`;
    const aud = (label: string) => `aresample=48000,aformat=channel_layouts=stereo[${label}]`;
    graph.push(`[${v}]${norm("vm")}`, `[as]${aud("am")}`);
    const clip = async (path: string, key: string) => {
      if (!existsSync(path)) throw new RenderError(`The ${key} video is not there: ${path}`, "input");
      const info = await probeMedia(path, signal);
      inputs.push(...FFMPEG_FILE_PROTOCOLS, "-i", path);
      const vi = n++;
      graph.push(`[${vi}:v]${norm(`v${key}`)}`);
      if (info.hasAudio) graph.push(`[${vi}:a]${aud(`a${key}`)}`);
      else {
        inputs.push("-f", "lavfi", "-t", info.duration.toFixed(3), "-i", "anullsrc=r=48000:cl=stereo");
        graph.push(`[${n++}:a]${aud(`a${key}`)}`);
      }
      return info.duration;
    };
    if (look.intro) {
      introSeconds = await clip(look.intro, "intro");
      parts.push("[vintro][aintro]");
    }
    parts.push("[vm][am]");
    if (look.outro) {
      await clip(look.outro, "outro");
      parts.push("[voutro][aoutro]");
    }
    graph.push(`${parts.join("")}concat=n=${parts.length}:v=1:a=1[v][a]`);
  } else {
    graph.push(`[${v}]null[v]`, `[as]anull[a]`);
  }

  const script = join(dir, "cut.filter");
  await writeFile(script, graph.join(";\n"));
  const r = await run(bin.ffmpeg, ["-hide_banner", "-loglevel", "error", "-y", ...inputs, "-/filter_complex", script, "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-r", String(FPS), "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", out], { signal });
  if (r.code !== 0) throw new RenderError(`Could not render the edit: ${ffmpegError(r.stderr)}`, "render");
  return { captions: Boolean(layer), introSeconds };
}

/** A talk to camera in (a link or a file), an edited video out. */
export async function edit(input: string, opts: EditOptions): Promise<EditResult> {
  const timings: Record<string, number> = {};
  let t0 = now();
  // A bad look fails now, not after the transcript.
  checkLook(opts.look ?? {});
  const work = join(opts.outDir, ".work");
  await mkdir(work, { recursive: true });

  // 1. The video.
  let file = asFile(input);
  let title = file ? basename(file, extname(file)) : "video";
  if (file) {
    if (!existsSync(file)) throw new RenderError(`There is no file at ${file}`, "input");
  } else {
    await checkUrl(input);
    opts.onStatus?.("Downloading the video");
    const got = await download(input, work, opts.signal);
    file = got.path;
    title = got.title;
  }
  const info = await probeMedia(file, opts.signal);
  if (!info.hasAudio) throw new RenderError("The video has no sound, so there is nothing to edit by speech.", "input");
  timings.get = (now() - t0) / 1000;

  // 2. The words and their times.
  t0 = now();
  const segments = await transcribe(file, info.duration, opts, work);
  timings.transcribe = (now() - t0) / 1000;
  return finishEdit(input, file, title, segments, opts, timings);
}

/**
 * The steps after the transcript: cut plan, chapters, render, files.
 * The live edit calls it when the stream ends, with the transcript that it made while the stream ran.
 */
export async function finishEdit(input: string, file: string, title: string, rawSegments: Segment[], opts: EditOptions, timings: Record<string, number> = {}): Promise<EditResult> {
  const segments = cleanSegments(rawSegments);
  const work = join(opts.outDir, ".work");
  await mkdir(work, { recursive: true });
  const info = await probeMedia(file, opts.signal);
  let t0 = now();

  // 3. The cuts (no AI).
  // Silences of 0.3 s and more fix the word times; the longer ones become pause cuts.
  const quiet = await detectSilences(file, 0.3, opts.silenceDb ?? -35, opts.signal);
  const timed = snapToSpeech(segments, quiet);
  const maxPause = opts.maxPause ?? 0.7;
  const plan = planCuts(timed, info.duration, { ...opts, silences: quiet.filter((z) => z.end - z.start > maxPause) });
  const edited = editedSegments(timed, plan.keep);
  timings.plan = (now() - t0) / 1000;
  const sum = cutSummary(plan);
  opts.onStatus?.(`Cuts: ${Object.entries(sum).map(([k, v]) => `${v.count} ${k} (${Math.round(v.seconds)} s)`).join(", ") || "none"}`);

  // 4. Chapters and the title (one model call).
  let chapters: Chapter[] = [];
  if (opts.llm) {
    t0 = now();
    opts.onStatus?.("Writing the chapters");
    try {
      const got = await writeChapters(opts.llm, edited, plan.editedDuration, opts.signal);
      chapters = got.chapters;
      if (got.title) title = got.title;
    } catch (e) {
      opts.onStatus?.(`No chapters: ${e instanceof Error ? e.message : String(e)}`);
    }
    timings.chapters = (now() - t0) / 1000;
  }

  // 5. The edited video and its files.
  t0 = now();
  opts.onStatus?.(`Rendering ${fmt(plan.editedDuration)} of video`);
  const slug = slugify(title) || "edit";
  const mp4 = join(opts.outDir, `${slug}.mp4`);
  // Captions show 0.1 s before the word is said, as subtitles usually do.
  const LEAD = 0.1;
  const words = edited.flatMap((x) => x.words).map((w) => ({ ...w, start: Math.max(0, w.start - LEAD) }));
  const look = opts.look ?? {};
  const burned = await renderCut(file, plan.keep, mp4, work, opts.signal, opts.captions === false ? null : { words, size: { width: info.width, height: info.height }, duration: plan.editedDuration }, look, info);
  if (opts.captions !== false && look.captions?.style !== "none" && !burned.captions) opts.onStatus?.("Captions are not burned in (no libass and no font found). The SRT file has them.");
  // An intro moves everything later: the SRT and the chapters follow it.
  const shift = burned.introSeconds;
  if (shift > 0) {
    for (const seg of edited) {
      seg.start += shift; seg.end += shift;
      for (const w of seg.words) { w.start += shift; w.end += shift; }
    }
    chapters = chapters.length ? [{ start: 0, title: "Intro" }, ...chapters.map((c) => ({ ...c, start: Math.round(c.start + shift) }))] : chapters;
  }
  timings.render = (now() - t0) / 1000;

  const srt = join(opts.outDir, `${slug}.srt`);
  await writeFile(srt, srtOf(edited.map((x) => ({ ...x, words: x.words.map((w) => ({ ...w, start: Math.max(0, w.start - LEAD) })) }))));
  let chaptersFile: string | null = null;
  if (chapters.length) {
    chaptersFile = join(opts.outDir, `${slug}.chapters.txt`);
    await writeFile(chaptersFile, chapters.map((c) => `${fmt(c.start)} ${c.title}`).join("\n") + "\n");
  }
  const planFile = join(opts.outDir, "edit.json");
  await writeFile(planFile, JSON.stringify({ version: 1, input, title, sourceDuration: plan.sourceDuration, editedDuration: plan.editedDuration, summary: sum, chapters, keep: plan.keep, cuts: plan.cuts, mp4: basename(mp4), srt: basename(srt), captionsBurned: burned.captions, width: info.width, height: info.height, introSeconds: shift, segments: edited.map((x) => ({ start: x.start, end: x.end, text: x.text, words: x.words })), chaptersInSource: chapters.map((c) => ({ ...c, sourceStart: sourceTime(plan.keep, c.start) })) }, null, 2));
  // The edit is done: the work files (the download, the audio pieces) can take many GB.
  if (!opts.keepWork) await rm(work, { recursive: true, force: true });
  return { title, mp4, srt, chapters, chaptersFile, planFile, plan, timings };
}

/** The source time of an edited time (the reverse of toEdited). */
export function sourceTime(keep: { start: number; end: number }[], t: number): number {
  let acc = 0;
  for (const r of keep) {
    const len = r.end - r.start;
    if (t <= acc + len) return r.start + (t - acc);
    acc += len;
  }
  return keep[keep.length - 1]?.end ?? 0;
}

export { toEdited };
