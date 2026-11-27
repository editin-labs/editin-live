// Where to crop the source for the output aspect.
// v0.1 uses one static crop for the whole clip. The `Reframer` hook lets a later version
// track a face over time; today the default looks for the speaker in a few frames.
import { abortError, startProcess } from "../ingest/proc.js";
import { bin } from "./tools.js";

export type Aspect = "9:16" | "1:1" | "16:9";

export function aspectRatio(a: Aspect): number {
  return a === "9:16" ? 9 / 16 : a === "1:1" ? 1 : 16 / 9;
}

/** The output size: `height` tall, even numbers. */
export function outputSize(aspect: Aspect, height: number): { width: number; height: number } {
  const h = Math.max(2, Math.round(height / 2) * 2);
  return { width: Math.max(2, Math.round((h * aspectRatio(aspect)) / 2) * 2), height: h };
}

export type Crop = { x: number; y: number; w: number; h: number };

/**
 * The biggest crop of the source with the output aspect.
 * `centerX` (0..1 of the source width) moves a narrow crop left or right; 0.5 is the centre.
 */
export function cropBox(srcW: number, srcH: number, aspect: Aspect, centerX = 0.5): Crop {
  const ar = aspectRatio(aspect);
  let w = srcW, h = srcH;
  if (srcW / srcH > ar) w = Math.round(srcH * ar);
  else h = Math.round(srcW / ar);
  w -= w % 2;
  h -= h % 2;
  const x = Math.round(Math.min(Math.max(centerX * srcW - w / 2, 0), srcW - w)) & ~1;
  const y = Math.round((srcH - h) / 2) & ~1;
  return { x, y, w, h };
}

export type ReframeInput = {
  /** A local file or URL that ffmpeg can read. */
  input: string;
  /** Extra ffmpeg input options (for example HTTP headers). */
  inputArgs?: string[];
  /** The clip in the input, in seconds. */
  start: number;
  duration: number;
  srcWidth: number;
  srcHeight: number;
  aspect: Aspect;
  signal?: AbortSignal;
};

/**
 * A reframe hook: returns the horizontal centre of the crop (0..1 of the source width),
 * or null to keep the centre. Face tracking (a crop path over time) goes here later.
 */
export type Reframer = (input: ReframeInput) => Promise<number | null>;

/** Keeps the centre crop. */
export const centerReframer: Reframer = async () => null;

const SAMPLE_W = 160;

/**
 * Finds the speaker with a cheap heuristic: skin colour that moves, in a few small frames.
 * Returns null (centre) when it is not sure. No native packages: ffmpeg gives raw RGB frames.
 */
export const subjectReframer: Reframer = async (o) => {
  const ar = aspectRatio(o.aspect);
  if (o.srcWidth / o.srcHeight <= ar * 1.05) return null; // Little or no side crop: nothing to move.
  const n = 6;
  const sh = Math.max(2, Math.round((SAMPLE_W * o.srcHeight) / o.srcWidth / 2) * 2);
  const args = [
    "-hide_banner", "-loglevel", "error", "-nostdin",
    ...(o.inputArgs ?? []),
    "-ss", o.start.toFixed(3), "-t", o.duration.toFixed(3), "-i", o.input,
    "-vf", `fps=${(n / Math.max(o.duration, 1)).toFixed(4)},scale=${SAMPLE_W}:${sh}`,
    "-frames:v", String(n), "-an", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
  ];
  const r = await runRaw(args, o.signal);
  if (!r) return null;
  const frame = SAMPLE_W * sh * 3;
  const frames: Buffer[] = [];
  for (let i = 0; i + frame <= r.length; i += frame) frames.push(r.subarray(i, i + frame));
  if (frames.length < 2) return null;
  return pickCenter(frames, SAMPLE_W, sh, ar);
};

/** Skin tone test in YCbCr (a common, simple range). */
function isSkin(r: number, g: number, b: number): boolean {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  return y > 50 && cb >= 80 && cb <= 130 && cr >= 136 && cr <= 175;
}

/**
 * The pure part of the heuristic, for tests: scores each column by skin pixels (more when they
 * move between frames, and more in the top 2/3), then picks the crop window with the best score.
 */
export function pickCenter(frames: Buffer[], w: number, h: number, ar: number): number | null {
  const col = new Float64Array(w);
  for (let f = 0; f < frames.length; f++) {
    const px = frames[f]!, prev = frames[f - 1] ?? frames[f + 1]!;
    for (let y = 0; y < h; y++) {
      const rowW = y < (h * 2) / 3 ? 1 : 0.4;
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 3;
        if (!isSkin(px[i]!, px[i + 1]!, px[i + 2]!)) continue;
        const motion = Math.abs(px[i]! - prev[i]!) + Math.abs(px[i + 1]! - prev[i + 1]!) + Math.abs(px[i + 2]! - prev[i + 2]!);
        col[x] = col[x]! + rowW * (0.4 + Math.min(1, motion / 60));
      }
    }
  }
  const total = col.reduce((a, b) => a + b, 0);
  // Too little skin (no person, or a screen recording): keep the centre.
  if (total < w * h * frames.length * 0.004) return null;
  const win = Math.max(1, Math.round(h * ar));
  let best = 0, bestAt = 0, sum = 0;
  for (let x = 0; x < w; x++) {
    sum += col[x]!;
    if (x >= win) sum -= col[x - win]!;
    if (x >= win - 1 && sum > best) { best = sum; bestAt = x - win + 1; }
  }
  const c0 = Math.round((w - win) / 2);
  let centerSum = 0;
  for (let x = c0; x < c0 + win; x++) centerSum += col[x]!;
  // Move only when the best window is clearly better than the centre, and holds most of the skin.
  if (best < centerSum * 1.25 || best < total * 0.45) return null;
  return (bestAt + win / 2) / w;
}

/** Runs ffmpeg and returns its stdout bytes, or null when it fails. */
async function runRaw(args: string[], signal?: AbortSignal): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const child = startProcess(bin.ffmpeg, args, { signal });
    const out: Buffer[] = [];
    child.stdout?.on("data", (b: Buffer) => out.push(b));
    child.stderr?.resume();
    child.once("error", () => resolve(null));
    child.once("close", (code) => {
      if (signal?.aborted) return reject(abortError(signal));
      resolve(code === 0 ? Buffer.concat(out) : null);
    });
  });
}
