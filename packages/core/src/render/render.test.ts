// Renders a local 5 s test file (testsrc + sine) through the crop and caption path. Needs ffmpeg, no network.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Moment, Segment, Source } from "../types.js";
import { centerReframer } from "./crop.js";
import { renderMomentWith } from "./render.js";
import { ffmpegFilters } from "./tools.js";

function has(cmd: string): boolean {
  try {
    execFileSync(cmd, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const ok = has("ffmpeg") && has("ffprobe");
const dir = mkdtempSync(join(tmpdir(), "editin-render-test-"));
const file = join(dir, "test source.mp4");

const source: Source = { url: file, title: "Test source", kind: "vod", duration: 5, site: null };
const moment: Moment = { id: "m1", start: 1, end: 4, title: "A test: moment!", hook: "", why: "", text: "", score: 50 };
const words = "This is a test of the caption path".split(" ").map((t, i) => ({ start: 1 + i * 0.35, end: 1.3 + i * 0.35, text: t }));
const segments: Segment[] = [{ start: 1, end: 4, text: words.map((w) => w.text).join(" "), words }];

/** The mean luma of a band of rows of the output at a time, 0..255. */
function bandLuma(mp4: string, t: number, y0: number, y1: number, width: number): number {
  const raw = execFileSync("ffmpeg", ["-v", "error", "-ss", String(t), "-i", mp4, "-frames:v", "1", "-vf", `crop=${width}:${y1 - y0}:0:${y0},format=gray`, "-f", "rawvideo", "pipe:1"]);
  let s = 0;
  for (const b of raw) s += b;
  return s / raw.length;
}

describe.skipIf(!ok)("renderMoment with ffmpeg", () => {
  beforeAll(() => {
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "testsrc=size=640x360:rate=30:duration=5",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=5",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", file,
    ]);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("renders a 9:16 clip with raster captions, a watermark and an SRT", async () => {
    const steps: string[] = [];
    const clip = await renderMomentWith(source, moment, segments, { outDir: join(dir, "out"), height: 640, watermark: true }, {
      captionEngine: "raster",
      reframe: centerReframer,
      onStep: (s) => steps.push(s),
    });
    expect(clip.mp4).toBe(join(dir, "out", "a-test-moment-m1.mp4"));
    expect(existsSync(clip.mp4)).toBe(true);
    // 1.0 - 0.1 lead to 4.0 + 0.25 tail.
    expect(clip.duration).toBeGreaterThan(3.2);
    expect(clip.duration).toBeLessThan(3.45);
    expect(steps).toEqual(["reframe", "captions", "encode"]);

    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name,width,height,pix_fmt", "-of", "json", clip.mp4]).toString()) as {
      streams: Array<{ codec_name: string; width?: number; height?: number; pix_fmt?: string }>;
    };
    const v = probe.streams.find((s) => s.codec_name === "h264")!;
    expect([v.width, v.height, v.pix_fmt]).toEqual([360, 640, "yuv420p"]);
    expect(probe.streams.some((s) => s.codec_name === "aac")).toBe(true);

    const srt = readFileSync(clip.srt, "utf8");
    expect(srt.startsWith("1\n00:00:00,100 --> ")).toBe(true);
    expect(srt).toContain("This is a test of the caption path");
  }, 60_000);

  it("burns visible captions where the lines are", async () => {
    const plain = await renderMomentWith(source, { ...moment, id: "plain" }, segments, { outDir: join(dir, "cmp"), height: 640, captions: false }, { reframe: centerReframer });
    const cap = await renderMomentWith(source, { ...moment, id: "cap" }, segments, { outDir: join(dir, "cmp"), height: 640 }, { captionEngine: "raster", reframe: centerReframer });
    // The caption band is around 68% of the height. White text with a black outline changes the pixels there.
    const a = bandLuma(plain.mp4, 1, 400, 470, 360);
    const b = bandLuma(cap.mp4, 1, 400, 470, 360);
    expect(Math.abs(a - b)).toBeGreaterThan(3);
    // The top of the frame stays the same.
    expect(Math.abs(bandLuma(plain.mp4, 1, 20, 80, 360) - bandLuma(cap.mp4, 1, 20, 80, 360))).toBeLessThan(2);
  }, 60_000);

  it("uses libass when this ffmpeg has it", async () => {
    if (!(await ffmpegFilters()).has("ass")) return; // Homebrew ffmpeg 8 has no libass.
    const clip = await renderMomentWith(source, { ...moment, id: "ass" }, segments, { outDir: join(dir, "ass"), height: 640 }, { captionEngine: "ass", reframe: centerReframer });
    expect(existsSync(clip.mp4)).toBe(true);
  }, 60_000);

  it("stops and kills ffmpeg on abort", async () => {
    const ac = new AbortController();
    const p = renderMomentWith(source, { ...moment, id: "abort" }, segments, { outDir: join(dir, "abort"), height: 640, signal: ac.signal }, { captionEngine: "raster" });
    setTimeout(() => ac.abort(), 50);
    await expect(p).rejects.toThrow();
    expect(existsSync(join(dir, "abort", "a-test-moment-abort.mp4"))).toBe(false);
  }, 30_000);

  it("gives a clear error for a moment after the end of the file", async () => {
    await expect(
      renderMomentWith({ ...source, duration: null }, { ...moment, start: 20, end: 25 }, [], { outDir: join(dir, "late") }),
    ).rejects.toThrow(/after the end of the file/);
  });
});
