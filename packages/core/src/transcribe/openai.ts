// OpenAI: whisper-1. The gpt-4o transcribe models give no word times, so we use whisper-1.
import type { Transcriber } from "../types.js";
import { openAiCompatibleTranscriber } from "./openai-compatible.js";

export function openAiTranscriber(opts: { apiKey?: string; model?: string; baseUrl?: string } = {}): Transcriber {
  const apiKey = opts.apiKey ?? process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY is not set.");
  return openAiCompatibleTranscriber({
    name: "openai",
    baseUrl: opts.baseUrl ?? process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1",
    apiKey,
    model: opts.model ?? "whisper-1",
  });
}
