// Helpers for the moment tests (not exported from the package).
import type { Llm, Segment } from "../types.js";
import type { RawClip } from "./clips.js";

/** Segments of `len` seconds each from `from` to `to`, with one word each second. Text: "w<start>". */
export function fakeSegments(from: number, to: number, len = 5): Segment[] {
  const out: Segment[] = [];
  for (let t = from; t + len <= to + 1e-9; t += len) {
    const words = Array.from({ length: len }, (_, i) => ({ start: t + i, end: t + i + 0.9, text: `w${t + i}` }));
    out.push({ start: t, end: t + len - 0.1, text: words.map((w) => w.text).join(" "), words });
  }
  return out;
}

/** The times of the lines that the model got in its user message. */
export function linesOf(user: string): number[] {
  return [...user.matchAll(/^\[(\d+(?:\.\d+)?)\]/gm)].map((m) => Number(m[1]));
}

/** A fake model. `pick` gets the line times of each call and returns the clips. */
export function fakeLlm(pick: (lines: number[], user: string) => RawClip[]): Llm & { calls: string[] } {
  const calls: string[] = [];
  return {
    name: "fake",
    calls,
    async json<T>(req: { user: string }) {
      calls.push(req.user);
      return { data: { clips: pick(linesOf(req.user), req.user) } as T, costUsd: 0.001 };
    },
  };
}

export const clip = (start: number, end: number, score = 70): RawClip => ({ start, end, title: `c${start}`, hook: "h", why: "y", score });
