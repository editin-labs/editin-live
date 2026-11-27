// Jobs that run inside the MCP server process. State lives in ~/.editin-live/jobs/<id>.

import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  loadJob,
  pickLlm,
  pickTranscriber,
  renderSavedMoment,
  watch,
  type Job,
  type JobEvent,
  type Llm,
  type Moment,
  type PipelineDeps,
  type RenderOptions,
  type RenderedClip,
  type Source,
  type Transcriber,
} from "@editin/live-core";

export type StartOptions = {
  max?: number;
  rewind?: number;
  window?: number;
  language?: string;
  autoRender?: Partial<Omit<RenderOptions, "signal">> | boolean;
};

export type JobState = {
  id: string;
  url: string;
  workDir: string;
  source: Source | null;
  status: Job["status"];
  moments: Moment[];
  clips: RenderedClip[];
  errors: string[];
  transcribedTo: number;
  startedAt: string;
};

type Running = JobState & { ac: AbortController; finished: Promise<void> };

export type Engines = () => { transcriber: Transcriber; llm: Llm };

export function jobsRoot(env: Record<string, string | undefined> = process.env): string {
  return join(env.EDITIN_LIVE_HOME || join(homedir(), ".editin-live"), "jobs");
}

const defaultEngines: Engines = () => ({ transcriber: pickTranscriber(process.env), llm: pickLlm(process.env) });

export class JobManager {
  private jobs = new Map<string, Running>();

  constructor(
    readonly root = jobsRoot(),
    private engines: Engines = defaultEngines,
    private deps?: PipelineDeps,
  ) {}

  /** Starts a job in the background and returns its id at once. */
  async start(url: string, opts: StartOptions = {}): Promise<string> {
    const { transcriber, llm } = this.engines();
    const id = `${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${randomBytes(3).toString("hex")}`;
    const workDir = join(this.root, id);
    await mkdir(workDir, { recursive: true });
    await writeFile(join(workDir, "request.json"), JSON.stringify({ url, opts }, null, 2));
    const ac = new AbortController();
    const autoRender =
      opts.autoRender === true ? { outDir: join(workDir, "clips") } : opts.autoRender ? { outDir: join(workDir, "clips"), ...opts.autoRender } : false;
    const state: Running = {
      id,
      url,
      workDir,
      source: null,
      status: "running",
      moments: [],
      clips: [],
      errors: [],
      transcribedTo: 0,
      startedAt: new Date().toISOString(),
      ac,
      finished: Promise.resolve(),
    };
    const events = watch(
      url,
      { workDir, transcriber, llm, maxMoments: opts.max, rewind: opts.rewind, window: opts.window, language: opts.language, autoRender, signal: ac.signal },
      this.deps,
    );
    state.finished = (async () => {
      try {
        for await (const e of events) this.apply(state, e);
        if (state.status === "running") state.status = ac.signal.aborted ? "stopped" : "failed";
      } catch (e) {
        state.status = "failed";
        state.errors.push(e instanceof Error ? e.message : String(e));
      }
    })();
    this.jobs.set(id, state);
    return id;
  }

  private apply(s: Running, e: JobEvent) {
    switch (e.type) {
      case "source":
        s.source = e.source;
        break;
      case "transcript": {
        const last = e.segments.at(-1);
        if (last) s.transcribedTo = Math.max(s.transcribedTo, last.end);
        break;
      }
      case "moment":
        s.moments.push(e.moment);
        break;
      case "rendered":
        s.clips = s.clips.filter((c) => c.momentId !== e.clip.momentId).concat(e.clip);
        break;
      case "error":
        s.errors.push(e.message);
        if (e.fatal) s.status = "failed";
        break;
      case "done":
        s.status = s.ac.signal.aborted ? "stopped" : "done";
        break;
    }
  }

  /** Waits until the job ends or the time runs out. True if it ended. */
  async wait(id: string, ms: number): Promise<boolean> {
    const s = this.jobs.get(id);
    if (!s) return true;
    let timer: NodeJS.Timeout | undefined;
    const ended = await Promise.race([
      s.finished.then(() => true),
      new Promise<boolean>((r) => (timer = setTimeout(() => r(false), ms))),
    ]);
    clearTimeout(timer);
    return ended;
  }

  /** Stops a job. It keeps the moments it found and ends with status "stopped". */
  async stop(id: string, waitMs = 20_000): Promise<JobState> {
    const s = this.jobs.get(id);
    if (!s) return this.get(id);
    s.ac.abort();
    await this.wait(id, waitMs);
    return this.get(id);
  }

  /** The state of a job: from memory if it runs in this process, else from its clips.json. */
  async get(id: string): Promise<JobState> {
    if (!/^[\w-]+$/.test(id)) throw new Error(`Bad job id "${id}"`);
    const s = this.jobs.get(id);
    if (s) {
      const { ac: _ac, finished: _f, ...state } = s;
      // Clips that render_clip made later are only on disk.
      const saved = await loadJob(s.workDir).catch(() => null);
      if (saved) state.clips = saved.clips;
      return { ...state, moments: state.moments.slice(), errors: state.errors.slice() };
    }
    const workDir = join(this.root, id);
    let job: Job;
    try {
      job = await loadJob(workDir);
    } catch {
      throw new Error(`No job "${id}". Call list_jobs to see the jobs.`);
    }
    const req = await readFile(join(workDir, "request.json"), "utf8")
      .then((t) => JSON.parse(t) as { url: string })
      .catch(() => ({ url: job.source.url }));
    // A job that says "running" on disk but is not in memory ended with an old process.
    const status = job.status === "running" ? "stopped" : job.status;
    return {
      id,
      url: req.url,
      workDir,
      source: job.source,
      status,
      moments: job.moments,
      clips: job.clips,
      errors: [],
      transcribedTo: job.transcribedTo,
      startedAt: job.startedAt,
    };
  }

  async list(): Promise<JobState[]> {
    const ids = new Set(this.jobs.keys());
    for (const d of await readdir(this.root).catch(() => [] as string[])) ids.add(d);
    const all = await Promise.all([...ids].map((id) => this.get(id).catch(() => null)));
    return all.filter((j): j is JobState => j !== null).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  async render(id: string, momentId: string, opts: Partial<Omit<RenderOptions, "signal">> = {}): Promise<RenderedClip> {
    const job = await this.get(id);
    return renderSavedMoment(job.workDir, momentId, opts, this.deps);
  }

  /** Stops all jobs (when the server closes). */
  stopAll() {
    for (const s of this.jobs.values()) s.ac.abort();
  }
}
