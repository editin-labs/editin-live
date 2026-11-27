import { describe, expect, it } from "vitest";
import { UsageError, parseCli, parseSelection, slugFor } from "./args.js";
import { parseDotEnv } from "./env.js";

describe("parseCli", () => {
  it("parses a link with defaults", () => {
    const c = parseCli(["https://youtu.be/abc"]);
    expect(c).toMatchObject({ cmd: "edit", input: "https://youtu.be/abc", cut: { fillers: true, retakes: true, chapters: true, keepWork: false } });
    expect(parseCli(["talk.mp4", "--keep-work"])).toMatchObject({ cmd: "edit", cut: { keepWork: true } });
    expect(parseCli(["edit", "talk.mp4"])).toMatchObject({ cmd: "edit", input: "talk.mp4" });
    expect(parseCli(["moments", "https://youtu.be/abc"])).toMatchObject({ cmd: "clip", url: "https://youtu.be/abc" });
    if (c.cmd !== "edit") throw new Error();
    expect(c.flags).toMatchObject({ auto: false, aspect: "9:16", hd: false, captions: true, json: false });
    expect(c.flags.max).toBeUndefined();
  });

  it("parses all the flags", () => {
    const c = parseCli([
      "moments",
      "https://twitch.tv/x",
      "--auto",
      "--max",
      "3",
      "--rewind",
      "600",
      "--window",
      "120",
      "--aspect",
      "1:1",
      "--hd",
      "--no-captions",
      "--transcriber",
      "groq",
      "--llm",
      "ollama:qwen3:4b",
      "--json",
      "--language",
      "en",
      "--out",
      "clips",
    ]);
    expect(c).toEqual({
      cmd: "clip",
      url: "https://twitch.tv/x",
      flags: {
        out: "clips",
        auto: true,
        max: 3,
        rewind: 600,
        window: 120,
        aspect: "1:1",
        hd: true,
        captions: false,
        transcriber: "groq",
        llm: "ollama:qwen3:4b",
        json: true,
        language: "en",
      },
    });
  });

  it("parses the sub-commands", () => {
    expect(parseCli(["mcp"])).toEqual({ cmd: "mcp" });
    expect(parseCli(["doctor"])).toEqual({ cmd: "doctor" });
    expect(parseCli(["ui"])).toEqual({ cmd: "ui", port: 4317, open: true });
    expect(parseCli(["ui", "--port", "5000", "--no-open"])).toEqual({ cmd: "ui", port: 5000, open: false });
    expect(parseCli([])).toEqual({ cmd: "help" });
    expect(parseCli(["--help"])).toEqual({ cmd: "help" });
    expect(parseCli(["-v"])).toEqual({ cmd: "version" });
    expect(parseCli(["render", "out/x", "1,3", "m-abc", "--hd"])).toMatchObject({ cmd: "render", workDir: "out/x", targets: ["1", "3", "m-abc"] });
  });

  it("rejects bad input", () => {
    expect(() => parseCli(["https://x.y", "--aspect", "4:3"])).toThrow(UsageError);
    expect(() => parseCli(["https://x.y", "--max", "zero"])).toThrow(UsageError);
    expect(() => parseCli(["https://x.y", "--transcriber", "siri"])).toThrow(UsageError);
    expect(() => parseCli(["https://x.y", "--bogus"])).toThrow(UsageError);
    expect(() => parseCli(["render", "out/x"])).toThrow(UsageError);
    expect(() => parseCli(["hello"])).toThrow(UsageError);
  });
});

describe("parseSelection", () => {
  it("defaults to all", () => {
    expect(parseSelection("", 3)).toEqual([1, 2, 3]);
    expect(parseSelection("all", 2)).toEqual([1, 2]);
  });
  it("reads numbers and ranges", () => {
    expect(parseSelection("1,3", 4)).toEqual([1, 3]);
    expect(parseSelection("4-2, 1", 5)).toEqual([1, 2, 3, 4]);
    expect(parseSelection("2 2", 3)).toEqual([2]);
  });
  it("reads none", () => {
    expect(parseSelection("n", 3)).toEqual([]);
  });
  it("rejects numbers out of range", () => {
    expect(() => parseSelection("5", 3)).toThrow(UsageError);
    expect(() => parseSelection("x", 3)).toThrow(UsageError);
  });
});

describe("slugFor", () => {
  it("makes short folder names", () => {
    expect(slugFor("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10")).toBe("youtube-dQw4w9WgXcQ");
    expect(slugFor("https://youtu.be/dQw4w9WgXcQ")).toBe("youtu-dQw4w9WgXcQ");
    expect(slugFor("https://www.youtube.com/live/abc123")).toBe("youtube-abc123");
    expect(slugFor("https://www.twitch.tv/somestreamer")).toBe("twitch-tv-somestreamer");
  });
});

describe("parseDotEnv", () => {
  it("reads keys, quotes and comments", () => {
    const env = parseDotEnv(`# comment\nA=1\nexport B="two words"\nC='x#y'\nD=plain # note\n\nbad line\n`);
    expect(env).toEqual({ A: "1", B: "two words", C: "x#y", D: "plain" });
  });
});
