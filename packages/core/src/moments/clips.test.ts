import { describe, expect, it } from "vitest";
import type { Segment } from "../types.js";
import { cleanClips, momentId, textOf, transcriptLines } from "./clips.js";
import { clip, fakeSegments } from "./test-helpers.js";

const segs = fakeSegments(0, 300); // lines at 0, 5, 10 ... 295; each ends at start + 4.9

describe("cleanClips", () => {
  it("snaps the start to a line start and the end to a line end", () => {
    const [m] = cleanClips([clip(12.4, 41.2)], segs);
    expect(m!.start).toBe(10);
    expect(m!.end).toBe(39.9);
    expect(m!.text.startsWith("w10 ")).toBe(true);
    expect(m!.text.endsWith(" w39")).toBe(true);
  });

  it("uses the transcript text, not the model's words, and cuts long fields", () => {
    const [m] = cleanClips([{ ...clip(0, 30), title: "x".repeat(500), hook: "  a \n b  " }], segs);
    expect(m!.title.length).toBe(80);
    expect(m!.hook).toBe("a b");
    expect(m!.text).toContain("w0 w1");
  });

  it("drops clips with times that are not numbers, and a raw value that is not a list", () => {
    expect(cleanClips([clip(NaN, 30), { ...clip(0, 30), end: Infinity }], segs)).toEqual([]);
    expect(cleanClips(null as never, segs)).toEqual([]);
    expect(cleanClips([clip(0, 30)], [])).toEqual([]);
  });

  it("cuts a clip that is too long to the last line end inside the limit", () => {
    const [m] = cleanClips([clip(0, 200)], segs);
    expect(m!.start).toBe(0);
    expect(m!.end).toBe(89.9);
  });

  it("cuts on a word end when one line is longer than the limit, so no word is cut", () => {
    const long: Segment[] = fakeSegments(0, 120, 120);
    const [m] = cleanClips([clip(0, 120)], long, { max: 60 });
    expect(m!.end).toBe(59.9);
    expect(m!.text.split(" ").at(-1)).toBe("w59");
  });

  it("drops a clip that is too short", () => {
    expect(cleanClips([clip(0, 6)], segs)).toEqual([]);
  });

  it("clamps times outside the speech", () => {
    const [m] = cleanClips([clip(-20, 30)], segs);
    expect(m!.start).toBe(0);
    expect(cleanClips([clip(400, 450)], segs)).toEqual([]);
  });

  it("keeps the first of two clips on the same part, and stops at the limit", () => {
    const out = cleanClips([clip(0, 30), clip(20, 50), clip(100, 130), clip(200, 230)], segs, { limit: 2 });
    expect(out.map((m) => m.start)).toEqual([0, 100]);
  });

  it("clamps the score, and gives a score by rank when the model gives none", () => {
    const out = cleanClips([clip(0, 30, 150), { ...clip(100, 130), score: undefined }], segs);
    expect(out[0]!.score).toBe(100);
    expect(out[1]!.score).toBe(80);
  });

  it("gives a stable id from the times", () => {
    const [a] = cleanClips([clip(0, 30)], segs);
    const [b] = cleanClips([clip(1, 29)], segs);
    expect(a!.id).toBe(b!.id);
    expect(a!.id).toBe(momentId(0, 29.9));
    expect(momentId(0, 30)).not.toBe(momentId(0, 31));
  });
});

describe("transcriptLines and textOf", () => {
  it("writes [start] text lines and stops at the size limit", () => {
    const t = transcriptLines(segs.slice(0, 3));
    expect(t.split("\n")[1]).toBe("[5.0] w5 w6 w7 w8 w9");
    expect(transcriptLines(segs, 50).split("\n").length).toBe(2);
  });

  it("takes only the words before the end in a line that the end cuts", () => {
    expect(textOf(segs, 0, 6.5)).toBe("w0 w1 w2 w3 w4 w5");
  });
});
