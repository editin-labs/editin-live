import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Transcriber } from "../types.js";
import { DOWNLOAD_LIMITS, edit, parseDownloadOutput } from "./edit.js";
import { maxLiveSeconds } from "./live.js";

const dir = "/tmp/out/.work";

describe("parseDownloadOutput", () => {
  it("reads the title and the path from their own lines", () => {
    const out = `T "Me at the zoo"\nF ${JSON.stringify(join(dir, "source.mp4"))}\n`;
    expect(parseDownloadOutput(out, dir)).toEqual({ title: "Me at the zoo", path: join(dir, "source.mp4") });
  });

  it("keeps a tab or a new line in the title out of the path", () => {
    const title = "Talk\t/etc/passwd\nF \"/etc/passwd\"";
    const out = `T ${JSON.stringify(title)}\nF ${JSON.stringify(join(dir, "source.mp4"))}\n`;
    expect(parseDownloadOutput(out, dir)).toEqual({ title, path: join(dir, "source.mp4") });
  });

  it("refuses a path outside the work folder", () => {
    expect(parseDownloadOutput(`T "x"\nF "/etc/passwd"\n`, dir).path).toBeNull();
    expect(parseDownloadOutput(`F ${JSON.stringify(join(dir, "..", "..", "secret.mp4"))}\n`, dir).path).toBeNull();
  });

  it("gives null when yt-dlp prints no path", () => {
    expect(parseDownloadOutput("", dir)).toEqual({ title: null, path: null });
  });
});

describe("download limits", () => {
  it("asks yt-dlp for one video of up to 4 GB and 4 hours (or live)", () => {
    expect(DOWNLOAD_LIMITS).toEqual(["--no-playlist", "--max-filesize", "4G", "--match-filters", "duration<=?14400", "--match-filters", "is_live"]);
  });

  it("stops a live recording after 6 hours, or the option, or EDITIN_LIVE_MAX_HOURS", () => {
    expect(maxLiveSeconds(undefined, {})).toBe(6 * 3600);
    expect(maxLiveSeconds(undefined, { EDITIN_LIVE_MAX_HOURS: "2" })).toBe(7200);
    expect(maxLiveSeconds(600, { EDITIN_LIVE_MAX_HOURS: "2" })).toBe(600);
    expect(maxLiveSeconds(undefined, { EDITIN_LIVE_MAX_HOURS: "nope" })).toBe(6 * 3600);
  });
});

const hasTool = (name: string) => {
  try {
    execFileSync(name, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

describe.skipIf(!hasTool("ffmpeg") || !hasTool("ffprobe"))("the work folder", () => {
  let root: string;
  let video: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "editin-live-edit-"));
    video = join(root, "talk.mp4");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=d=4:s=320x240:r=25", "-f", "lavfi", "-i", "sine=f=440:d=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video]);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const transcriber: Transcriber = {
    name: "fake",
    transcribe: async (c) => [{ start: c.offset + 0.2, end: c.offset + 3.5, text: "hello there friends", words: [{ start: c.offset + 0.2, end: c.offset + 1, text: "hello" }, { start: c.offset + 1.1, end: c.offset + 2, text: "there" }, { start: c.offset + 2.1, end: c.offset + 3.5, text: "friends" }] }],
  };

  it("deletes .work when the edit is done", async () => {
    const outDir = join(root, "out");
    const r = await edit(video, { outDir, transcriber, captions: false, look: { zoom: false } });
    expect(existsSync(r.mp4)).toBe(true);
    expect(existsSync(join(outDir, ".work"))).toBe(false);
  });

  it("keeps .work with keepWork", async () => {
    const outDir = join(root, "kept");
    await edit(video, { outDir, transcriber, captions: false, look: { zoom: false }, keepWork: true });
    expect(existsSync(join(outDir, ".work"))).toBe(true);
  });
});
