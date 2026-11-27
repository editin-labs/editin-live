import { describe, expect, it } from "vitest";
import type { Segment } from "../types.js";
import {
  assColor,
  assEscape,
  assTime,
  buildAss,
  buildSrt,
  clipWords,
  defaultCaptionStyle,
  groupWords,
  lineFrames,
  spreadWords,
  srtTime,
  timeLines,
} from "./captions.js";
import { cropBox, outputSize, pickCenter } from "./crop.js";
import { slugify } from "./render.js";

const w = (start: number, end: number, text: string) => ({ start, end, text });

const segs: Segment[] = [
  {
    start: 99,
    end: 104,
    text: "Before the clip. Hello there, my friends. This is it",
    words: [
      w(99, 99.5, "Before"), w(99.5, 99.9, "the"), w(99.9, 100.05, "clip."),
      w(100.1, 100.4, "Hello"), w(100.4, 100.8, "there,"), w(100.8, 101, "my"), w(101, 101.5, "friends."),
      w(102.5, 102.8, "This"), w(102.8, 103, "is"), w(103, 103.4, "it"),
    ],
  },
];

describe("clipWords", () => {
  it("keeps words whose middle is in the clip and moves times to 0", () => {
    const ws = clipWords(segs, 100, 103.2);
    expect(ws.map((x) => x.text)).toEqual(["Hello", "there,", "my", "friends.", "This", "is", "it"]);
    expect(ws[0]).toEqual({ start: 0.1, end: 0.4, text: "Hello" });
    // "it" runs past the clip end: its end is cut to the clip.
    expect(ws.at(-1)!.end).toBeCloseTo(3.2, 3);
  });

  it("spreads segment text when there are no word times", () => {
    const ws = clipWords([{ start: 10, end: 12, text: "one two three four", words: [] }], 10, 12);
    expect(ws).toHaveLength(4);
    expect(ws[0]!.start).toBe(0);
    expect(ws.at(-1)!.end).toBeCloseTo(2, 3);
    for (let i = 1; i < ws.length; i++) expect(ws[i]!.start).toBeCloseTo(ws[i - 1]!.end, 3);
  });

  it("spreadWords gives longer words more time", () => {
    const ws = spreadWords("a extraordinary", 0, 1);
    expect(ws[1]!.end - ws[1]!.start).toBeGreaterThan(ws[0]!.end - ws[0]!.start);
    expect(spreadWords("   ", 0, 1)).toEqual([]);
  });
});

describe("groupWords", () => {
  it("makes lines of at most 4 words and breaks at sentence ends and pauses", () => {
    const lines = groupWords(clipWords(segs, 100, 104));
    const texts = lines.map((l) => l.words.map((x) => x.text).join(" "));
    expect(texts).toEqual(["Hello there,", "my friends.", "This is it"]);
    for (const l of lines) expect(l.words.length).toBeLessThanOrEqual(4);
  });

  it("splits a long run by words and characters", () => {
    const ws = spreadWords("one two three four five six seven eight nine", 0, 4.5);
    const lines = groupWords(ws);
    expect(lines.map((l) => l.words.length)).toEqual([3, 3, 3]);
    for (const l of lines) {
      expect(l.words.length).toBeLessThanOrEqual(4);
      expect(l.words.map((x) => x.text).join(" ").length).toBeLessThanOrEqual(16);
    }
  });

  it("joins a lone last word to the line before it when there is room", () => {
    const ws = [w(0, 0.3, "go"), w(0.3, 0.6, "now"), w(0.6, 0.9, "ok"), w(0.9, 1.2, "yes"), w(1.2, 1.5, "a")];
    const lines = groupWords(ws, { maxWords: 4, maxChars: 30, maxGap: 0.5, breakOnClause: true });
    expect(lines.map((l) => l.words.length)).toEqual([4, 1]); // a full line stays full
    const ws2 = [w(0, 0.3, "Hello"), w(0.3, 0.6, "you,"), w(0.6, 0.9, "too")];
    expect(groupWords(ws2).map((l) => l.words.length)).toEqual([3]);
  });
});

describe("timeLines and lineFrames", () => {
  it("holds a line until the next one on short gaps and never overlaps", () => {
    const lines = timeLines(groupWords(clipWords(segs, 100, 104)), 4);
    for (let i = 1; i < lines.length; i++) expect(lines[i]!.start).toBeGreaterThanOrEqual(lines[i - 1]!.end);
    expect(lines[0]!.end).toBe(lines[1]!.start);
  });

  it("highlights each word until the next word starts", () => {
    const lines = timeLines(groupWords([w(0, 0.2, "a"), w(0.3, 0.5, "b")]), 2);
    const f = lineFrames(lines);
    expect(f.map((x) => [x.active, x.start, x.end])).toEqual([
      [0, 0, 0.3],
      [1, 0.3, lines[0]!.end],
    ]);
  });
});

