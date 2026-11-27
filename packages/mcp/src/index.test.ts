import { mkdtemp, rm } from "node:fs/promises";
process.env.EDITIN_LIVE_MOMENTS = "1"; // these tests cover the moment tools, which only show with this flag
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { AudioChunk, Moment, PipelineDeps, Source } from "@editin/live-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { brandLook, checkInputFile, checkOutDir, createMcpServer, type McpOptions } from "./index.js";
import { mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import { delimiter } from "node:path";
import { JobManager } from "./jobs.js";

const vod: Source = { url: "https://x.test/v", title: "Talk", kind: "vod", duration: 300, site: "test" };

function moment(start: number): Moment {
  return { id: `m${start}`, start, end: start + 30, title: `Moment ${start}`, hook: "hook", why: "why", text: "text", score: 90 };
}

function fakeDeps(source: Source, delayMs = 1): PipelineDeps {
  return {
    probe: async () => source,
    async *chunks(_s, { signal }): AsyncIterable<AudioChunk> {
      for (let i = 0; source.kind === "live" || i < 3; i++) {
        await new Promise((r) => setTimeout(r, delayMs));
        if (signal.aborted) return;
        yield { path: `/tmp/${i}.wav`, offset: i * 60, duration: 60 };
      }
    },
    createMomentStream: () => ({
      push: async (segs) => [moment(segs[0]!.start)],
      flush: async () => [],
    }),
    renderMoment: async (_s, m, _segs, opts) => ({ momentId: m.id, mp4: join(opts.outDir, `${m.id}.mp4`), srt: join(opts.outDir, `${m.id}.srt`), duration: 30 }),
  };
}

const engines = () => ({
  transcriber: { name: "fake", transcribe: async (c: AudioChunk) => [{ start: c.offset, end: c.offset + 5, text: "hi", words: [] }] },
  llm: { name: "fake", json: async () => ({ data: {} as never, costUsd: null }) },
});

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "editin-live-mcp-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function connect(deps: PipelineDeps, opts: McpOptions = {}) {
  const jobs = new JobManager(root, engines, deps);
  const server = createMcpServer(jobs, { env: { EDITIN_LIVE_HOME: root, EDITIN_LIVE_INPUT_DIRS: root }, ...opts });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as { type: string; text: string }[])[0]!.text;
    if (r.isError) throw new Error(text);
    return JSON.parse(text);
  };
  return { client, call, jobs };
}

