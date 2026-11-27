// Picks a transcriber from the environment: the first key that is set wins.
import type { Transcriber } from "../types.js";
import { deepgramTranscriber } from "./deepgram.js";
import { groqTranscriber } from "./groq.js";
import { openAiTranscriber } from "./openai.js";
import { whisperCppTranscriber } from "./whisper-cpp.js";

export type TranscriberName = "groq" | "deepgram" | "openai" | "whisper-cpp";

/** The name that pickTranscriber would choose for this environment. */
export function pickTranscriberName(env: Record<string, string | undefined> = process.env): TranscriberName {
  if (env.GROQ_API_KEY) return "groq";
  if (env.DEEPGRAM_API_KEY) return "deepgram";
  if (env.OPENAI_API_KEY) return "openai";
  return "whisper-cpp";
}

/**
 * GROQ_API_KEY -> Groq, else DEEPGRAM_API_KEY -> Deepgram, else OPENAI_API_KEY -> OpenAI,
 * else whisper.cpp (free, local; model from EDITIN_WHISPER_MODEL, default base.en).
 */
export function pickTranscriber(env: Record<string, string | undefined> = process.env): Transcriber {
  switch (pickTranscriberName(env)) {
    case "groq":
      return groqTranscriber({ apiKey: env.GROQ_API_KEY });
    case "deepgram":
      return deepgramTranscriber({ apiKey: env.DEEPGRAM_API_KEY });
    case "openai":
      return openAiTranscriber({ apiKey: env.OPENAI_API_KEY, baseUrl: env.OPENAI_BASE_URL });
    default:
      return whisperCppTranscriber({ model: env.EDITIN_WHISPER_MODEL });
  }
}
