// The OpenAI-style /audio/transcriptions API (OpenAI whisper-1 and Groq use the same shape).
import type { AudioChunk, Segment, Transcriber } from "../types.js";
import { checkResponse, fileBlob, withRetry } from "./http.js";
import { alignWordsToSegments, shiftSegments } from "./segments.js";

/** The parts of a `verbose_json` response that we use. Times are in seconds. */
export type VerboseJson = {
  text?: string;
  segments?: { start: number; end: number; text: string }[];
  words?: { word: string; start: number; end: number }[];
};

/** Parses a verbose_json response into segments in chunk time. */
export function parseVerboseJson(json: VerboseJson): Segment[] {
  const words = (json.words ?? [])
    .filter((w) => w.word.trim())
    .map((w) => ({ start: w.start, end: Math.max(w.start, w.end), text: w.word.trim() }));
  const segments = (json.segments ?? []).map((s) => ({ start: s.start, end: s.end, text: s.text.trim() }));
  if (segments.length === 0 && words.length === 0 && json.text?.trim()) {
    // No times at all: one segment without words.
    return [{ start: 0, end: 0, text: json.text.trim(), words: [] }];
  }
  return alignWordsToSegments(segments, words);
}

export type OpenAiCompatibleConfig = {
  name: string;
  /** For example https://api.openai.com/v1 */
  baseUrl: string;
  apiKey: string;
  model: string;
};

/** A Transcriber for an OpenAI-compatible endpoint with word and segment timestamps. */
export function openAiCompatibleTranscriber(cfg: OpenAiCompatibleConfig): Transcriber {
  return {
    name: `${cfg.name} (${cfg.model})`,
    async transcribe(chunk: AudioChunk, o = {}) {
      const json = await withRetry(async () => {
        const { blob, name } = await fileBlob(chunk.path);
        const form = new FormData();
        form.append("file", blob, name);
        form.append("model", cfg.model);
        form.append("response_format", "verbose_json");
        form.append("timestamp_granularities[]", "word");
        form.append("timestamp_granularities[]", "segment");
        if (o.language) form.append("language", o.language);
        const res = await fetch(`${cfg.baseUrl.replace(/\/$/, "")}/audio/transcriptions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${cfg.apiKey}` },
          body: form,
          signal: o.signal,
        });
        await checkResponse(cfg.name, res);
        return (await res.json()) as VerboseJson;
      }, o.signal);
      return shiftSegments(parseVerboseJson(json), chunk.offset);
    },
  };
}
