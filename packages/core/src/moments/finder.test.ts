import { describe, expect, it } from "vitest";
import { findMoments, splitByChars } from "./finder.js";
import { clip, fakeLlm, fakeSegments } from "./test-helpers.js";

describe("findMoments", () => {
  it("returns the moments best first by score", async () => {
    const llm = fakeLlm(() => [clip(0, 30, 50), clip(100, 130, 90)]);
    const out = await findMoments(fakeSegments(0, 300), llm);
    expect(out.map((m) => m.start)).toEqual([100, 0]);
    expect(llm.calls[0]).toContain("The last line ends at 299.9 seconds.");
  });

  it("does not call the model for a very short transcript", async () => {
    const llm = fakeLlm(() => [clip(0, 20)]);
    expect(await findMoments(fakeSegments(0, 20), llm)).toEqual([]);
    expect(llm.calls.length).toBe(0);
  });

  it("splits a long transcript, then keeps the best moments with no overlap", async () => {
    const segs = fakeSegments(0, 1200);
    const llm = fakeLlm((lines) => [clip(lines[0]! + 10, lines[0]! + 40, lines[0]! / 10)]);
    const costs: (number | null)[] = [];
    const out = await findMoments(segs, llm, { maxChars: 3000, max: 3, onCall: (i) => costs.push(i.costUsd) });
    expect(llm.calls.length).toBeGreaterThan(2);
    expect(costs.length).toBe(llm.calls.length);
    expect(out.length).toBe(3);
    expect(out[0]!.score).toBeGreaterThanOrEqual(out[1]!.score);
  });
});

describe("splitByChars", () => {
  it("covers all segments with overlapping parts that always move forward", () => {
    const segs = fakeSegments(0, 1000);
    const parts = splitByChars(segs, 2000, 60);
    expect(parts[0]![0]).toBe(segs[0]);
    expect(parts.at(-1)!.at(-1)).toBe(segs.at(-1));
    for (let i = 1; i < parts.length; i++) {
      const prevEnd = parts[i - 1]!.at(-1)!.end;
      expect(parts[i]![0]!.start).toBeLessThan(prevEnd);
      expect(parts[i]![0]!.start).toBeGreaterThan(parts[i - 1]![0]!.start);
    }
  });
});
