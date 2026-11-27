// findMoments: the best moments of one transcript (a VOD). The port of clipsOf in the Editin app.
import type { Llm, Moment, Segment } from "../types.js";
import { CLIP_MAX, CLIP_MIN, CLIPS_SCHEMA, MAX_TRANSCRIPT_CHARS, cleanClips, clipSystem, overlaps, transcriptLines, type RawClip } from "./clips.js";

export type FindOptions = {
  /** How many moments at most (default 5). */
  max?: number;
  /** The shortest and longest clip in seconds (default 15 and 90). */
  minSeconds?: number;
  maxSeconds?: number;
  /** The most transcript characters in one model call (default 60 000, about 1 hour). A longer transcript is split. */
  maxChars?: number;
  signal?: AbortSignal;
  /** Called after each model call, with its cost (null if unknown) and its time in ms. */
  onCall?: (info: { costUsd: number | null; ms: number; llm: string }) => void;
};

/** One model call on a part of the transcript. `note` tells the model where the part is in a longer source. */
export async function askForMoments(segments: Segment[], llm: Llm, opts: FindOptions & { note?: string } = {}): Promise<Moment[]> {
  const min = opts.minSeconds ?? CLIP_MIN;
  const max = opts.maxSeconds ?? CLIP_MAX;
  const count = opts.max ?? 5;
  if (!segments.length) return [];
  const last = segments[segments.length - 1]!;
  // A part that is already short is one clip at most: a model call does not help.
  if (last.end - segments[0]!.start < min * 2) return [];
  const lines = transcriptLines(segments, opts.maxChars ?? MAX_TRANSCRIPT_CHARS).replace(/[<>]/g, "");
  const user = `<transcript>\n${lines}\n</transcript>\nThe last line ends at ${last.end.toFixed(1)} seconds.${opts.note ? `\n${opts.note}` : ""}`;
  const t0 = Date.now();
  const { data, costUsd } = await llm.json<{ clips: RawClip[] }>({
    system: clipSystem({ min, max, count }),
    user,
    schema: CLIPS_SCHEMA,
    // Room for the thinking of a reasoning model too; a call pays only for the tokens it uses.
    maxTokens: 8000,
    signal: opts.signal,
  });
  opts.onCall?.({ costUsd, ms: Date.now() - t0, llm: llm.name });
  return cleanClips(data?.clips ?? [], segments, { min, max, limit: count });
}

/** Splits the segments into parts of at most `maxChars` of transcript, with about 60 s of overlap. */
export function splitByChars(segments: Segment[], maxChars: number, overlapSeconds = 60): Segment[][] {
  const parts: Segment[][] = [];
  let i = 0;
  while (i < segments.length) {
    const part: Segment[] = [];
    let n = 0;
    let j = i;
    for (; j < segments.length; j++) {
      const len = segments[j]!.text.length + 10;
      if (part.length && n + len > maxChars) break;
      part.push(segments[j]!);
      n += len;
    }
    parts.push(part);
    if (j >= segments.length) break;
    // The next part starts about overlapSeconds before the end of this part, but always moves forward.
    const back = segments[j]!.start - overlapSeconds;
    let k = j;
    while (k - 1 > i && segments[k - 1]!.start >= back) k--;
    i = Math.max(k, i + 1);
  }
  return parts;
}

/**
 * The best moments of a whole transcript, best first by score. A transcript longer than maxChars is split into parts;
 * the parts go to the model 3 at a time, and the best moments with no overlap are kept.
 */
export async function findMoments(segments: Segment[], llm: Llm, opts: FindOptions = {}): Promise<Moment[]> {
  const count = opts.max ?? 5;
  const maxChars = opts.maxChars ?? MAX_TRANSCRIPT_CHARS;
  const segs = segments.filter((s) => s.text.trim()).sort((a, b) => a.start - b.start);
  if (!segs.length) return [];
  const parts = splitByChars(segs, maxChars);
  if (parts.length === 1) return byScore(await askForMoments(segs, llm, opts));
  const found: Moment[][] = new Array(parts.length);
  let next = 0;
  const worker = async () => {
    while (next < parts.length) {
      const i = next++;
      const p = parts[i]!;
      const note = `This is part ${i + 1} of ${parts.length} of a long video, from ${p[0]!.start.toFixed(0)} s to ${p[p.length - 1]!.end.toFixed(0)} s.`;
      found[i] = await askForMoments(p, llm, { ...opts, max: Math.min(count, 5), note });
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  const out: Moment[] = [];
  for (const m of byScore(found.flat())) {
    if (out.length >= count) break;
    if (!out.some((o) => overlaps(o, m))) out.push(m);
  }
  return out;
}

const byScore = (ms: Moment[]) => ms.map((m, i) => ({ m, i })).sort((a, b) => b.m.score - a.m.score || a.i - b.i).map((x) => x.m);