describe("ASS", () => {
  it("formats times and colours", () => {
    expect(assTime(0)).toBe("0:00:00.00");
    expect(assTime(3725.456)).toBe("1:02:05.46");
    expect(assColor("#FFD60A")).toBe("&H000AD6FF");
    expect(assColor("#000000", 0x80)).toBe("&H80000000");
  });

  it("escapes override blocks and codes", () => {
    expect(assEscape("a {\\b1} b")).toBe("a (\\​b1) b");
    expect(assEscape("line\\Nbreak")).not.toContain("\\N");
    expect(assEscape(" two\n lines ")).toBe("two lines");
  });

  it("writes one event per word with the spoken word in the highlight colour", () => {
    const style = defaultCaptionStyle(720, 1280, "Inter");
    const lines = timeLines(groupWords(clipWords(segs, 100, 104)), 4);
    const ass = buildAss(lines, { style });
    expect(ass).toContain("PlayResX: 720");
    expect(ass).toContain("PlayResY: 1280");
    expect(ass).toMatch(/Style: Caption,Inter,\d+,&H00FFFFFF/);
    const events = ass.split("\n").filter((l) => l.startsWith("Dialogue:"));
    expect(events).toHaveLength(7);
    expect(events[0]).toBe("Dialogue: 0,0:00:00.10,0:00:00.40,Caption,,0,0,0,,{\\c&H000AD6FF}Hello{\\r} there,");
    expect(events[1]).toContain("Hello {\\c&H000AD6FF}there,{\\r}");
    expect(ass).not.toContain(",Mark,,");
  });

  it("adds the watermark event only when asked", () => {
    const style = defaultCaptionStyle(720, 1280);
    const ass = buildAss([], { style, watermark: { duration: 12.5 } });
    expect(ass).toContain("Dialogue: 1,0:00:00.00,0:00:12.50,Mark,,0,0,0,,editin-live");
  });

  it("keeps the caption in the lower third, clear of the bottom UI", () => {
    const s = defaultCaptionStyle(720, 1280);
    expect(s.centerY / s.height).toBeGreaterThan(0.6);
    expect(s.centerY / s.height).toBeLessThan(0.75);
    expect(s.fontSize).toBeGreaterThanOrEqual(56);
  });
});

describe("SRT", () => {
  it("formats times", () => {
    expect(srtTime(0)).toBe("00:00:00,000");
    expect(srtTime(3725.4567)).toBe("01:02:05,457");
  });

  it("writes numbered cues with clip times", () => {
    const srt = buildSrt(clipWords(segs, 100, 104), 4);
    const blocks = srt.trim().split("\n\n");
    expect(blocks[0]).toBe("1\n00:00:00,100 --> 00:00:01,800\nHello there, my friends.");
    expect(blocks[1]).toBe("2\n00:00:02,500 --> 00:00:03,700\nThis is it");
    expect(srt).not.toContain("Before");
  });

  it("removes arrows from the text", () => {
    expect(buildSrt([w(0, 1, "a"), w(1, 2, "-->"), w(2, 3, "b")], 3)).not.toMatch(/\n.*-->.*b/);
  });
});

describe("crop and names", () => {
  it("makes even output sizes", () => {
    expect(outputSize("9:16", 1280)).toEqual({ width: 720, height: 1280 });
    expect(outputSize("1:1", 1080)).toEqual({ width: 1080, height: 1080 });
    expect(outputSize("16:9", 720)).toEqual({ width: 1280, height: 720 });
  });

  it("cuts the biggest box and keeps it inside the frame", () => {
    expect(cropBox(1920, 1080, "9:16")).toEqual({ x: 656, y: 0, w: 608, h: 1080 });
    expect(cropBox(1920, 1080, "9:16", 0).x).toBe(0);
    expect(cropBox(1920, 1080, "9:16", 1).x).toBe(1920 - 608);
    expect(cropBox(1080, 1920, "16:9")).toEqual({ x: 0, y: 656, w: 1080, h: 608 });
  });

  it("finds a skin-coloured subject on one side, and keeps the centre with no subject", () => {
    const W = 160, H = 90;
    const mk = (shift: number) => {
      const b = Buffer.alloc(W * H * 3, 30);
      for (let y = 10; y < 50; y++) {
        for (let x = 110 + shift; x < 135 + shift; x++) {
          const i = (y * W + x) * 3;
          b[i] = 220; b[i + 1] = 170; b[i + 2] = 140; // a skin tone
        }
      }
      return b;
    };
    const c = pickCenter([mk(0), mk(3), mk(0)], W, H, 9 / 16);
    expect(c).not.toBeNull();
    expect(c!).toBeGreaterThan(0.65);
    const gray = Buffer.alloc(W * H * 3, 90);
    expect(pickCenter([gray, gray], W, H, 9 / 16)).toBeNull();
  });

  it("slugifies titles", () => {
    expect(slugify("Héllo, World! — Part 2")).toBe("hello-world-part-2");
    expect(slugify("???")).toBe("clip");
  });
});
