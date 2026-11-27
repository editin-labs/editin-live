import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Segment } from "../types.js";
import { parseDeepgram, type DeepgramJson } from "./deepgram.js";
import { parseVerboseJson, type VerboseJson } from "./openai-compatible.js";
import { pickTranscriberName } from "./pick.js";
import { alignWordsToSegments, groupWords, joinWords, shiftSegments } from "./segments.js";
import { parseWhisperCpp, type WhisperCppJson } from "./whisper-cpp.js";

const fixture = <T>(name: string): T => JSON.parse(readFileSync(join(import.meta.dirname, "__fixtures__", name), "utf8")) as T;

function checkTimes(segs: Segment[]) {
  for (const s of segs) {
    expect(s.end).toBeGreaterThanOrEqual(s.start);
    for (const w of s.words) {
      expect(w.end).toBeGreaterThanOrEqual(w.start);
      expect(w.start).toBeGreaterThanOrEqual(s.start - 1e-9);
      expect(w.end).toBeLessThanOrEqual(s.end + 1e-9);
    }
  }
}

describe("whisper.cpp JSON", () => {
  it("turns tokens into punctuated words with times (real whisper-cli 1.9.5 output)", () => {
    const segs = parseWhisperCpp(fixture<WhisperCppJson>("whisper-cpp-jfk.json"));
    const words = segs.flatMap((s) => s.words);
    expect(words.slice(0, 5).map((w) => w.text)).toEqual(["And", "so", "my", "fellow", "Americans,"]);
    expect(words[0]!.start).toBeCloseTo(0.32);
    // The comma token must not stretch "Americans," over the pause.
    expect(words[4]!.end).toBeCloseTo(2.1);
    expect(joinWords(words.map((w) => w.text))).toContain("ask not what your country can do for you");
    expect(segs.some((s) => s.text.includes("[_"))).toBe(false);
    checkTimes(segs);
  });
});

describe("verbose_json (Groq, OpenAI whisper-1)", () => {
  it("puts words in provider segments and takes the punctuation", () => {
    const segs = parseVerboseJson(fixture<VerboseJson>("groq-verbose.json"));
    expect(segs).toHaveLength(2);
    expect(segs[0]!.text).toBe("And so my fellow Americans, ask not what your country can do for you.");
    expect(segs[0]!.words.map((w) => w.text)).toContain("Americans,");
    expect(segs[1]!.words[0]!.text).toBe("Ask");
    expect(segs[1]!.words.at(-1)!.text).toBe("country.");
    expect(segs[1]!.start).toBeCloseTo(5.9);
    checkTimes(segs);
  });

  it("keeps text without times as one segment", () => {
    expect(parseVerboseJson({ text: " hi there" })).toEqual([{ start: 0, end: 0, text: "hi there", words: [] }]);
  });
});

describe("Deepgram JSON", () => {
  it("uses punctuated words and splits at sentence ends", () => {
    const segs = parseDeepgram(fixture<DeepgramJson>("deepgram.json"));
    expect(segs.map((s) => s.text)).toEqual([
      "And so my fellow Americans,",
      "ask not what your country can do for you.",
      "Ask what you can do for your country.",
    ]);
    checkTimes(segs);
  });
});

describe("groupWords", () => {
  const w = (start: number, end: number, text: string) => ({ start, end, text });

  it("breaks at a sentence end", () => {
    const segs = groupWords([w(0, 0.3, "Hello"), w(0.3, 0.6, "there."), w(0.7, 1, "How"), w(1, 1.2, "are"), w(1.2, 1.5, "you?")]);
    expect(segs.map((s) => s.text)).toEqual(["Hello there.", "How are you?"]);
    expect(segs[1]).toMatchObject({ start: 0.7, end: 1.5 });
  });

  it("breaks at a long pause", () => {
    const segs = groupWords([w(0, 0.3, "one"), w(0.3, 0.6, "two"), w(2, 2.3, "three")]);
    expect(segs.map((s) => s.text)).toEqual(["one two", "three"]);
  });

  it("breaks a long line by characters", () => {
    const words = Array.from({ length: 40 }, (_, i) => w(i * 0.2, i * 0.2 + 0.2, "word"));
    const segs = groupWords(words, { maxChars: 30, maxSeconds: 100 });
    for (const s of segs) expect(s.text.length).toBeLessThanOrEqual(30);
    expect(segs.flatMap((s) => s.words)).toHaveLength(40);
  });

  it("breaks by duration", () => {
    const words = Array.from({ length: 30 }, (_, i) => w(i * 0.8, i * 0.8 + 0.7, "a"));
    const segs = groupWords(words, { maxSeconds: 5 });
    for (const s of segs) expect(s.end - s.start).toBeLessThanOrEqual(5.7);
  });

  it("splits a long provider segment again", () => {
    const words = Array.from({ length: 60 }, (_, i) => w(i * 0.5, i * 0.5 + 0.4, "word"));
    const segs = alignWordsToSegments([{ start: 0, end: 30, text: words.map((x) => x.text).join(" ") }], words);
    expect(segs.length).toBeGreaterThan(1);
  });

  it("moves times by the chunk offset", () => {
    const segs = shiftSegments(groupWords([w(0.5, 1, "Hi.")]), 300);
    expect(segs[0]).toMatchObject({ start: 300.5, end: 301, words: [{ start: 300.5, end: 301, text: "Hi." }] });
  });
});

describe("pickTranscriberName", () => {
  it("follows the order groq, deepgram, openai, whisper.cpp", () => {
    expect(pickTranscriberName({ GROQ_API_KEY: "g", DEEPGRAM_API_KEY: "d", OPENAI_API_KEY: "o" })).toBe("groq");
    expect(pickTranscriberName({ DEEPGRAM_API_KEY: "d", OPENAI_API_KEY: "o" })).toBe("deepgram");
    expect(pickTranscriberName({ OPENAI_API_KEY: "o" })).toBe("openai");
    expect(pickTranscriberName({})).toBe("whisper-cpp");
  });
});

describe("whisper.cpp DTW times", () => {
  it("uses the exact DTW time of each word (real whisper-cli 1.9.5 output with -dtw base.en)", async () => {
    const { readFileSync } = await import("node:fs");
    const json = JSON.parse(readFileSync(new URL("./__fixtures__/whisper-cpp-dtw.json", import.meta.url), "utf8"));
    const segs = parseWhisperCpp(json);
    const first = segs[0]!.words[0]!;
    expect(first.text).toBe("and");
    expect(first.start).toBeCloseTo(4.56); // the plain token offset says 0 s
    expect(first.end).toBeGreaterThan(first.start);
  });
});
