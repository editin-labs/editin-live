// Turns timed words into Segments of about one sentence or one caption line.
import type { Segment, Word } from "../types.js";

export type GroupOptions = {
  /** Start a new segment after this many characters (default 84). */
  maxChars?: number;
  /** Start a new segment when a segment is this long in seconds (default 10). */
  maxSeconds?: number;
  /** Start a new segment at a pause of this many seconds (default 0.9). */
  maxGap?: number;
};

const SENTENCE_END = /[.!?…]["')\]]*$/;
const SOFT_BREAK = /[,;:—–-]["')\]]*$/;

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function makeSegment(words: Word[]): Segment {
  return {
    start: words[0]!.start,
    end: words[words.length - 1]!.end,
    text: joinWords(words.map((w) => w.text)),
    words,
  };
}

/** Joins word texts with spaces, with no space before punctuation. */
export function joinWords(texts: string[]): string {
  return texts
    .map((t) => t.trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+([.,!?;:%…)\]}])/g, "$1")
    .replace(/([(\[{])\s+/g, "$1")
    .trim();
}

/** Groups words into segments: a break at the end of a sentence, at a long pause, or when a line is too long. */
export function groupWords(input: Word[], opts: GroupOptions = {}): Segment[] {
  const maxChars = opts.maxChars ?? 84;
  const maxSeconds = opts.maxSeconds ?? 10;
  const maxGap = opts.maxGap ?? 0.9;
  const words = input.filter((w) => w.text.trim()).slice().sort((a, b) => a.start - b.start);
  const out: Segment[] = [];
  let cur: Word[] = [];
  let chars = 0;

  for (const w of words) {
    const prev = cur[cur.length - 1];
    if (prev) {
      const gap = w.start - prev.end;
      const len = w.end - cur[0]!.start;
      const breakHere =
        gap >= maxGap ||
        chars + 1 + w.text.trim().length > maxChars ||
        len > maxSeconds ||
        // A soft break (comma) only when the line is already well filled.
        (SOFT_BREAK.test(prev.text) && chars > maxChars * 0.6);
      if (breakHere) {
        out.push(makeSegment(cur));
        cur = [];
        chars = 0;
      }
    }
    cur.push(w);
    chars += (chars ? 1 : 0) + w.text.trim().length;
    if (SENTENCE_END.test(w.text.trim()) && cur.length >= 2) {
      out.push(makeSegment(cur));
      cur = [];
      chars = 0;
    }
  }
  if (cur.length) out.push(makeSegment(cur));
  return out;
}

/**
 * Uses the provider's own segments (they carry punctuation) and puts each word in the segment
 * that holds its midpoint. When a segment has the same number of tokens as words, the words take
 * the punctuated tokens, so captions show "Hello," and not "Hello".
 * Segments that are too long are split again with groupWords.
 */
export function alignWordsToSegments(
  segments: { start: number; end: number; text: string }[],
  words: Word[],
  opts: GroupOptions = {},
): Segment[] {
  if (words.length === 0) {
    return segments
      .filter((s) => s.text.trim())
      .map((s) => ({ start: s.start, end: s.end, text: s.text.trim(), words: [] }));
  }
  if (segments.length === 0) return groupWords(words, opts);
  const sorted = words.slice().sort((a, b) => a.start - b.start);
  const buckets: Word[][] = segments.map(() => []);
  let si = 0;
  for (const w of sorted) {
    const mid = (w.start + w.end) / 2;
    while (si < segments.length - 1 && mid >= segments[si]!.end && mid >= segments[si + 1]!.start) si++;
    buckets[si]!.push(w);
  }
  const out: Segment[] = [];
  segments.forEach((s, i) => {
    let ws = buckets[i]!;
    if (ws.length === 0) return;
    const tokens = s.text.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === ws.length) ws = ws.map((w, j) => ({ ...w, text: tokens[j]! }));
    const maxChars = opts.maxChars ?? 84;
    const maxSeconds = opts.maxSeconds ?? 10;
    const seg = makeSegment(ws);
    if (seg.text.length > maxChars * 1.5 || seg.end - seg.start > maxSeconds * 1.5) out.push(...groupWords(ws, opts));
    else out.push(seg);
  });
  return out;
}

/** Moves all times by `offset` seconds (chunk time to source time). */
export function shiftSegments(segments: Segment[], offset: number): Segment[] {
  return segments.map((s) => ({
    start: round(s.start + offset),
    end: round(s.end + offset),
    text: s.text,
    words: s.words.map((w) => ({ start: round(w.start + offset), end: round(w.end + offset), text: w.text })),
  }));
}
