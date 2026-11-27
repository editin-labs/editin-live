// The pipeline: probe -> audio chunks -> transcribe -> moments -> (render).
// It yields JobEvents as soon as each one is known and keeps <workDir>/clips.json up to date.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  AudioChunk,
  Job,
  JobEvent,
  Moment,
  RenderMomentFn,
  RenderOptions,
  RenderedClip,
  Segment,
  Source,
  WatchOptions,
} from "./types.js";
import type { MomentStream, MomentStreamOptions } from "./moments/index.js";

/** The part of the rolling moment finder that the pipeline uses. push() returns the new moments; flush() the last ones. */
type MomentFinder = Pick<MomentStream, "push" | "flush">;

/** The parts the pipeline uses. Tests give fakes; the real ones come from the module folders. */
export type PipelineDeps = {
  probe(url: string, opts: { signal?: AbortSignal }): Promise<Source>;
  /** VOD: all the audio in chunks. Live: the rewind, then each window, until the signal stops it. */
  chunks(
    source: Source,
    opts: { workDir: string; rewind: number; window: number; signal: AbortSignal; onStatus?: (message: string) => void },
  ): AsyncIterable<AudioChunk>;
  createMomentStream(opts: MomentStreamOptions): MomentFinder;
  renderMoment: RenderMomentFn;
};

export const CLIPS_FILE = "clips.json";
/**
 * VOD chunk length. The moment finder calls the model once about 144 s of new speech waits
 * (80% of its 180 s window), so a 150 s first chunk gives the first moment soonest.
 */
const VOD_CHUNK_SECONDS = 150;
/** Live streams yield many weak moments; keep only the strong ones. */
export const LIVE_MIN_SCORE = 85;
export const TRANSCRIPT_FILE = "transcript.json";

/** Default number of moments: no limit for live, 5 for a VOD under 30 min, 10 for longer. */
export function defaultMaxMoments(source: Source): number | undefined {
  if (source.kind === "live") return undefined;
  if (source.duration != null && source.duration >= 30 * 60) return 10;
  return 5;
}

// ---------- Job store ----------

/** Writes a file atomically: first a temp file, then a rename. */
export async function writeJsonAtomic(path: string, data: unknown): Promise<void> {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  await rename(tmp, path);
}

/** Keeps the Job in memory and writes clips.json (and transcript.json) after each change. */
export class JobStore {
  readonly job: Job;
  readonly segments: Segment[] = [];
  private chain: Promise<void> = Promise.resolve();

  constructor(readonly workDir: string, source: Source) {
    const now = new Date().toISOString();
    this.job = { version: 1, source, status: "running", moments: [], clips: [], transcribedTo: 0, startedAt: now, updatedAt: now };
  }

  addSegments(segments: Segment[], transcribedTo: number): Promise<void> {
    this.segments.push(...segments);
    this.job.transcribedTo = Math.max(this.job.transcribedTo, transcribedTo);
    return this.save(true);
  }

  addMoment(moment: Moment): Promise<void> {
    this.job.moments.push(moment);
    return this.save();
  }

  addClip(clip: RenderedClip): Promise<void> {
    this.job.clips = this.job.clips.filter((c) => c.momentId !== clip.momentId);
    this.job.clips.push(clip);
    return this.save();
  }

  setStatus(status: Job["status"]): Promise<void> {
    this.job.status = status;
    return this.save();
  }

  /** Writes are queued, so two saves never race. */
  save(withTranscript = false): Promise<void> {
    this.job.updatedAt = new Date().toISOString();
    const job = structuredClone(this.job);
    const segments = withTranscript ? this.segments.slice() : null;
    this.chain = this.chain.then(async () => {
      await mkdir(this.workDir, { recursive: true });
      await writeJsonAtomic(join(this.workDir, CLIPS_FILE), job);
      if (segments) await writeJsonAtomic(join(this.workDir, TRANSCRIPT_FILE), segments);
    });
    return this.chain;
  }
}

/** Reads <workDir>/clips.json. */
export async function loadJob(workDir: string): Promise<Job> {
  const job = JSON.parse(await readFile(join(workDir, CLIPS_FILE), "utf8")) as Job;
  if (job.version !== 1) throw new Error(`Unknown clips.json version in ${workDir}`);
  return job;
}

/** Reads <workDir>/transcript.json (the segments that the job has seen). Empty if there is none. */
export async function loadTranscript(workDir: string): Promise<Segment[]> {
  try {
    return JSON.parse(await readFile(join(workDir, TRANSCRIPT_FILE), "utf8")) as Segment[];
  } catch {
    return [];
  }
}

/** The segments that touch the moment, with a small margin. */
export function segmentsFor(moment: Moment, segments: Segment[], margin = 2): Segment[] {
  return segments.filter((s) => s.end >= moment.start - margin && s.start <= moment.end + margin);
}

