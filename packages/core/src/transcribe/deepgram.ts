// Deepgram: nova-3, prerecorded audio, smart_format. Gives punctuated words with times.
import { readFile } from "node:fs/promises";
import type { AudioChunk, Segment, Transcriber, Word } from "../types.js";
import { checkResponse, withRetry } from "./http.js";
import { alignWordsToSegments, groupWords, shiftSegments } from "./segments.js";

type DgWord = { word: string; punctuated_word?: string; start: number; end: number };
/** The parts of a Deepgram /v1/listen response that we use. Times are in seconds. */
export type DeepgramJson = {
  results?: {
    channels?: { alternatives?: { transcript?: string; words?: DgWord[] }[] }[];
    utterances?: { start: number; end: number; transcript: string }[];
  };
};

/** Parses a Deepgram response into segments in chunk time. */
export function parseDeepgram(json: DeepgramJson): Segment[] {
  const alt = json.results?.channels?.[0]?.alternatives?.[0];
  const words: Word[] = (alt?.words ?? []).map((w) => ({
    start: w.start,
    end: Math.max(w.start, w.end),
    text: (w.punctuated_word ?? w.word).trim(),
  }));
  // The words already carry punctuation, so our own grouping gives good sentence lines.
  if (words.length) return groupWords(words);
  const utt = json.results?.utterances ?? [];
  return alignWordsToSegments(utt.map((u) => ({ start: u.start, end: u.end, text: u.transcript })), []);
}

export function deepgramTranscriber(opts: { apiKey?: string; model?: string } = {}): Transcriber {
  const apiKey = opts.apiKey ?? process.env.DEEPGRAM_API_KEY;
  if (!apiKey) throw new Error("DEEPGRAM_API_KEY is not set.");
  const model = opts.model ?? "nova-3";
  return {
    name: `deepgram (${model})`,
    async transcribe(chunk: AudioChunk, o = {}) {
      const params = new URLSearchParams({ model, smart_format: "true", punctuate: "true" });
      if (o.language) params.set("language", o.language);
      else params.set("detect_language", "true");
      const body = await readFile(chunk.path);
      const json = await withRetry(async () => {
        const res = await fetch(`https://api.deepgram.com/v1/listen?${params}`, {
          method: "POST",
          headers: { Authorization: `Token ${apiKey}`, "Content-Type": "audio/wav" },
          body,
          signal: o.signal,
        });
        await checkResponse("deepgram", res);
        return (await res.json()) as DeepgramJson;
      }, o.signal);
      return shiftSegments(parseDeepgram(json), chunk.offset);
    },
  };
}
