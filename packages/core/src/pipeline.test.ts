import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadJob, loadTranscript, renderSavedMoment, watch, type PipelineDeps } from "./pipeline.js";
import type { AudioChunk, JobEvent, Llm, Moment, Segment, Source, Transcriber } from "./types.js";

const vod: Source = { url: "https://x.test/v", title: "Talk", kind: "vod", duration: 300, site: "test" };
const live: Source = { ...vod, kind: "live", duration: null };

const fakeLlm: Llm = { name: "fake", json: async () => ({ data: {} as never, costUsd: null }) };

function seg(start: number, text: string): Segment {
  return { start, end: start + 5, text, words: [] };
}

const fakeTranscriber = (log: string[] = [], failAt?: number): Transcriber => ({
  name: "fake",
  async transcribe(chunk) {
    log.push(`t:${chunk.offset}`);
    await new Promise((r) => setTimeout(r, 5));
    if (chunk.offset === failAt) throw new Error("boom");
    return [seg(chunk.offset, `words at ${chunk.offset}`)];
  },
});

function moment(start: number): Moment {
  return { id: `m${start}`, start, end: start + 30, title: `Moment ${start}`, hook: "hook", why: "why", text: "text", score: 90 };
}

type FakeOpts = { source?: Source; chunks?: number; log?: string[]; pushDelay?: number; liveForever?: boolean };

function fakeDeps(o: FakeOpts = {}): PipelineDeps {
  const log = o.log ?? [];
  return {
    probe: async () => o.source ?? vod,
    async *chunks(_s, { signal }): AsyncIterable<AudioChunk> {
      for (let i = 0; o.liveForever || i < (o.chunks ?? 3); i++) {
        if (signal.aborted) return;
        if (o.liveForever) await new Promise((r) => setTimeout(r, 10));
        log.push(`c:${i * 60}`);
        yield { path: `/tmp/${i}.wav`, offset: i * 60, duration: 60 };
      }
    },
    createMomentStream: () => ({
      async push(segments) {
        log.push(`p:${segments[0]!.start}:start`);
        await new Promise((r) => setTimeout(r, o.pushDelay ?? 1));
        log.push(`p:${segments[0]!.start}:end`);
        return [moment(segments[0]!.start)];
      },
      async flush() {
        log.push("flush");
        return [moment(999)];
      },
    }),
    renderMoment: async (_s, m, segs, opts) => {
      log.push(`r:${m.id}:${segs.length}`);
      return { momentId: m.id, mp4: join(opts.outDir, `${m.id}.mp4`), srt: join(opts.outDir, `${m.id}.srt`), duration: m.end - m.start };
    },
  };
}

async function collect(it: AsyncIterable<JobEvent>): Promise<JobEvent[]> {
  const out: JobEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

let workDir: string;
beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "editin-live-test-"));
});
afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