describe("mcp server", () => {
  it("lists the edit tools and the six moment tools", async () => {
    const { client } = await connect(fakeDeps(vod));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["clip_video", "edit_video", "get_edit", "list_jobs", "list_moments", "render_clip", "send_to_editin", "start_stream_watch", "stop_edit", "stop_stream_watch"]);
  });

  it("clips a video, renders a moment and lists jobs", async () => {
    const { call } = await connect(fakeDeps(vod));
    const res = await call("clip_video", { url: vod.url, max: 2 });
    expect(res.status).toBe("done");
    expect(res.moments.map((m: { moment_id: string }) => m.moment_id)).toEqual(["m0", "m60"]);

    const clip = await call("render_clip", { job_id: res.job_id, moment_id: "m60" });
    expect(clip.mp4).toBe(join(root, res.job_id, "clips", "m60.mp4"));

    const listed = await call("list_moments", { job_id: res.job_id, since: 1 });
    expect(listed.moments).toHaveLength(1);
    expect(listed.clips).toHaveLength(1);

    const jobs = await call("list_jobs");
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ job_id: res.job_id, moments: 2, clips: 1, status: "done" });
  });

  it("watches a live stream until stopped", async () => {
    const { call } = await connect(fakeDeps({ ...vod, kind: "live", duration: null }, 5));
    const { job_id } = await call("start_stream_watch", { url: vod.url });
    await new Promise((r) => setTimeout(r, 60));
    const mid = await call("list_moments", { job_id });
    expect(mid.status).toBe("running");
    expect(mid.moments.length).toBeGreaterThan(0);
    const stopped = await call("stop_stream_watch", { job_id });
    expect(stopped.status).toBe("stopped");
  });

  it("returns a tool error for an unknown job", async () => {
    const { call } = await connect(fakeDeps(vod));
    await expect(call("list_moments", { job_id: "nope" })).rejects.toThrow(/No job/);
  });

  it("refuses an edit_video link to this computer or a private network", async () => {
    const { call } = await connect(fakeDeps(vod));
    await expect(call("edit_video", { input: "http://169.254.169.254/latest/meta-data/", wait_seconds: 0 })).rejects.toThrow(/private network/);
    await expect(call("edit_video", { input: "http://127.0.0.1:8080/x.m3u8", wait_seconds: 0 })).rejects.toThrow(/private network/);
  });

  it("reads a brand file only from EDITIN_LIVE_BRAND", async () => {
    expect(brandLook({})).toBeNull();
    const good = join(root, "brand.json");
    await writeFile(good, JSON.stringify({ captions: { highlight: "#FFA800" } }));
    expect(brandLook({ EDITIN_LIVE_BRAND: good })?.captions?.highlight).toBe("#FFA800");
    const bad = join(root, "bad.json");
    await writeFile(bad, JSON.stringify({ zoom: { amount: "1)[x]" } }));
    expect(() => brandLook({ EDITIN_LIVE_BRAND: bad })).toThrow(/is not valid/);
  });

  it("runs at most 2 edits at once, and forgets a finished edit later", async () => {
    const ends: (() => void)[] = [];
    const fakeEdit = ((input: string, o: { outDir: string }) =>
      new Promise((done) => ends.push(() => done({ title: input, mp4: join(o.outDir, "a.mp4"), srt: "", chapters: [], chaptersFile: null, planFile: join(o.outDir, "edit.json"), plan: { sourceDuration: 10, editedDuration: 8, cuts: [], keep: [] }, timings: {} })))) as unknown as McpOptions["edit"];
    const { call } = await connect(fakeDeps(vod), { edit: fakeEdit, keepMs: 30 });
    for (const f of ["a.mp4", "b.mp4", "c.mp4"]) await writeFile(join(root, f), "x");
    const a = await call("edit_video", { input: join(root, "a.mp4"), wait_seconds: 0, chapters: false });
    await call("edit_video", { input: join(root, "b.mp4"), wait_seconds: 0, chapters: false });
    await expect(call("edit_video", { input: join(root, "c.mp4"), wait_seconds: 0, chapters: false })).rejects.toThrow(/2 edits run now, and the limit is 2/);
    ends[0]!();
    await new Promise((r) => setTimeout(r, 5));
    expect((await call("get_edit", { edit_id: a.edit_id })).status).toBe("done");
    await call("edit_video", { input: join(root, "c.mp4"), wait_seconds: 0, chapters: false });
    await new Promise((r) => setTimeout(r, 60));
    await expect(call("get_edit", { edit_id: a.edit_id })).rejects.toThrow(/There is no edit/);
  });

  it("allows local files only in the input folders, not in dot folders or through links", async () => {
    const real = await realpath(root);
    const other = await mkdtemp(join(tmpdir(), "editin-live-other-"));
    try {
      await mkdir(join(root, "videos"));
      await mkdir(join(root, ".ssh"));
      await writeFile(join(root, "videos", "talk.mp4"), "x");
      await writeFile(join(root, ".ssh", "id_rsa"), "x");
      await writeFile(join(other, "secret.mp4"), "x");
      await symlink(join(other, "secret.mp4"), join(root, "videos", "link.mp4"));
      const env = { EDITIN_LIVE_INPUT_DIRS: root };
      expect(checkInputFile(join(root, "videos", "talk.mp4"), env)).toBe(join(real, "videos", "talk.mp4"));
      expect(() => checkInputFile(join(root, ".ssh", "id_rsa"), env)).toThrow(/dot folders/);
      expect(() => checkInputFile(join(root, "videos", "link.mp4"), env)).toThrow(/reads local files only/);
      expect(() => checkInputFile(join(other, "secret.mp4"), env)).toThrow(/reads local files only/);
      expect(() => checkInputFile(join(root, "nope.mp4"), env)).toThrow(/There is no file/);
      // A list of folders, split by the OS delimiter.
      expect(checkInputFile(join(other, "secret.mp4"), { EDITIN_LIVE_INPUT_DIRS: `${root}${delimiter}${other}` })).toBe(join(await realpath(other), "secret.mp4"));
      // The default is ~/Movies, ~/Downloads and ~/Desktop of the home folder.
      await mkdir(join(root, "Movies"));
      await mkdir(join(root, "Library", "Mail"), { recursive: true });
      await writeFile(join(root, "Movies", "talk.mp4"), "x");
      await writeFile(join(root, "Library", "Mail", "inbox.mp4"), "x");
      expect(checkInputFile(join(root, "Movies", "talk.mp4"), {}, root)).toBe(join(real, "Movies", "talk.mp4"));
      expect(() => checkInputFile(join(root, "videos", "talk.mp4"), {}, root)).toThrow(/reads local files only/);
      expect(() => checkInputFile(join(root, ".ssh", "id_rsa"), {}, root)).toThrow(/dot folders/);
      // ~/Library and dot folders stay refused, also when EDITIN_LIVE_INPUT_DIRS names them.
      expect(() => checkInputFile(join(root, "Library", "Mail", "inbox.mp4"), { EDITIN_LIVE_INPUT_DIRS: join(root, "Library") }, root)).toThrow(/Library/);
      expect(() => checkInputFile(join(root, ".ssh", "id_rsa"), { EDITIN_LIVE_INPUT_DIRS: join(root, ".ssh") }, root)).toThrow(/dot folders/);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });

  it("refuses an edit_video file outside the input folders", async () => {
    const { call } = await connect(fakeDeps(vod));
    await expect(call("edit_video", { input: "/etc/hosts", wait_seconds: 0 })).rejects.toThrow(/reads local files only/);
  });

  it("sends only edit.json files of edits in the edits folder", async () => {
    const env = { EDITIN_LIVE_HOME: root };
    const edit = join(root, "edits", "abc123");
    const other = await mkdtemp(join(tmpdir(), "editin-live-other-"));
    try {
      await mkdir(edit, { recursive: true });
      await writeFile(join(edit, "edit.json"), "{}");
      await writeFile(join(other, "edit.json"), "{}");
      const plan = join(await realpath(edit), "edit.json");
      expect(checkOutDir(edit, env)).toBe(plan);
      expect(checkOutDir(join(edit, "edit.json"), env)).toBe(plan);
      expect(() => checkOutDir(other, env)).toThrow(/sends only edits in/);
      expect(() => checkOutDir(join(edit, "..", "..", "..", "etc"), env)).toThrow(/sends only edits in/);
      // A link inside the folder to a file outside is refused.
      const linked = join(root, "edits", "linked");
      await mkdir(linked);
      await symlink(join(other, "edit.json"), join(linked, "edit.json"));
      expect(() => checkOutDir(linked, env)).toThrow(/sends only edits in/);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });

  it("refuses a send_to_editin out_dir outside the edits folder", async () => {
    const { call } = await connect(fakeDeps(vod));
    await expect(call("send_to_editin", { out_dir: "/etc" })).rejects.toThrow(/sends only edits in/);
  });
});
