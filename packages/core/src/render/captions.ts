// Captions for one clip: pick the words of the moment, move their times so the clip starts at 0,
// group them into short lines, and write ASS (burned in) and SRT (a plain file).
// All functions here are pure, so the tests need no ffmpeg.
import type { Segment, Word } from "../types.js";

/** One caption line: 2 to 4 words that show together. Times are in clip seconds. */
export type CaptionLine = { start: number; end: number; words: Word[] };

/** The look of the burned captions. Sizes are in output pixels. */
export type CaptionStyle = {
  /** The font family name (for ASS). */
  fontName: string;
  fontSize: number;
  /** The outline width in pixels. */
  outline: number;
  /** "#RRGGBB" colours. */
  textColor: string;
  highlightColor: string;
  outlineColor: string;
  /** The vertical centre of the caption line, from the top, in pixels. */
  centerY: number;
  /** The left and right margin in pixels. */
  marginX: number;
  /** The output size. */
  width: number;
  height: number;
  /** A soft box behind the text, for easy reading on any background. */
  box?: { color: string; opacity: number };
};

/** The default style for an output size. Large bold text in the lower third, clear of the app UI. */
export function defaultCaptionStyle(width: number, height: number, fontName = "Inter"): CaptionStyle {
  const tall = height > width * 1.2;
  // Size from the short side, so 1:1 and 16:9 do not get huge text.
  const base = Math.min(width, height * 0.5625);
  const fontSize = Math.round(base * 0.088);
  return {
    fontName,
    fontSize,
    outline: Math.max(2, Math.round(fontSize * 0.11)),
    textColor: "#FFFFFF",
    highlightColor: "#FFD60A",
    outlineColor: "#000000",
    // TikTok, Shorts and Reels put their buttons and the description in the bottom ~22%.
    // A tall clip puts the line at 68% of the height; a wide clip puts it lower.
    centerY: Math.round(height * (tall ? 0.68 : 0.8)),
    marginX: Math.round(width * 0.08),
    width,
    height,
  };
}

