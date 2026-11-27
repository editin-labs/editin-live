// A rolling moment finder for live streams and long VODs.
// Each push adds speech. When enough new speech is in, the model reads the newest window plus some overlap.
import type { Llm, Moment, Segment } from "../types.js";
import { overlaps } from "./clips.js";
import { askForMoments, type FindOptions } from "./finder.js";

export type MomentStreamOptions = {
  llm: Llm;
  /** The new speech that one model call reads, in seconds (default 180). */
  window?: number;
  /** The seconds before the window that the model reads again, so a moment across a window edge is found (default 60). */
  overlap?: number;
  /** Stop after this many moments (default: no limit). */
  maxMoments?: number;
  /** The most moments from one window (default 3). */
  perWindow?: number;
  minSeconds?: number;
  maxSeconds?: number;
  signal?: AbortSignal;
  onCall?: FindOptions["onCall"];
};

export type MomentStream = {
  /** Adds segments (in time order). Returns only the moments that are new. */
  push(segments: Segment[]): Promise<Moment[]>;
  /** Reads the rest of the speech and gives the moments that were held back. Call it once, at the end. */
  flush(): Promise<Moment[]>;
  /** All the moments that the stream gave, in the order it gave them. */
  readonly moments: readonly Moment[];
  /** The moments that touch the end of the newest window: the speech can continue, so they wait. */
  readonly held: readonly Moment[];
  /** The time up to which the model read the speech. */
  readonly analyzedTo: number;
  /** The total cost of the model calls (null when a provider did not report it). */
  readonly costUsd: number | null;
};

type Slice = { segs: Segment[]; final: boolean };

export function createMomentStream(opts: MomentStreamOptions): MomentStream {
  const window = opts.window ?? 180;
  const overlap = opts.overlap ?? 60;
  const perWindow = opts.perWindow ?? 3;
  const maxMoments = opts.maxMoments ?? Infinity;
  const segs: Segment[] = [];
  const emitted: Moment[] = [];
  let held: Moment[] = [];
  let analyzedTo: number | null = null;
  let cost: number | null = 0;
  let queue: Promise<unknown> = Promise.resolve();
  let flushed = false;

  const onCall: FindOptions["onCall"] = (info) => {
    cost = cost === null || info.costUsd === null ? null : cost + info.costUsd;
    opts.onCall?.(info);
  };
  const full = () => emitted.length >= maxMoments;
  const lastEnd = () => (segs.length ? segs[segs.length - 1]!.end : 0);

  /** The next windows to read. Not final: only while a full window (80% or more) of new speech waits. */
  function nextSlices(final: boolean): Slice[] {
    const out: Slice[] = [];
    if (!segs.length) return out;
    let from = analyzedTo ?? segs[0]!.start;
    for (;;) {
      const pending = lastEnd() - from;
      if (pending <= 0.01 || (!final && pending < window * 0.8)) break;
      // Take all the rest if it is short, else one window.
      const to = pending <= window * 1.5 ? Infinity : from + window;
      const fresh = segs.filter((s) => s.end > from + 0.01 && s.start < to);
      if (!fresh.length) break;
      const ctx = segs.filter((s) => s.start >= from - overlap && s.end <= from + 0.01);
      const end = fresh[fresh.length - 1]!.end;
      const isLast = end >= lastEnd() - 0.01;
      out.push({ segs: [...ctx, ...fresh], final: final && isLast });
      from = end;
    }
    return out;
  }

  /** Keeps the new moments: drops overlaps, holds back the ones at the window end, frees the old held ones. */
  function take(found: Moment[], slice: Slice): Moment[] {
    const lastLine = slice.segs[slice.segs.length - 1]!;
    const fresh: Moment[] = [];
    const newHeld: Moment[] = [];
    for (const m of found) {
      if (emitted.some((e) => overlaps(e, m)) || fresh.some((e) => overlaps(e, m)) || newHeld.some((e) => overlaps(e, m))) continue;
      // The moment has the last line of the window in it: the idea can continue in the next push.
      if (!slice.final && m.end > lastLine.start + 0.01) newHeld.push(m);
      else fresh.push(m);
    }
    // A held moment that the model found again (in the overlap) is replaced by the new one. The others are ready now.
    for (const h of held) {
      if ([...fresh, ...newHeld].some((m) => overlaps(m, h))) continue;
      fresh.push(h);
    }
    held = newHeld;
    const out: Moment[] = [];
    for (const m of fresh.sort((a, b) => a.start - b.start)) {
      if (full()) break;
      emitted.push(m);
      out.push(m);
    }
    return out;
  }

  async function run(final: boolean): Promise<Moment[]> {
    if (full()) return [];
    const slices = nextSlices(final);
    if (!slices.length) {
      if (!final) return [];
      // No new speech: the held moments are ready now.
      const out: Moment[] = [];
      for (const h of held.sort((a, b) => a.start - b.start)) {
        if (full()) break;
        emitted.push(h);
        out.push(h);
      }
      held = [];
      return out;
    }
    // Send the windows of one push at the same time (a long VOD chunk has many), then keep their moments in order.
    const found = await Promise.all(
      slices.map((s) =>
        askForMoments(s.segs, opts.llm, {
          max: perWindow,
          minSeconds: opts.minSeconds,
          maxSeconds: opts.maxSeconds,
          signal: opts.signal,
          onCall,
          note: s.final ? undefined : "This is the newest part of a longer stream: the speech continues after the last line.",
        }),
      ),
    );
    const out: Moment[] = [];
    slices.forEach((s, i) => out.push(...take(found[i]!, s)));
    analyzedTo = slices[slices.length - 1]!.segs.at(-1)!.end;
    if (final) held = [];
    // Forget old speech that no window reads again.
    const keepFrom = analyzedTo - overlap - 1;
    while (segs.length && segs[0]!.end < keepFrom) segs.shift();
    return out;
  }

  /** Runs the calls one after the other, in the order of the pushes. */
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = queue.then(fn);
    queue = p.catch(() => undefined);
    return p;
  };

  return {
    push(newSegs) {
      return serial(async () => {
        if (flushed) throw new Error("push() after flush()");
        for (const s of newSegs) {
          if (!s.text.trim() || !(s.end > s.start)) continue;
          // Skip a segment that the stream has already (the pipeline can send a chunk edge twice).
          const prev = segs[segs.length - 1];
          if ((prev && s.start < prev.end - 0.05) || (analyzedTo !== null && s.start < analyzedTo - 0.05)) continue;
          segs.push(s);
        }
        return run(false);
      });
    },
    flush() {
      return serial(async () => {
        if (flushed) return [];
        flushed = true;
        return run(true);
      });
    },
    get moments() {
      return emitted;
    },
    get held() {
      return held;
    },
    get analyzedTo() {
      return analyzedTo ?? (segs[0]?.start ?? 0);
    },
    get costUsd() {
      return cost;
    },
  };
}
