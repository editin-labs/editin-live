// The cut planner: from the timed words of a talk to camera, the parts to keep.
// Pure functions, no AI: pauses, filler words, repeated words, retakes, and the setup at the start.

import type { Segment, Word } from "../types.js";

export type Range = { start: number; end: number };

export type CutReason = "head" | "tail" | "pause" | "filler" | "repeat" | "retake" | "setup";

export type Cut = Range & { reason: CutReason; text?: string };

export type CutOptions = {
  /** A silence longer than this (seconds) is made shorter. Default 0.7. */
  maxPause?: number;
  /** How much of a long silence stays (seconds). Default 0.3. */
  keepPause?: number;
  /** Cut "um", "uh" and other filler words. Default true. */
  fillers?: boolean;
  /** Cut a sentence when the speaker says it again soon after (a retake). Default true. */
  retakes?: boolean;
  /** Cut setup talk in the first minutes ("can you hear me?"). Default true. */
  setup?: boolean;
  /** Time kept before the first word and after the last word (seconds). Default 0.25 and 0.6. */
  headPad?: number;
  tailPad?: number;
  /**
   * The real silences of the audio (from ffmpeg silencedetect). When given, pauses are cut only
   * inside them, so a cut never takes speech that the transcript timed wrong.
   */
  silences?: Range[];
  /** Time kept around each word that stays (seconds). Word times are not exact. Default 0.12. */
  guard?: number;
  /** A cut shorter than this (seconds) is not made: it only makes the sound choppy. Default 0.25. */
  minCut?: number;
};

export type CutPlan = {
  /** The parts of the source to keep, in order, in source seconds. */
  keep: Range[];
  /** Each removed part and why. */
  cuts: Cut[];
  sourceDuration: number;
  editedDuration: number;
};

const FILLERS = new Set(["um", "umm", "uh", "uhh", "uhm", "erm", "er", "ah", "ahh", "hmm", "hm", "mm", "mhm"]);
const SETUP = [/can you (all )?(hear|see) me/i, /is (this|it|my mic) (on|working)/i, /are we live/i, /\bone (sec|second)\b/i, /\btesting,? testing\b/i, /let me (just )?(share|fix|turn on|mute)/i, /give it a (sec|second|minute)/i];
const SETUP_WINDOW = 180; // seconds from the start

/** A word in a simple form: lower case, no punctuation. */
export function norm(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, "");
}

/** A token that is not speech: "(music)", "[BLANK_AUDIO]", "♪". */
const NON_SPEECH = /^\s*([\[(].*[\])]|♪+|\*.*\*)\s*$/;

/**
 * Cleans a transcript before the cuts and the captions: drops non-speech tokens, and makes a word
 * that lasts too long (a timing error on music or noise) short. The end time is the reliable one,
 * so the word keeps its end.
 */
export function cleanSegments(segments: Segment[], maxWord = 1.2): Segment[] {
  const out: Segment[] = [];
  for (const s of segments) {
    if (NON_SPEECH.test(s.text)) continue;
    const words = s.words
      .filter((w) => !NON_SPEECH.test(w.text) && w.text.trim())
      .map((w) => (w.end - w.start > maxWord ? { ...w, start: Math.max(w.start, w.end - 0.5) } : w));
    if (s.words.length && !words.length) continue;
    const text = words.length ? words.map((w) => w.text.trim()).join(" ").replace(/\s+([,.!?;:])/g, "$1") : s.text;
    out.push({ start: words[0]?.start ?? s.start, end: words[words.length - 1]?.end ?? s.end, text, words });
  }
  return out;
}

/**
 * Moves word times to the real speech: a word that starts inside a silence starts when the silence
 * ends, and a word that ends inside a silence ends when it starts. Transcripts often put the first
 * word after a pause too early.
 */
export function snapToSpeech(segments: Segment[], silences: Range[]): Segment[] {
  if (!silences.length) return segments;
  const inside = (t: number) => silences.find((z) => t > z.start + 0.02 && t < z.end - 0.02);
  return segments.map((s) => {
    const words = s.words.map((w) => {
      let { start, end } = w;
      const a = inside(start);
      if (a && end > a.end + 0.05) start = a.end;
      const b = inside(end);
      if (b && b.start > start + 0.05) end = b.start;
      return start === w.start && end === w.end ? w : { ...w, start, end };
    });
    return words.length ? { ...s, start: words[0]!.start, end: words[words.length - 1]!.end, words } : s;
  });
}