/** Cleans a word: one line, no double spaces. */
function clean(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Splits text evenly over a time span, one Word per word.
 * A longer word gets more time. Use it when the transcriber gives no word times.
 */
export function spreadWords(text: string, start: number, end: number): Word[] {
  const parts = clean(text).split(" ").filter(Boolean);
  if (parts.length === 0 || end <= start) return [];
  const weights = parts.map((p) => p.length + 2);
  const total = weights.reduce((a, b) => a + b, 0);
  const out: Word[] = [];
  let t = start;
  parts.forEach((p, i) => {
    const d = ((end - start) * weights[i]!) / total;
    out.push({ start: t, end: t + d, text: p });
    t += d;
  });
  return out;
}

/**
 * The words that are spoken inside [clipStart, clipEnd], with times moved so that clipStart is 0.
 * A word is in the clip when its middle is in the clip. Its times are cut to the clip.
 */
export function clipWords(segments: Segment[], clipStart: number, clipEnd: number): Word[] {
  const out: Word[] = [];
  for (const seg of segments) {
    if (seg.end < clipStart || seg.start > clipEnd) continue;
    const words = seg.words.length > 0 ? seg.words : spreadWords(seg.text, seg.start, seg.end);
    for (const w of words) {
      const text = clean(w.text);
      if (!text) continue;
      const mid = (w.start + w.end) / 2;
      if (mid < clipStart || mid > clipEnd) continue;
      const s = Math.max(w.start, clipStart) - clipStart;
      const e = Math.min(Math.max(w.end, w.start), clipEnd) - clipStart;
      out.push({ start: round3(s), end: round3(Math.max(e, s)), text });
    }
  }
  out.sort((a, b) => a.start - b.start);
  return out;
}

export type GroupOptions = {
  maxWords: number;
  maxChars: number;
  /** A silence longer than this (seconds) starts a new line. */
  maxGap: number;
  /** Break after a comma when the line has 2 words or more. */
  breakOnClause: boolean;
};

/** Short-form lines: 2 to 4 words. */
export const SHORT_LINES: GroupOptions = { maxWords: 4, maxChars: 16, maxGap: 0.5, breakOnClause: true };
/** Subtitle lines for the SRT file. */
export const SRT_LINES: GroupOptions = { maxWords: 9, maxChars: 42, maxGap: 0.8, breakOnClause: false };

const SENTENCE_END = /[.!?…]["')\]]*$/;
const CLAUSE_END = /[,;:]["')\]]*$/;

/** Groups words into lines. A line ends at a sentence end, a long silence, or the size limits. */
export function groupWords(words: Word[], opts: GroupOptions = SHORT_LINES): CaptionLine[] {
  const lines: Word[][] = [];
  let cur: Word[] = [];
  const chars = (ws: Word[]) => ws.reduce((n, w) => n + w.text.length, 0) + Math.max(0, ws.length - 1);
  for (const w of words) {
    const prev = cur.at(-1);
    if (prev) {
      const gap = w.start - prev.end;
      const full = cur.length >= opts.maxWords || chars([...cur, w]) > opts.maxChars;
      // Break after a comma only when the line already has 2 words, so lines do not get too short.
      const clause = opts.breakOnClause && CLAUSE_END.test(prev.text) && cur.length >= 2;
      if (full || gap > opts.maxGap || SENTENCE_END.test(prev.text) || clause) {
        lines.push(cur);
        cur = [];
      }
    }
    cur.push(w);
  }
  if (cur.length) lines.push(cur);

  // Join a lone word to the line before it, when that line has room and no sentence ends between them.
  const merged: Word[][] = [];
  for (const line of lines) {
    const last = merged.at(-1);
    if (
      line.length === 1 &&
      last &&
      last.length < opts.maxWords &&
      !SENTENCE_END.test(last.at(-1)!.text) &&
      chars([...last, ...line]) <= opts.maxChars &&
      line[0]!.start - last.at(-1)!.end <= opts.maxGap
    ) {
      last.push(line[0]!);
    } else {
      merged.push(line);
    }
  }
  return merged.map((ws) => ({ start: ws[0]!.start, end: ws.at(-1)!.end, words: ws }));
}

/**
 * Sets the screen times of lines: a line stays until the next line starts when the gap is short,
 * and it shows for a minimum time. Lines never overlap.
 */
export function timeLines(lines: CaptionLine[], clipDuration: number, holdGap = 0.6, minShow = 0.4): CaptionLine[] {
  return lines.map((l, i) => {
    const next = lines[i + 1];
    let end = l.end;
    if (next && next.start - end <= holdGap) end = next.start;
    else end = Math.max(end, Math.min(l.end + 0.3, next ? next.start : clipDuration));
    if (end - l.start < minShow) end = Math.min(l.start + minShow, next ? next.start : clipDuration);
    end = Math.min(end, clipDuration);
    return { ...l, end: round3(Math.max(end, l.start)) };
  });
}

/** One state of a line on screen: which word is the one spoken now (-1: none). */
export type CaptionFrame = { start: number; end: number; line: CaptionLine; active: number };

/** The frames of each line: the word that is spoken now gets the highlight until the next word starts. */
export function lineFrames(lines: CaptionLine[]): CaptionFrame[] {
  const out: CaptionFrame[] = [];
  for (const line of lines) {
    const ws = line.words;
    // Before the first word starts (not usual), show the line with no highlight.
    if (ws[0]!.start > line.start + 0.01) out.push({ start: line.start, end: ws[0]!.start, line, active: -1 });
    ws.forEach((w, i) => {
      const s = Math.max(w.start, line.start);
      const e = i + 1 < ws.length ? ws[i + 1]!.start : line.end;
      if (e - s > 0.005) out.push({ start: round3(s), end: round3(e), line, active: i });
    });
  }
  return out;
}

// ---------- ASS ----------

/** "#RRGGBB" to the ASS colour form "&H00BBGGRR". */
export function assColor(hex: string, alpha = 0): string {
  const h = hex.replace("#", "");
  const r = h.slice(0, 2), g = h.slice(2, 4), b = h.slice(4, 6);
  const a = alpha.toString(16).padStart(2, "0");
  return `&H${a}${b}${g}${r}`.toUpperCase();
}

/** Seconds to the ASS time form "H:MM:SS.cc". */
export function assTime(sec: number): string {
  const cs = Math.max(0, Math.round(sec * 100));
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(c).padStart(2, "0")}`;
}

/** Makes text safe for an ASS event: no override blocks, no escape codes, one line. */
export function assEscape(text: string): string {
  return clean(text)
    .replace(/\\/g, "\\​") // A zero-width space after "\" stops "\N", "\h" and "\n" codes.
    .replace(/\{/g, "(")
    .replace(/\}/g, ")");
}

export type AssOptions = {
  style: CaptionStyle;
  /** Show a small "editin-live" mark in the top right corner for the whole clip. */
  watermark?: { duration: number } | null;
};

/** Builds a full ASS file. Each word gets its own event, with that word in the highlight colour. */
export function buildAss(lines: CaptionLine[], opts: AssOptions): string {
  const s = opts.style;
  const marginV = Math.max(0, Math.round(s.height - s.centerY - s.fontSize * 0.5));
  const markSize = Math.max(14, Math.round(s.fontSize * 0.36));
  const head = [
    "[Script Info]",
    "; Made by editin-live",
    "ScriptType: v4.00+",
    `PlayResX: ${s.width}`,
    `PlayResY: ${s.height}`,
    "WrapStyle: 0",
    "ScaledBorderAndShadow: yes",
    "YCbCr Matrix: TV.709",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Caption,${s.fontName},${s.fontSize},${assColor(s.textColor)},${assColor(s.highlightColor)},${s.box ? assColor(s.box.color, Math.round((1 - s.box.opacity) * 255)) : assColor(s.outlineColor)},${assColor("#000000", 0x80)},-1,0,0,0,100,100,0,0,${s.box ? 3 : 1},${s.box ? Math.round(s.fontSize * 0.28) : s.outline},0,2,${s.marginX},${s.marginX},${marginV},1`,
    `Style: Mark,${s.fontName},${markSize},${assColor("#FFFFFF", 0x40)},${assColor("#FFFFFF")},${assColor("#000000", 0x80)},${assColor("#000000", 0x80)},-1,0,0,0,100,100,0,0,1,${Math.max(1, Math.round(markSize * 0.08))},0,9,${Math.round(s.width * 0.04)},${Math.round(s.width * 0.04)},${Math.round(s.height * 0.035)},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  const hi = assColor(s.highlightColor);
  const events: string[] = [];
  for (const f of lineFrames(lines)) {
    const text = f.line.words
      .map((w, i) => (i === f.active ? `{\\c${hi}}${assEscape(w.text)}{\\r}` : assEscape(w.text)))
      .join(" ");
    events.push(`Dialogue: 0,${assTime(f.start)},${assTime(f.end)},Caption,,0,0,0,,${text}`);
  }
  if (opts.watermark) {
    events.push(`Dialogue: 1,${assTime(0)},${assTime(opts.watermark.duration)},Mark,,0,0,0,,editin-live`);
  }
  return [...head, ...events, ""].join("\n");
}

// ---------- SRT ----------

/** Seconds to the SRT time form "HH:MM:SS,mmm". */
export function srtTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const r = ms % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(r).padStart(3, "0")}`;
}

/** Builds a plain SRT file from the words of the clip. */
export function buildSrt(words: Word[], clipDuration: number): string {
  const lines = timeLines(groupWords(words, SRT_LINES), clipDuration, 0.3, 0.8);
  return lines
    .map((l, i) => {
      // "-->" in the text would break some SRT readers.
      const text = l.words.map((w) => w.text).join(" ").replace(/-->/g, "->");
      return `${i + 1}\n${srtTime(l.start)} --> ${srtTime(l.end)}\n${text}\n`;
    })
    .join("\n");
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
