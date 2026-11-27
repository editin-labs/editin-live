import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseM3u8, rewindPlan } from "./hls.js";
import { probeErrorFrom, siteName, sourceFromInfo } from "./probe.js";
import { BYTES_PER_SECOND, wavSeconds, writeWav } from "./wav.js";

describe("sourceFromInfo", () => {
  it("reads a YouTube VOD", () => {
    const s = sourceFromInfo("https://youtu.be/x", { title: "Talk", duration: 1203, is_live: false, live_status: "not_live", extractor: "youtube", extractor_key: "Youtube" });
    expect(s).toEqual({ url: "https://youtu.be/x", title: "Talk", kind: "vod", duration: 1203, site: "youtube" });
  });
  it("reads a live stream", () => {
    const s = sourceFromInfo("u", { title: "Live", duration: null, is_live: true, live_status: "is_live", extractor: "twitch:stream", extractor_key: "TwitchStream" });
    expect(s).toMatchObject({ kind: "live", duration: null, site: "twitch" });
  });
  it("treats an ended stream as a VOD", () => {
    expect(sourceFromInfo("u", { live_status: "post_live", duration: 3600, extractor: "youtube" }).kind).toBe("vod");
  });
  it("rejects a stream that has not started", () => {
    expect(() => sourceFromInfo("u", { live_status: "is_upcoming" })).toThrow(/not started/);
  });
  it("names sites", () => {
    expect(siteName({ extractor_key: "TwitchVod" })).toBe("twitch");
    expect(siteName({ extractor: "kick:live" })).toBe("kick");
    expect(siteName({})).toBeNull();
  });
});

describe("probeErrorFrom", () => {
  it("names the cause", () => {
    expect(probeErrorFrom("u", "ERROR: [youtube] abc: Private video. Sign in if you've been granted access").reason).toBe("private");
    expect(probeErrorFrom("u", "ERROR: Unsupported URL: https://example.com").reason).toBe("bad-link");
    expect(probeErrorFrom("u", "ERROR: [youtube] abc: Video unavailable. This video has been removed").reason).toBe("unavailable");
    expect(probeErrorFrom("u", "ERROR: [youtube] abc: Sign in to confirm you're not a bot").reason).toBe("login");
    expect(probeErrorFrom("u", "ERROR: [twitch:stream] foo: The channel is not currently live").reason).toBe("unavailable");
  });
});

describe("HLS rewind", () => {
  const live = [
    "#EXTM3U", "#EXT-X-TARGETDURATION:5", "#EXT-X-MEDIA-SEQUENCE:100",
    "#EXT-X-PROGRAM-DATE-TIME:2026-11-27T00:00:00.000+00:00",
    ...Array.from({ length: 720 }, (_, i) => `#EXTINF:5.0,\nseg${i}.ts`),
  ].join("\n");

  it("finds the start segment for the rewind", () => {
    const pl = parseM3u8(live);
    expect(pl.segments).toHaveLength(720);
    const plan = rewindPlan(pl, 900);
    expect(plan.liveStartIndex).toBe(-180);
    expect(plan.seconds).toBe(900);
    expect(new Date(plan.startDateMs!).toISOString()).toBe("2026-11-27T00:45:00.000Z");
  });

  it("gives what there is when the window is short (Twitch)", () => {
    const pl = parseM3u8("#EXTM3U\n#EXTINF:2.0,\na.ts\n#EXTINF:2.0,\nb.ts\n#EXTINF:2.0,\nc.ts");
    expect(rewindPlan(pl, 900)).toMatchObject({ liveStartIndex: -3, seconds: 6, startDateMs: null });
  });

  it("reads a master playlist", () => {
    const pl = parseM3u8("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=900000\nhi.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=100000\nlo.m3u8", "https://x.test/a/master.m3u8");
    expect(pl.master).toBe(true);
    expect(pl.variants).toEqual(["https://x.test/a/lo.m3u8", "https://x.test/a/hi.m3u8"]);
  });
});

describe("wav", () => {
  it("writes and measures a WAV file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wav-test-"));
    try {
      const p = join(dir, "a.wav");
      await writeWav(p, Buffer.alloc(BYTES_PER_SECOND * 3));
      expect(await wavSeconds(p)).toBe(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