/** All words in time order. A segment with no word times gives one "word" for the full segment. */
export function wordsOf(segments: Segment[]): Word[] {
  const out: Word[] = [];
  for (const s of segments) {
    if (s.words.length) out.push(...s.words);
    else out.push({ start: s.start, end: s.end, text: s.text });
  }
  return out.filter((w) => w.end > w.start).sort((a, b) => a.start - b.start);
}

/** Adds a range to a sorted list and joins it with ranges that touch it. */
function merge(ranges: Range[]): Range[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const out: Range[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end + 1e-6) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

/** The source minus the removed ranges. */
function subtract(total: Range, removed: Range[]): Range[] {
  const keep: Range[] = [];
  let at = total.start;
  for (const r of merge(removed)) {
    if (r.start > at) keep.push({ start: at, end: Math.min(r.start, total.end) });
    at = Math.max(at, r.end);
  }
  if (at < total.end) keep.push({ start: at, end: total.end });
  return keep;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** Plans the cuts of a talk to camera. */
export function planCuts(segments: Segment[], sourceDuration: number, opts: CutOptions = {}): CutPlan {
  const maxPause = opts.maxPause ?? 0.7;
  const keepPause = opts.keepPause ?? 0.3;
  const headPad = opts.headPad ?? 0.25;
  const tailPad = opts.tailPad ?? 0.6;
  const words = wordsOf(segments);
  const cuts: Cut[] = [];
  if (!words.length) return { keep: [{ start: 0, end: sourceDuration }], cuts: [], sourceDuration, editedDuration: sourceDuration };

  // 1. Setup talk at the start: a whole segment that matches, in the first minutes.
  const setupRanges: Range[] = [];
  if (opts.setup ?? true) {
    for (const s of segments) {
      if (s.start > SETUP_WINDOW) break;
      if (SETUP.some((re) => re.test(s.text))) {
        setupRanges.push({ start: s.start, end: s.end });
        cuts.push({ start: s.start, end: s.end, reason: "setup", text: s.text });
      }
    }
  }
  const inSetup = (w: Word) => setupRanges.some((r) => w.start >= r.start - 0.01 && w.end <= r.end + 0.01);
  const spoken = words.filter((w) => !inSetup(w));
  if (!spoken.length) return { keep: [{ start: 0, end: sourceDuration }], cuts: [], sourceDuration, editedDuration: sourceDuration };

  // 2. Before the first word and after the last word.
  const first = spoken[0]!;
  const last = spoken[spoken.length - 1]!;
  if (first.start - headPad > 0.05) cuts.push({ start: 0, end: first.start - headPad, reason: "head" });
  if (last.end + tailPad < sourceDuration - 0.05) cuts.push({ start: last.end + tailPad, end: sourceDuration, reason: "tail" });

  // 3. Filler words and a word said twice ("the the").
  const removedWords = new Set<Word>();
  if (opts.fillers ?? true) {
    for (const w of spoken) {
      if (FILLERS.has(norm(w.text)) && w.end - w.start < 1.5) {
        removedWords.add(w);
        cuts.push({ start: w.start, end: w.end, reason: "filler", text: w.text });
      }
    }
  }
  for (let i = 1; i < spoken.length; i++) {
    const a = spoken[i - 1]!;
    const b = spoken[i]!;
    const n = norm(a.text);
    // A real repeat is short. A long "word" is a transcription error (music, noise): leave it.
    if (n && n === norm(b.text) && b.start - a.end < 0.6 && b.start - a.start < 1.5 && !removedWords.has(a) && n.length <= 6) {
      removedWords.add(a);
      cuts.push({ start: a.start, end: b.start, reason: "repeat", text: a.text });
    }
  }

  // 4. Retakes: a sentence, then soon a new sentence that starts with the same 3 words. Keep the second try.
  if (opts.retakes ?? true) {
    const segs = segments.filter((s) => !setupRanges.some((r) => s.start >= r.start && s.end <= r.end));
    const wordsIn = (t: string) => t.split(/\s+/).map(norm).filter(Boolean);
    for (let i = 0; i + 1 < segs.length; i++) {
      const a = segs[i]!;
      const b = segs[i + 1]!; // the second try comes straight after the first
      const aw = wordsIn(a.text);
      const bw = wordsIn(b.text);
      if (aw.length < 4 || bw.length < aw.length || b.start - a.end > 8) continue;
      if (aw.slice(0, 3).join(" ") === bw.slice(0, 3).join(" ")) cuts.push({ start: a.start, end: b.start, reason: "retake", text: a.text });
    }
  }

  // 5. Long silences: keep a short pause, cut the rest.
  const guard = opts.guard ?? 0.12;
  const kept = spoken.filter((w) => !removedWords.has(w));
  const covered = merge(cuts.filter((c) => c.reason === "retake"));
  const inCut = (t: number) => covered.some((r) => t >= r.start && t < r.end);
  const half = keepPause / 2;
  if (opts.silences) {
    for (const z of opts.silences) {
      if (z.end - z.start > maxPause && !inCut(z.start)) cuts.push({ start: z.start + half, end: z.end - half, reason: "pause" });
    }
  } else {
    for (let i = 1; i < kept.length; i++) {
      const a = kept[i - 1]!;
      const b = kept[i]!;
      if (b.start - a.end > maxPause && !inCut(a.end)) cuts.push({ start: a.end + half, end: b.start - half, reason: "pause" });
    }
  }

  // 6. Protect the words that stay: no pause, filler or repeat cut may touch a kept word or its guard.
  const protectedZones = merge(kept.map((w) => ({ start: w.start - guard, end: w.end + guard })));
  const soft = new Set<CutReason>(["pause", "filler", "repeat"]);
  const minCut = opts.minCut ?? 0.25;
  const safe: Cut[] = [];
  for (const c of cuts) {
    if (!soft.has(c.reason)) { safe.push(c); continue; }
    for (const piece of subtract(c, protectedZones)) {
      if (piece.end - piece.start >= minCut) safe.push({ ...c, start: piece.start, end: piece.end });
    }
  }
  cuts.length = 0;
  cuts.push(...safe);

  // The plan: merge, drop tiny keeps, round.
  let keep = subtract({ start: 0, end: sourceDuration }, cuts);
  keep = keep.filter((r) => r.end - r.start >= 0.05).map((r) => ({ start: round(r.start), end: round(r.end) }));
  const editedDuration = round(keep.reduce((n, r) => n + (r.end - r.start), 0));
  cuts.sort((a, b) => a.start - b.start);
  return { keep, cuts: cuts.map((c) => ({ ...c, start: round(c.start), end: round(c.end) })), sourceDuration, editedDuration };
}

/** Maps a source time to the time in the edited video. A time inside a cut moves to the start of the next kept part. */
export function toEdited(keep: Range[], t: number): number {
  let out = 0;
  for (const r of keep) {
    if (t < r.start) return out;
    if (t <= r.end) return out + (t - r.start);
    out += r.end - r.start;
  }
  return out;
}

/** The segments of the edited video: words that were cut are gone, times are moved to the edited timeline. */
export function editedSegments(segments: Segment[], keep: Range[]): Segment[] {
  const isKept = (w: Word) => keep.some((r) => w.start >= r.start - 0.02 && w.end <= r.end + 0.02);
  const out: Segment[] = [];
  for (const s of segments) {
    const words = s.words.filter(isKept).map((w) => ({ start: toEdited(keep, w.start), end: toEdited(keep, w.end), text: w.text }));
    if (s.words.length && !words.length) continue;
    if (!s.words.length && !keep.some((r) => s.start >= r.start && s.start < r.end)) continue;
    const text = words.length ? words.map((w) => w.text).join(" ").replace(/\s+([,.!?;:])/g, "$1") : s.text;
    out.push({ start: words[0]?.start ?? toEdited(keep, s.start), end: words[words.length - 1]?.end ?? toEdited(keep, s.end), text, words });
  }
  return out;
}

/** A short summary of the cuts, by reason: { pause: { count, seconds }, ... }. */
export function cutSummary(plan: CutPlan): Record<CutReason, { count: number; seconds: number }> {
  const out = {} as Record<CutReason, { count: number; seconds: number }>;
  for (const c of plan.cuts) {
    const s = (out[c.reason] ??= { count: 0, seconds: 0 });
    s.count += 1;
    s.seconds = round(s.seconds + (c.end - c.start));
  }
  return out;
}