/** Renders one moment of a saved job and records the clip in clips.json. */
export async function renderSavedMoment(
  workDir: string,
  momentId: string,
  opts: Partial<RenderOptions> = {},
  deps?: Pick<PipelineDeps, "renderMoment">,
): Promise<RenderedClip> {
  const job = await loadJob(workDir);
  const moment = job.moments.find((m) => m.id === momentId);
  if (!moment) throw new Error(`No moment "${momentId}" in ${workDir}`);
  const segments = await loadTranscript(workDir);
  const render = deps?.renderMoment ?? (await loadDefaultDeps()).renderMoment;
  const clip = await render(job.source, moment, segmentsFor(moment, segments), { outDir: join(workDir, "clips"), ...opts });
  // Read again: another process may have changed the file while we rendered.
  const fresh = await loadJob(workDir).catch(() => job);
  fresh.clips = fresh.clips.filter((c) => c.momentId !== clip.momentId).concat(clip);
  fresh.updatedAt = new Date().toISOString();
  await writeJsonAtomic(join(workDir, CLIPS_FILE), fresh);
  return clip;
}

// ---------- Default deps (the real modules) ----------

let defaultDeps: Promise<PipelineDeps> | null = null;

/** Loads the real modules once. */
export function loadDefaultDeps(): Promise<PipelineDeps> {
  defaultDeps ??= (async () => {
    const [ingest, moments, render] = await Promise.all([
      import("./ingest/index.js"),
      import("./moments/index.js"),
      import("./render/index.js"),
    ]);
    return {
      probe: (url, o) => ingest.probe(url, o),
      chunks: (source, o) =>
        source.kind === "live"
          ? withZeroAt(source, ingest.liveAudioChunks(source, o))
          : ingest.vodAudioChunks(source, { workDir: o.workDir, signal: o.signal, onStatus: o.onStatus, chunkSeconds: VOD_CHUNK_SECONDS }),
      createMomentStream: (o) => moments.createMomentStream(o),
      renderMoment: render.renderMoment,
    } satisfies PipelineDeps;
  })();
  return defaultDeps;
}

/** Copies the live clock of offset 0 onto the source when it is known, so clips.json keeps it for a later render. */
async function* withZeroAt(source: Source, live: AsyncIterable<AudioChunk> & { readonly info: { zeroAt: string | null } }): AsyncGenerator<AudioChunk> {
  for await (const chunk of live) {
    if (!source.zeroAt && live.info.zeroAt) source.zeroAt = live.info.zeroAt;
    yield chunk;
  }
}

// ---------- A small async queue ----------

class Channel<T> {
  private items: T[] = [];
  private waiters: ((r: IteratorResult<T>) => void)[] = [];
  private closed = false;

  push(item: T): void {
    if (this.closed) return;
    const w = this.waiters.shift();
    if (w) w({ value: item, done: false });
    else this.items.push(item);
  }

