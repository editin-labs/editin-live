// renderMoment: one moment of a source to a vertical MP4 with burned captions, plus an SRT.
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "../ingest/proc.js";
import type { Moment, RenderMomentFn, RenderOptions, RenderedClip, Segment, Source } from "../types.js";
import { buildAss, buildSrt, clipWords, defaultCaptionStyle, groupWords, timeLines } from "./captions.js";
import { cropBox, outputSize, subjectReframer, type Aspect, type Reframer } from "./crop.js";
import { directMedia, downloadSection, type FetchMethod, type MediaInput } from "./fetch.js";
import { loadCaptionFont } from "./font.js";
import { rasterCaptions, rasterWatermark } from "./raster.js";
import { RenderError, bin, ffmpegError, ffmpegFilters, probeMedia } from "./tools.js";
import { FFMPEG_FILE_PROTOCOLS } from "../ingest/safe-url.js";

/** Seconds of video kept before the first word and after the last, so no sound is cut. */
const LEAD = 0.1;
const TAIL = 0.25;
/** Extra seconds downloaded on each side of the clip (the "sections" way). */
const PAD = 0.3;

export type CaptionEngine = "ass" | "raster" | "none";
export type RenderStep = "resolve" | "download" | "reframe" | "captions" | "encode";

/** Options beyond the RenderOptions contract. */
export type RenderExtras = {
  /** How to get the section of a remote VOD (default "direct", the faster one). Live always uses "sections". */
  fetch?: FetchMethod;
  /** Where to crop (default: the subject heuristic; `centerReframer` keeps the centre). */
  reframe?: Reframer;
  /** "ass" needs ffmpeg with libass; "raster" draws the text itself. Default: ass if possible, else raster. */
  captionEngine?: CaptionEngine;
  /** Live only: the ISO wall clock time of offset 0 of the source. */
  zeroAt?: string | null;
  /** Called after each step with its wall time in ms. With "direct", "encode" includes the download. */
  onStep?: (step: RenderStep, ms: number, note?: string) => void;
};

/** Makes a file name part: lower case, a-z 0-9 and "-". */
export function slugify(text: string, max = 60): string {
  const s = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, max)
    .replace(/-+$/g, "");
  return s || "clip";
}

/** The local path of a source, or null when it is a remote link. */
export function localPath(url: string): string | null {
  if (url.startsWith("file://")) return fileURLToPath(url);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return null;
  return existsSync(url) ? resolve(url) : null;
}

/** Escapes a value for an ffmpeg filter option (inside single quotes). */
function filterPath(p: string): string {
  return `'${p.replace(/\\/g, "/").replace(/'/g, "'\\''").replace(/:/g, "\\:")}'`;
}

export async function pickEngine(want: CaptionEngine | undefined): Promise<CaptionEngine> {
  if (want === "none") return "none";
  const env = process.env.EDITIN_CAPTIONS as CaptionEngine | undefined;
  const choice = want ?? (env === "ass" || env === "raster" ? env : undefined);
  const hasAss = (await ffmpegFilters()).has("ass");
  if (choice === "ass" && !hasAss) throw new RenderError("This ffmpeg build has no libass (the 'ass' filter). Use the raster captions or an ffmpeg with libass.", "render");
  if (choice) return choice;
  if (hasAss) return "ass";
  return loadCaptionFont() ? "raster" : "none";
}

/** What ffmpeg reads: the inputs, where the clip starts in them, and the video facts. */
type Plan = {
  inputs: MediaInput[];
  videoIndex: number;
  audioIndex: number | null;
  /** Where the clip starts in the inputs, in seconds. */
  seek: number;
  width: number;
  height: number;
  fps: number;
  how: "local" | FetchMethod;
};

async function localPlan(file: string, seek: number, how: Plan["how"], signal?: AbortSignal): Promise<Plan> {
  const m = await probeMedia(file, signal);
  if (!m.width || !m.height) throw new RenderError(`The input has no video: ${file}`, "input");
  return { inputs: [{ pre: [...FFMPEG_FILE_PROTOCOLS], url: file }], videoIndex: 0, audioIndex: m.hasAudio ? 0 : null, seek, width: m.width, height: m.height, fps: m.fps, how };
}

let warnedNoCaptions = false;