describe("watch", () => {
  it("yields events in order and writes clips.json", async () => {
    const events = await collect(watch("u", { workDir, transcriber: fakeTranscriber(), llm: fakeLlm }, fakeDeps()));
    const types = events.filter((e) => e.type !== "status").map((e) => e.type);
    expect(types).toEqual(["source", "transcript", "moment", "transcript", "moment", "transcript", "moment", "moment", "done"]);
    expect(events.at(-1)).toEqual({ type: "done", moments: 4 });

    const job = await loadJob(workDir);
    expect(job.status).toBe("done");
    expect(job.source).toEqual(vod);
    expect(job.moments.map((m) => m.id)).toEqual(["m0", "m60", "m120", "m999"]);
    expect(job.transcribedTo).toBe(180);
    expect(job.clips).toEqual([]);
    expect(await loadTranscript(workDir)).toHaveLength(3);
    // No temp files left behind.
    expect(await readFile(join(workDir, "clips.json"), "utf8")).toContain('"version": 1');
  });

  it("transcribes chunk N+1 while the model reads chunk N", async () => {
    const log: string[] = [];
    await collect(watch("u", { workDir, transcriber: fakeTranscriber(log), llm: fakeLlm }, fakeDeps({ log, pushDelay: 30 })));
    const tNext = log.indexOf("t:60");
    expect(tNext).toBeGreaterThan(-1);
    expect(tNext).toBeLessThan(log.indexOf("p:0:end"));
  });

  it("stops at maxMoments", async () => {
    const events = await collect(watch("u", { workDir, transcriber: fakeTranscriber(), llm: fakeLlm, maxMoments: 2 }, fakeDeps({ chunks: 10 })));
    expect(events.filter((e) => e.type === "moment")).toHaveLength(2);
    expect(events.at(-1)).toEqual({ type: "done", moments: 2 });
  });

  it("keeps going when one chunk fails", async () => {
    const events = await collect(watch("u", { workDir, transcriber: fakeTranscriber([], 60), llm: fakeLlm }, fakeDeps()));
    const err = events.find((e) => e.type === "error");
    expect(err).toMatchObject({ type: "error", fatal: false });
    expect(events.filter((e) => e.type === "moment").map((e) => e.type === "moment" && e.moment.id)).toEqual(["m0", "m120", "m999"]);
    expect(events.at(-1)?.type).toBe("done");
  });

  it("renders each moment with autoRender", async () => {
    const log: string[] = [];
    const events = await collect(
      watch("u", { workDir, transcriber: fakeTranscriber(), llm: fakeLlm, autoRender: { outDir: join(workDir, "out") } }, fakeDeps({ log })),
    );
    const rendered = events.filter((e) => e.type === "rendered");
    expect(rendered).toHaveLength(4);
    expect(events.at(-1)?.type).toBe("done");
    expect(log).toContain("r:m0:1");
    const job = await loadJob(workDir);
    expect(job.clips.map((c) => c.momentId).sort()).toEqual(["m0", "m120", "m60", "m999"]);
  });

  it("stops a live watch on abort, flushes, and marks the job stopped", async () => {
    const ac = new AbortController();
    const events: JobEvent[] = [];
    for await (const e of watch("u", { workDir, transcriber: fakeTranscriber(), llm: fakeLlm, signal: ac.signal }, fakeDeps({ source: live, liveForever: true }))) {
      events.push(e);
      if (e.type === "moment" && e.moment.id === "m60") ac.abort();
    }
    expect(events.at(-1)?.type).toBe("done");
    const ids = events.flatMap((e) => (e.type === "moment" ? [e.moment.id] : []));
    expect(ids.at(-1)).toBe("m999");
    expect((await loadJob(workDir)).status).toBe("stopped");
  });

  it("drops weak live moments", async () => {
    const ac = new AbortController();
    const deps = fakeDeps({ source: live, liveForever: true });
    const base = deps.createMomentStream;
    deps.createMomentStream = (o) => {
      const s = base(o);
      return { push: async (segs) => (await s.push(segs)).map((m) => ({ ...m, score: m.start === 60 ? 90 : 50 })), flush: async () => [] };
    };
    const ids: string[] = [];
    for await (const e of watch("u", { workDir, transcriber: fakeTranscriber(), llm: fakeLlm, signal: ac.signal }, deps)) {
      if (e.type === "moment") ids.push(e.moment.id);
      if (e.type === "transcript" && e.segments[0]!.start >= 180) ac.abort();
    }
    expect(ids).toEqual(["m60"]);
  });

  it("reports a fatal error when the probe fails", async () => {
    const deps = { ...fakeDeps(), probe: async () => Promise.reject(new Error("private video")) };
    const events = await collect(watch("u", { workDir, transcriber: fakeTranscriber(), llm: fakeLlm }, deps));
    expect(events.at(-1)).toMatchObject({ type: "error", fatal: true });
  });

  it("renders a saved moment later", async () => {
    await collect(watch("u", { workDir, transcriber: fakeTranscriber(), llm: fakeLlm }, fakeDeps()));
    const clip = await renderSavedMoment(workDir, "m60", {}, fakeDeps());
    expect(clip.mp4).toBe(join(workDir, "clips", "m60.mp4"));
    expect((await loadJob(workDir)).clips).toHaveLength(1);
  });
});
