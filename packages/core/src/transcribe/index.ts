// Transcribe: adapters that turn an AudioChunk into timed Segments.
export { pickTranscriber, pickTranscriberName, type TranscriberName } from "./pick.js";
export {
  whisperCppTranscriber,
  ensureWhisperModel,
  modelsDir,
  parseWhisperCpp,
  type WhisperCppOptions,
  type WhisperCppJson,
} from "./whisper-cpp.js";
export { groqTranscriber } from "./groq.js";
export { openAiTranscriber } from "./openai.js";
export { deepgramTranscriber, parseDeepgram, type DeepgramJson } from "./deepgram.js";
export { openAiCompatibleTranscriber, parseVerboseJson, type VerboseJson, type OpenAiCompatibleConfig } from "./openai-compatible.js";
export { groupWords, alignWordsToSegments, shiftSegments, joinWords, type GroupOptions } from "./segments.js";
export { HttpError } from "./http.js";