/** Renders one moment with extra options. See renderMoment. */
export async function renderMomentWith(source: Source, moment: Moment, segments: Segment[], opts: RenderOptions, extras: RenderExtras = {}): Promise<RenderedClip> {
  const signal = opts.signal;
  const aspect: Aspect = opts.aspect ?? "9:16";
  const out = outputSize(aspect, opts.height ?? 1280);
  const wantCaptions = opts.captions ?? true;
  const watermark = opts.watermark ?? false;
  if (!(moment.end > moment.start)) throw new RenderError(`The moment ${moment.id} has no length (start ${moment.start}, end ${moment.end}).`, "input");

  const clipStart = Math.max(0, moment.start - LEAD);
  let clipEnd = moment.end + TAIL;
  if (source.duration) clipEnd = Math.min(clipEnd, source.duration);
  const clipDur = clipEnd - clipStart;

  const base = `${slugify(moment.title || source.title || "clip")}-${slugify(moment.id, 40)}`;
  await mkdir(opts.outDir, { recursive: true });
  const mp4 = join(opts.outDir, `${base}.mp4`);
  const srt = join(opts.outDir, `${base}.srt`);
  const tmp = await mkdtemp(join(tmpdir(), "editin-render-"));
  const timed = async <T>(name: RenderStep, fn: () => Promise<T>, note?: (v: T) => string | undefined): Promise<T> => {
    const t0 = Date.now();
    const v = await fn();
    extras.onStep?.(name, Date.now() - t0, note?.(v));
    return v;
  };
  const sectionPlan = async (): Promise<Plan> => {
    const from = Math.max(0, clipStart - PAD);
    const file = await timed("download", () => downloadSection({ source, from, to: clipEnd + PAD, dir: join(tmp, "dl"), zeroAt: extras.zeroAt, signal }), () => "sections");
    return localPlan(file, clipStart - from, "sections", signal);
  };

  try {
    // 1. What to read: a local file, the direct media URLs, or a downloaded section.
    let plan: Plan;
    const local = localPath(source.url);
    if (local) {
      plan = await localPlan(local, clipStart, "local", signal);
      if (clipStart >= (await probeMedia(local, signal)).duration) {
        throw new RenderError(`The moment starts at ${clipStart.toFixed(1)} s, after the end of the file.`, "input");
      }
    } else if (source.kind === "vod" && (extras.fetch ?? "direct") === "direct") {
      try {
        const d = await timed("resolve", () => directMedia(source, signal), (x) => `${x.width}x${x.height}@${Math.round(x.fps)}`);
        if (!d.width || !d.height) throw new RenderError("yt-dlp gave no video size.", "download");
        plan = { ...d, seek: clipStart, how: "direct" };
      } catch (e) {
        if (signal?.aborted) throw e;
        plan = await sectionPlan();
      }
    } else {
      plan = await sectionPlan();
    }

    // 2. The crop.
    const v = plan.inputs[plan.videoIndex]!;
    const centerX = await timed(
      "reframe",
      () =>
        (extras.reframe ?? subjectReframer)({ input: v.url, inputArgs: v.pre, start: plan.seek, duration: clipDur, srcWidth: plan.width, srcHeight: plan.height, aspect, signal }).catch((e: unknown) => {
          if (signal?.aborted) throw e;
          return null; // A failed heuristic must not stop the render.
        }),
      (x) => (x === null ? "center" : `x=${x.toFixed(2)}`),
    );

    // 3. Captions and SRT.
    const words = clipWords(segments, clipStart, clipEnd);
    await writeFile(srt, buildSrt(words, clipDur));
    const overlay = await timed("captions", () => prepareCaptions({ words, clipDur, out, wantCaptions, watermark, engine: extras.captionEngine, tmp }), (x) => x.engine);

    // 4. Encode. If the direct URLs fail half way, try once more with a downloaded section.
    const encode = (p: Plan) => timed("encode", () => encodeClip(p, { aspect, centerX, out, clipDur, overlay, file: join(tmp, "out.mp4"), signal }), () => p.how);
    try {
      await encode(plan);
    } catch (e) {
      if (signal?.aborted || plan.how !== "direct") throw e;
      plan = await sectionPlan();
      await encode(plan);
    }
    await rename(join(tmp, "out.mp4"), mp4).catch(() => copyFile(join(tmp, "out.mp4"), mp4));

    const done = await probeMedia(mp4, signal);
    return { momentId: moment.id, mp4, srt, duration: Math.round(done.duration * 1000) / 1000 };
  } catch (e) {
    // Leave no half files behind.
    await rm(srt, { force: true }).catch(() => {});
    throw e;
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

/** The caption layer: an ASS file, or PNG files with an ffconcat list, plus the watermark. */
type Overlay = {
  engine: CaptionEngine;
  assFile?: string;
  fontsDir?: string;
  capList?: string | null;
  capY?: number;
  markFile?: string;
};

async function prepareCaptions(o: {
  words: ReturnType<typeof clipWords>;
  clipDur: number;
  out: { width: number; height: number };
  wantCaptions: boolean;
  watermark: boolean;
  engine?: CaptionEngine;
  tmp: string;
}): Promise<Overlay> {
  if (!o.wantCaptions && !o.watermark) return { engine: "none" };
  const engine = await pickEngine(o.engine);
  if (engine === "none") {
    if (!warnedNoCaptions) {
      warnedNoCaptions = true;
      console.warn("editin-live: ffmpeg has no libass and no TrueType font was found, so captions are not burned in. The SRT file is still written.");
    }
    return { engine };
  }
  const font = loadCaptionFont();
  const style = defaultCaptionStyle(o.out.width, o.out.height, font?.font.family ?? "Arial");
  const lines = o.wantCaptions ? timeLines(groupWords(o.words), o.clipDur) : [];
  if (engine === "ass") {
    const assFile = join(o.tmp, "captions.ass");
    await writeFile(assFile, buildAss(lines, { style, watermark: o.watermark ? { duration: o.clipDur } : null }));
    return { engine, assFile, fontsDir: font ? dirname(font.path) : undefined };
  }
  if (!font) return { engine: "none" };
  const caps = await rasterCaptions(font.font, lines, style, o.clipDur, o.tmp);
  let markFile: string | undefined;
  if (o.watermark) {
    markFile = join(o.tmp, "mark.png");
    await rasterWatermark(font.font, style, markFile);
  }
  return { engine, capList: caps.list, capY: caps.y, markFile };
}

/** Runs the one ffmpeg pass: read the section, crop, scale, captions, encode. */
async function encodeClip(
  plan: Plan,
  o: { aspect: Aspect; centerX: number | null; out: { width: number; height: number }; clipDur: number; overlay: Overlay; file: string; signal?: AbortSignal },
): Promise<void> {
  const crop = cropBox(plan.width, plan.height, o.aspect, o.centerX ?? 0.5);
  const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y"];
  for (const inp of plan.inputs) args.push(...inp.pre, "-ss", plan.seek.toFixed(3), "-t", o.clipDur.toFixed(3), "-i", inp.url);
  let n = plan.inputs.length;

  let chain = `[${plan.videoIndex}:v]crop=${crop.w}:${crop.h}:${crop.x}:${crop.y},scale=${o.out.width}:${o.out.height}:flags=lanczos,setsar=1`;
  if (plan.fps > 60.5) chain += ",fps=60";
  const ov = o.overlay;
  const graph: string[] = [];
  if (ov.engine === "ass" && ov.assFile) {
    graph.push(`${chain},ass=${filterPath(ov.assFile)}${ov.fontsDir ? `:fontsdir=${filterPath(ov.fontsDir)}` : ""}[vout]`);
  } else {
    let last = "v0";
    graph.push(`${chain}[v0]`);
    if (ov.capList) {
      args.push(...FFMPEG_FILE_PROTOCOLS, "-f", "concat", "-safe", "0", "-i", ov.capList);
      graph.push(`[${n}:v]format=rgba[cap];[${last}][cap]overlay=0:${ov.capY ?? 0}:eof_action=pass:format=auto[v1]`);
      last = "v1";
      n++;
    }
    if (ov.markFile) {
      args.push(...FFMPEG_FILE_PROTOCOLS, "-loop", "1", "-i", ov.markFile);
      const m = Math.round(o.out.width * 0.04), mt = Math.round(o.out.height * 0.035);
      graph.push(`[${last}][${n}:v]overlay=W-w-${m}:${mt}:shortest=1:format=auto[v2]`);
      last = "v2";
      n++;
    }
    graph.push(`[${last}]null[vout]`);
  }
  args.push("-filter_complex", graph.join(";"), "-map", "[vout]");
  if (plan.audioIndex !== null) args.push("-map", `${plan.audioIndex}:a:0`, "-c:a", "aac", "-b:a", "160k", "-ar", "48000");
  args.push(
    "-c:v", "libx264", "-preset", "fast", "-crf", "20", "-pix_fmt", "yuv420p", "-profile:v", "high",
    "-fps_mode", "cfr", "-movflags", "+faststart", "-t", o.clipDur.toFixed(3), o.file,
  );
  const r = await run(bin.ffmpeg, args, { signal: o.signal });
  if (r.code !== 0) throw new RenderError(`ffmpeg could not render the clip: ${ffmpegError(r.stderr)}`, "render");
}

/**
 * Downloads only the section of the moment, crops it to the aspect, burns word captions,
 * and writes <outDir>/<slug-of-title>-<momentId>.mp4 and .srt.
 */
export const renderMoment: RenderMomentFn = (source, moment, segments, opts) => renderMomentWith(source, moment, segments, opts);
