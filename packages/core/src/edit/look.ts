// The look of an edit: caption style, brand font and colours, watermark, intro and outro, zoom cuts.
// It comes from flags and from an optional brand file (editin-live.json). checkLook checks it.

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { defaultCaptionStyle, type CaptionStyle, type GroupOptions } from "../render/captions.js";
import { loadCaptionFont, TrueTypeFont } from "../render/font.js";

export type CaptionPreset = "bold" | "clean" | "karaoke" | "none";
export type Corner = "top-right" | "top-left" | "bottom-right" | "bottom-left";

export type Look = {
  captions?: {
    /** bold (default): large, the spoken word in colour. clean: smaller subtitles, no colour. karaoke: big, 3 words, the spoken word in colour. none. */
    style?: CaptionPreset;
    /** A .ttf font file. */
    font?: string;
    /** "#RRGGBB". */
    color?: string;
    /** The colour of the spoken word. */
    highlight?: string;
    /** Where the line sits. Default bottom. */
    position?: "bottom" | "middle" | "top";
    /** Text height as a percent of the video height. */
    size?: number;
    /** A soft dark box behind the text. Default: on for clean, off for the others. */
    box?: boolean;
  };
  /** A logo in a corner, for the whole video. */
  watermark?: { image: string; position?: Corner; opacity?: number; width?: number };
  /** A video to put before and after the edit. */
  intro?: string;
  outro?: string;
  /** A small zoom on every other cut, so jump cuts look edited. Default true. */
  zoom?: boolean | { amount?: number };
};

export const BRAND_FILE = "editin-live.json";

/** The file types that each path of a look may have. */
const FONT_TYPES = [".ttf"];
const IMAGE_TYPES = [".png", ".jpg", ".jpeg", ".webp"];
const VIDEO_TYPES = [".mp4", ".mov", ".m4v", ".mkv", ".webm"];

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, "must be a colour like #FFA800");

/**
 * The shape of a look. The values go into ffmpeg filters and caption files, so each one must have
 * the right type and range: a text in a number field could add a filter.
 */
const lookSchema = z
  .object({
    captions: z
      .object({
        style: z.enum(["bold", "clean", "karaoke", "none"]).optional(),
        font: z.string().min(1).optional(),
        color: color.optional(),
        highlight: color.optional(),
        position: z.enum(["bottom", "middle", "top"]).optional(),
        size: z.number().min(1).max(20).optional(),
        box: z.boolean().optional(),
      })
      .strict()
      .optional(),
    watermark: z
      .object({
        image: z.string().min(1),
        position: z.enum(["top-right", "top-left", "bottom-right", "bottom-left"]).optional(),
        opacity: z.number().min(0).max(1).optional(),
        width: z.number().min(1).max(50).optional(),
      })
      .strict()
      .optional(),
    intro: z.string().min(1).optional(),
    outro: z.string().min(1).optional(),
    zoom: z.union([z.boolean(), z.object({ amount: z.number().min(1).max(2).optional() }).strict()]).optional(),
  })
  .strict();

/** An error for a look that is not valid. The message tells the field and the problem. */
export class LookError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LookError";
  }
}

/** Checks that a path of a look is a file with one of the types. */
function checkFile(path: string | undefined, field: string, types: string[]): string[] {
  if (path === undefined) return [];
  if (!types.includes(extname(path).toLowerCase())) return [`${field} must be a ${types.join(", ")} file (got ${path})`];
  try {
    if (statSync(path).isFile()) return [];
  } catch {
    // Not there: the message below.
  }
  return [`${field} is not a file: ${path}`];
}

/**
 * Checks a look: the types and ranges of its values, and the files that it names.
 * The paths must be absolute or relative to `base`. Returns the look with absolute paths.
 * Throws a LookError that names the source (`from`, for example the brand file).
 */
