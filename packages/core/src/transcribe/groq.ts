// Groq: whisper-large-v3-turbo, fast and cheap, with word and segment times.
import type { Transcriber } from "../types.js";
import { openAiCompatibleTranscriber } from "./openai-compatible.js";

export function groqTranscriber(opts: { apiKey?: string; model?: string } = {}): Transcriber {
  const apiKey = opts.apiKey ?? process.env.GROQ_API_KEY;
  if (!apiKey) throw new Error("GROQ_API_KEY is not set.");
  return openAiCompatibleTranscriber({
    name: "groq",
    baseUrl: "https://api.groq.com/openai/v1",
    apiKey,
    model: opts.model ?? "whisper-large-v3-turbo",
  });
}