  close(): void {
    this.closed = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined, done: true });
  }

  next(): Promise<IteratorResult<T>> {
    const item = this.items.shift();
    if (item !== undefined) return Promise.resolve({ value: item, done: false });
    if (this.closed) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve) => this.waiters.push(resolve));
  }
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function fmtTime(s: number): string {
  const t = Math.max(0, Math.round(s));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = String(t % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

// ---------- watch ----------

/**
 * Watches a source and yields events as soon as each one is known.
 * `deps` is for tests; leave it out to use the real modules.
 * If opts.signal aborts, the pipeline stops reading, flushes the last moments and ends with status "stopped".
 */
export function watch(url: string, opts: WatchOptions, deps?: PipelineDeps): AsyncIterable<JobEvent> {
  return {
    [Symbol.asyncIterator]() {
      const out = new Channel<JobEvent>();
      // Stops the work if the consumer leaves early.
      const quit = new AbortController();
      void run(url, opts, deps, out, quit.signal).finally(() => out.close());
      return {
        next: () => out.next(),
        return: async () => {
          quit.abort();
          out.close();
          return { value: undefined, done: true };
        },
      };
    },
  };
}

async function run(url: string, opts: WatchOptions, depsIn: PipelineDeps | undefined, out: Channel<JobEvent>, quit: AbortSignal): Promise<void> {
  const emit = (e: JobEvent) => out.push(e);
  const stop = opts.signal ? AbortSignal.any([opts.signal, quit]) : quit;

  let deps: PipelineDeps;
  try {
    deps = depsIn ?? (await loadDefaultDeps());
  } catch (e) {
    emit({ type: "error", message: `Could not load the engine: ${errMessage(e)}`, fatal: true });
    return;
  }

  // 1. Probe.
  emit({ type: "status", message: "Reading the link" });
  let source: Source;
  try {
    source = await deps.probe(url, { signal: stop });
  } catch (e) {
    emit({ type: "error", message: stop.aborted ? "Stopped" : `Could not read the link: ${errMessage(e)}`, fatal: true });
    return;
  }
  emit({ type: "source", source });

  const store = new JobStore(opts.workDir, source);
  await store.save(true);

  const maxMoments = opts.maxMoments ?? defaultMaxMoments(source);
  const seen = new Set<string>();
  let count = 0;
  const full = () => maxMoments != null && count >= maxMoments;

  // The chunk reader stops when the user stops, or when we have enough moments.
  const enough = new AbortController();
  const readSignal = AbortSignal.any([stop, enough.signal]);

  // Auto render: one render at a time, in the background, so finding moments does not wait.
  const renderOpts: RenderOptions | null = opts.autoRender
    ? { outDir: join(opts.workDir, "clips"), ...(typeof opts.autoRender === "object" ? opts.autoRender : {}) }
    : null;
  let renderChain: Promise<void> = Promise.resolve();
  const queueRender = (moment: Moment) => {
    if (!renderOpts) return;
    renderChain = renderChain.then(async () => {
      if (quit.aborted) return;
      try {
        const clip = await deps.renderMoment(source, moment, segmentsFor(moment, store.segments), { ...renderOpts, signal: quit });
        await store.addClip(clip);
        emit({ type: "rendered", clip });
      } catch (e) {
        emit({ type: "error", message: `Render failed for "${moment.title}": ${errMessage(e)}`, fatal: false });
      }
    });
  };

  const addMoments = async (moments: Moment[]) => {
    for (const m of moments) {
      if (full()) break;
      if (seen.has(m.id)) continue;
      if (source.kind === "live" && m.score < LIVE_MIN_SCORE) continue;
      seen.add(m.id);
      count++;
      await store.addMoment(m);
      emit({ type: "moment", moment: m });
      queueRender(m);
    }
    if (full()) enough.abort();
  };

  // The stream stops only if the consumer leaves. After a user stop, the call in flight and the flush still finish.
  // Live: the model reads one window of new speech at a time. VOD: the finder's default window.
  const stream = deps.createMomentStream({
    llm: opts.llm,
    maxMoments,
    window: source.kind === "live" ? opts.window : undefined,
    signal: quit,
  });

  // 2. Read chunks. The transcription of chunk N+1 runs while the model reads chunk N.
  type Step = { chunk: AudioChunk; segments: Segment[] | null; error?: string } | null;
  let chunksRead = 0;
  let readError: string | null = null;
  const iter = deps
    .chunks(source, {
      workDir: opts.workDir,
      rewind: opts.rewind ?? 900,
      window: opts.window ?? 180,
      signal: readSignal,
      onStatus: (message) => emit({ type: "status", message }),
    })
    [Symbol.asyncIterator]();

  const nextStep = async (): Promise<Step> => {
    let r: IteratorResult<AudioChunk>;
    try {
      r = await iter.next();
    } catch (e) {
      if (!readSignal.aborted) readError = errMessage(e);
      return null;
    }
    if (r.done || readSignal.aborted) return null;
    const chunk = r.value;
    chunksRead++;
    try {
      const segments = await opts.transcriber.transcribe(chunk, { language: opts.language, signal: readSignal });
      return { chunk, segments };
    } catch (e) {
      return { chunk, segments: null, error: errMessage(e) };
    }
  };

  emit({ type: "status", message: source.kind === "live" ? "Watching the live stream" : "Listening to the video" });
  let pending = nextStep();
  // Never leave a rejected promise without a handler.
  pending.catch(() => {});

  while (true) {
    const step = await pending;
    if (!step) break;
    // Start the next chunk now, so it runs while the model reads this one.
    pending = readSignal.aborted ? Promise.resolve(null) : nextStep();
    const { chunk } = step;
    const span = `${fmtTime(chunk.offset)}-${fmtTime(chunk.offset + chunk.duration)}`;
    if (!step.segments) {
      if (!readSignal.aborted) emit({ type: "error", message: `Transcription failed for ${span}: ${step.error}`, fatal: false });
      continue;
    }
    await store.addSegments(step.segments, chunk.offset + chunk.duration);
    emit({ type: "transcript", segments: step.segments });
    if (step.segments.length === 0) continue;
    try {
      await addMoments(await stream.push(step.segments));
    } catch (e) {
      if (!quit.aborted) emit({ type: "error", message: `Moment search failed for ${span}: ${errMessage(e)}`, fatal: false });
    }
    if (full()) break;
  }
  await iter.return?.().catch(() => {});

  // 3. Flush the last moments (also after a user stop, so the last minutes count).
  if (!quit.aborted && !full()) {
    try {
      await addMoments(await stream.flush());
    } catch (e) {
      emit({ type: "error", message: `Moment search failed at the end: ${errMessage(e)}`, fatal: false });
    }
  }

  await renderChain;

  if (readError && chunksRead === 0) {
    await store.setStatus("failed");
    emit({ type: "error", message: `Could not read the audio: ${readError}`, fatal: true });
    return;
  }
  if (readError) emit({ type: "error", message: `The audio stopped: ${readError}`, fatal: false });

  await store.setStatus(stop.aborted ? "stopped" : "done");
  emit({ type: "done", moments: count });
}
