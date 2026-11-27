// The contracts of editin-live. Every module builds against these types.
// Change this file only with the agreement of the lead; other packages depend on it.

/** A source: a live stream or a past video (VOD). */
export type Source = {
  url: string;
  /** The page title, when known. */
  title: string | null;
  /** "live": the stream runs now. "vod": a past video or a stream that ended. */
  kind: "live" | "vod";
  /** The length in seconds (VOD only). */
  duration: number | null;
  /** The site that yt-dlp reports, for example "youtube" or "twitch". */
  site: string | null;
  /** Live only: the wall clock time (ISO) of offset 0, the first audio the job read. Render needs it to cut a live clip. */
  zeroAt?: string | null;
};

/** One word with its times, in seconds from the start of the source. */
export type Word = { start: number; end: number; text: string };

/** One line of speech, in seconds from the start of the source. */
export type Segment = { start: number; end: number; text: string; words: Word[] };

/** A piece of audio on disk and where it starts in the source. */
export type AudioChunk = {
  path: string;
  /** Seconds from the start of the source. */
  offset: number;
  /** Length in seconds. */
  duration: number;
};

/** Turns audio into timed words. One adapter for each provider (whisper.cpp, Groq, OpenAI, Deepgram). */
export interface Transcriber {
  readonly name: string;
  /** The segments of the chunk, with times already moved by chunk.offset. */
  transcribe(chunk: AudioChunk, opts?: { language?: string; signal?: AbortSignal }): Promise<Segment[]>;
}

/** A chat model that returns JSON. One adapter for each provider (Anthropic, OpenAI-compatible, OpenRouter, Ollama). */
export interface Llm {
  readonly name: string;
  /** Sends a system prompt and a user message. Returns the parsed JSON object that matches `schema` (JSON Schema). */
  json<T>(req: { system: string; user: string; schema: Record<string, unknown>; maxTokens?: number; signal?: AbortSignal }): Promise<{ data: T; costUsd: number | null }>;
}

/** A moment that works alone as a short clip. */
export type Moment = {
  id: string;
  /** Seconds from the start of the source. */
  start: number;
  end: number;
  title: string;
  hook: string;
  why: string;
  /** The words that are said in the moment. */
  text: string;
  /** 0 to 100: how strong the moment is. */
  score: number;
};

export type RenderOptions = {
  /** Output folder. */
  outDir: string;
  /** "9:16" (default), "1:1" or "16:9". */
  aspect?: "9:16" | "1:1" | "16:9";
  /** Burn word captions into the video (default true). */
  captions?: boolean;
  /** Output height in pixels (default 1280; 1920 for HD). */
  height?: number;
  /** A small "editin-live" mark in a corner (default false in the open source CLI). */
  watermark?: boolean;
  signal?: AbortSignal;
};

export type RenderedClip = {
  momentId: string;
  mp4: string;
  srt: string;
  /** Seconds. */
  duration: number;
};

/** The events of a job. The CLI prints them, the MCP server keeps them, the UI shows them. */
export type JobEvent =
  | { type: "source"; source: Source }
  | { type: "status"; message: string }
  | { type: "transcript"; segments: Segment[] }
  | { type: "moment"; moment: Moment }
  | { type: "rendered"; clip: RenderedClip }
  | { type: "error"; message: string; fatal: boolean }
  | { type: "done"; moments: number };

export type WatchOptions = {
  /** Where the job keeps its audio, clips and clips.json. */
  workDir: string;
  transcriber: Transcriber;
  llm: Llm;
  /** For a live stream: how many seconds of the recent past to read first (default 900). */
  rewind?: number;
  /** For a live stream: the length of each window in seconds (default 180). */
  window?: number;
  /** Stop after this many moments (default: no limit for live, 5 for a VOD under 30 min, 10 for longer). */
  maxMoments?: number;
  /** Render each moment when it is found (default false: the user picks). */
  autoRender?: boolean | RenderOptions;
  language?: string;
  signal?: AbortSignal;
};

/**
 * The main entry (packages/core/src/pipeline.ts):
 *   export function watch(url: string, opts: WatchOptions): AsyncIterable<JobEvent>
 * It probes the source, reads the audio (VOD: all of it, in chunks; live: the rewind, then each window),
 * transcribes it, finds moments, and yields events as soon as each one is known.
 * It also writes <workDir>/clips.json (Job, below) after each change.
 *
 *   export function renderMoment(source: Source, moment: Moment, segments: Segment[], opts: RenderOptions): Promise<RenderedClip>
 * It downloads only that section of the video, crops it, burns the captions and writes the MP4 and the SRT.
 */
export type WatchFn = (url: string, opts: WatchOptions) => AsyncIterable<JobEvent>;
export type RenderMomentFn = (source: Source, moment: Moment, segments: Segment[], opts: RenderOptions) => Promise<RenderedClip>;

/** The saved state of a job: <workDir>/clips.json. */
export type Job = {
  version: 1;
  source: Source;
  status: "running" | "done" | "stopped" | "failed";
  moments: Moment[];
  clips: RenderedClip[];
  /** Seconds of the source that the job has transcribed. */
  transcribedTo: number;
  startedAt: string;
  updatedAt: string;
};
