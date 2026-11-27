import { describe, expect, it } from "vitest";
import { cleanSegments, editedSegments, planCuts, snapToSpeech, toEdited } from "./cuts.js";
import type { Segment } from "../types.js";

const seg = (words: [number, number, string][]): Segment => ({ start: words[0]![0], end: words[words.length - 1]![1], text: words.map((w) => w[2]).join(" "), words: words.map(([start, end, text]) => ({ start, end, text })) });

describe("planCuts", () => {
  it("cuts the head, the tail, long pauses and filler words", () => {
    const segs = [seg([[2, 2.4, "Hello"], [2.5, 2.9, "everyone."]]), seg([[6, 6.3, "Um,"], [6.4, 6.8, "today"], [6.9, 7.3, "we"], [7.4, 7.9, "ship."]])];
    const p = planCuts(segs, 12);
    const reasons = p.cuts.map((c) => c.reason);
    expect(reasons).toContain("head");
    expect(reasons).toContain("tail");
    expect(reasons).toContain("filler");
    expect(reasons).toContain("pause");
    expect(p.editedDuration).toBeLessThan(4);
    expect(p.keep[0]!.start).toBeCloseTo(1.75);
  });

  it("keeps the second try of a retake", () => {
    const segs = [seg([[0, 0.3, "So"], [0.4, 0.7, "the"], [0.8, 1.2, "main"], [1.3, 1.6, "thing"]]), seg([[3, 3.3, "So"], [3.4, 3.7, "the"], [3.8, 4.2, "main"], [4.3, 4.6, "thing"], [4.7, 5, "is"], [5.1, 5.5, "speed."]])];
    const p = planCuts(segs, 6);
    expect(p.cuts.some((c) => c.reason === "retake" && c.start === 0 && c.end === 3)).toBe(true);
    const out = editedSegments(segs, p.keep);
    expect(out.map((s) => s.text)).toEqual(["So the main thing is speed."]);
  });

  it("cuts setup talk at the start", () => {
    const segs = [seg([[1, 1.3, "Can"], [1.4, 1.6, "you"], [1.7, 2, "hear"], [2.1, 2.4, "me?"]]), seg([[5, 5.4, "Welcome"], [5.5, 5.9, "back."]])];
    const p = planCuts(segs, 7);
    expect(p.cuts.some((c) => c.reason === "setup")).toBe(true);
    expect(p.keep[0]!.start).toBeCloseTo(4.75);
  });

  it("cuts pauses only inside real silence and never touches a kept word", () => {
    const segs = [seg([[1, 1.5, "First"], [1.6, 2, "part."]]), seg([[5, 5.5, "Second"], [5.6, 6, "part."]])];
    // The audio says the silence is 2.3 to 4.6; the word times leave more room, but the cut follows the audio.
    const p = planCuts(segs, 7, { silences: [{ start: 2.3, end: 4.6 }] });
    const pause = p.cuts.find((c) => c.reason === "pause")!;
    expect(pause.start).toBeCloseTo(2.45);
    expect(pause.end).toBeCloseTo(4.45);
    // A silence that the transcript says has a word in it: the word and its guard stay.
    const q = planCuts(segs, 7, { silences: [{ start: 0.2, end: 1.9 }] });
    expect(q.cuts.filter((c) => c.reason === "pause").every((c) => c.end <= 1 - 0.12 + 1e-6)).toBe(true);
  });

  it("cleans non-speech tokens and words with broken times", () => {
    const segs = [seg([[0, 27, "if"], [27.1, 27.4, "we"]]), { start: 30, end: 40, text: "(music)", words: [] }, seg([[41, 41.2, "[BLANK_AUDIO]"], [41.3, 41.6, "go"]])];
    const out = cleanSegments(segs);
    expect(out.map((s) => s.text)).toEqual(["if we", "go"]);
    expect(out[0]!.words[0]).toEqual({ start: 26.5, end: 27, text: "if" });
  });

  it("moves word times out of real silence", () => {
    const segs = [seg([[1, 1.4, "hello"], [2.1, 2.6, "there"]])];
    const out = snapToSpeech(segs, [{ start: 0.5, end: 1.3 }, { start: 2.4, end: 3 }]);
    expect(out[0]!.words.map((w) => [w.start, w.end])).toEqual([[1.3, 1.4], [2.1, 2.4]]);
  });

  it("maps source times to edited times", () => {
    const keep = [{ start: 1, end: 3 }, { start: 5, end: 6 }];
    expect(toEdited(keep, 2)).toBe(1);
    expect(toEdited(keep, 4)).toBe(2);
    expect(toEdited(keep, 5.5)).toBe(2.5);
  });
});

import { captionStyleFor, mergeLooks, zoomRanges } from "./look.js";

describe("look", () => {
  it("lets flags win over the brand file, but not with empty values", () => {
    const l = mergeLooks({ captions: { style: "clean", color: "#111111" }, zoom: false }, { captions: { style: undefined, highlight: "#FFA800" } });
    expect(l.captions).toEqual({ style: "clean", color: "#111111", highlight: "#FFA800" });
    expect(l.zoom).toBe(false);
  });

  it("gives each preset its own size, colour and line length", () => {
    const size = { width: 1920, height: 1080 };
    const bold = captionStyleFor({}, size, "Arial");
    const clean = captionStyleFor({ captions: { style: "clean" } }, size, "Arial");
    const kara = captionStyleFor({ captions: { style: "karaoke" } }, size, "Arial");
    expect(bold.style.fontSize).toBe(54);
    expect(clean.style.highlightColor).toBe("#FFFFFF");
    expect(kara.lines?.maxWords).toBe(3);
    expect(kara.style.fontSize).toBeGreaterThan(bold.style.fontSize);
  });

  it("puts a box behind clean captions, and behind others only when asked", () => {
    const size = { width: 1920, height: 1080 };
    expect(captionStyleFor({ captions: { style: "clean" } }, size, "Inter").style.box).toEqual({ color: "#000000", opacity: 0.62 });
    expect(captionStyleFor({}, size, "Inter").style.box).toBeUndefined();
    expect(captionStyleFor({ captions: { box: true } }, size, "Inter").style.box).toBeDefined();
  });

  it("zooms every other kept part, in edited time", () => {
    expect(zoomRanges([{ start: 0, end: 2 }, { start: 5, end: 8 }, { start: 9, end: 10 }, { start: 12, end: 15 }])).toEqual([{ start: 2, end: 5 }, { start: 6, end: 9 }]);
  });
});