export function checkLook(input: unknown, from = "The look", base = process.cwd()): Look {
  const parsed = lookSchema.safeParse(input ?? {});
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".") || "(top)"}: ${i.message}`);
    throw new LookError(`${from} is not valid: ${problems.join("; ")}`);
  }
  const raw = parsed.data;
  const abs = (p?: string) => (p === undefined ? undefined : isAbsolute(p) ? p : resolve(base, p));
  const look: Look = {
    ...raw,
    captions: raw.captions ? { ...raw.captions, font: abs(raw.captions.font) } : undefined,
    watermark: raw.watermark ? { ...raw.watermark, image: abs(raw.watermark.image)! } : undefined,
    intro: abs(raw.intro),
    outro: abs(raw.outro),
  };
  const problems = [
    ...checkFile(look.captions?.font, "captions.font", FONT_TYPES),
    ...checkFile(look.watermark?.image, "watermark.image", IMAGE_TYPES),
    ...checkFile(look.intro, "intro", VIDEO_TYPES),
    ...checkFile(look.outro, "outro", VIDEO_TYPES),
  ];
  if (problems.length) throw new LookError(`${from} is not valid: ${problems.join("; ")}`);
  return dropUndefined(look);
}

/** Removes the keys with no value, so a checked look merges like the input. */
function dropUndefined(look: Look): Look {
  const out = Object.fromEntries(Object.entries(look).filter(([, v]) => v !== undefined)) as Look;
  if (out.captions) out.captions = Object.fromEntries(Object.entries(out.captions).filter(([, v]) => v !== undefined));
  return out;
}

/** Reads and checks a brand file. File paths in it are relative to the file. */
export function loadLook(path: string): Look {
  const file = resolve(path);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new LookError(`Could not read the brand file ${file}: ${e instanceof SyntaxError ? "it is not valid JSON" : (e as Error).message}`);
  }
  return checkLook(raw, `The brand file ${file}`, dirname(file));
}

/** The brand file in the folder, when there is one. */
export function findLook(cwd = process.cwd()): Look | null {
  const p = resolve(cwd, BRAND_FILE);
  return existsSync(p) ? loadLook(p) : null;
}

/** Joins looks: later ones win, key by key. */
export function mergeLooks(...looks: (Look | null | undefined)[]): Look {
  const out: Look = {};
  for (const l of looks) {
    if (!l) continue;
    const set = Object.fromEntries(Object.entries(l.captions ?? {}).filter(([, v]) => v !== undefined && v !== ""));
    if (Object.keys(set).length) out.captions = { ...out.captions, ...set };
    if (l.watermark) out.watermark = l.watermark;
    if (l.intro) out.intro = l.intro;
    if (l.outro) out.outro = l.outro;
    if (l.zoom !== undefined) out.zoom = l.zoom;
  }
  return out;
}

/** The font for the captions: the brand font, else the default one. */
export function captionFont(look: Look): { font: TrueTypeFont; path: string } | null {
  const p = look.captions?.font;
  if (p) {
    if (!existsSync(p)) throw new Error(`The caption font is not there: ${p}`);
    return { font: new TrueTypeFont(readFileSync(p)), path: p };
  }
  return loadCaptionFont();
}

/** The caption style and line length for a preset, at an output size. */
export function captionStyleFor(look: Look, size: { width: number; height: number }, family: string): { style: CaptionStyle; lines: GroupOptions | undefined } {
  const c = look.captions ?? {};
  const preset = c.style ?? "bold";
  const style = defaultCaptionStyle(size.width, size.height, family);
  const tall = size.height > size.width * 1.2;
  let lines: GroupOptions | undefined;
  // Text height is a percent of the shorter side of a wide frame, or of the width of a tall one.
  const base = tall ? size.width * 1.6 : size.height;
  const put = (pct: number) => (style.fontSize = Math.round(base * (c.size ?? pct) / 100));
  switch (preset) {
    case "clean":
      put(4);
      style.highlightColor = c.color ?? "#FFFFFF";
      style.outline = 0;
      lines = { maxWords: 8, maxChars: 40, maxGap: 0.7, breakOnClause: true };
      break;
    case "karaoke":
      put(tall ? 6 : 6.5);
      style.highlightColor = "#FFA800";
      style.outline = Math.max(3, Math.round(style.fontSize * 0.14));
      lines = { maxWords: 3, maxChars: 18, maxGap: 0.5, breakOnClause: true };
      break;
    default:
      put(tall ? 5.5 : 5);
      style.outline = Math.max(2, Math.round(style.fontSize * 0.12));
      lines = tall ? undefined : { maxWords: 7, maxChars: 34, maxGap: 0.7, breakOnClause: true };
  }
  const box = c.box ?? preset === "clean";
  if (box) {
    style.box = { color: "#000000", opacity: 0.62 };
    if (preset !== "clean") style.outline = Math.max(0, Math.round(style.fontSize * 0.04));
  }
  if (c.color) style.textColor = c.color;
  if (c.highlight) style.highlightColor = c.highlight;
  const pos = c.position ?? "bottom";
  style.centerY = Math.round(size.height * (pos === "top" ? 0.14 : pos === "middle" ? (tall ? 0.62 : 0.72) : tall ? 0.72 : preset === "karaoke" ? 0.82 : 0.86));
  return { style, lines };
}

/** The zoom expression for ffmpeg's zoompan: every other kept part is zoomed in a little. */
export function zoomRanges(keep: { start: number; end: number }[], minLen = 1.5): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let at = 0;
  keep.forEach((r, i) => {
    const len = r.end - r.start;
    if (i % 2 === 1 && len >= minLen) out.push({ start: at, end: at + len });
    at += len;
  });
  return out;
}
