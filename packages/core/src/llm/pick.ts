// Picks a model adapter from the environment.
import type { Llm } from "../types.js";
import { anthropicLlm } from "./anthropic.js";
import { ollamaLlm } from "./ollama.js";
import { openAiCompatibleLlm, type OpenAiProvider } from "./openai-compatible.js";

export type LlmProvider = "anthropic" | OpenAiProvider | "ollama";

const KEYS: Record<Exclude<LlmProvider, "ollama">, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  groq: "GROQ_API_KEY",
  openai: "OPENAI_API_KEY",
};

/** The order of choice when no override is set. Ollama is last: it is free and local. */
const ORDER = ["anthropic", "openrouter", "groq", "openai"] as const;

export type Env = Record<string, string | undefined>;

/** Makes the adapter for one provider. `model` null: the default model of the provider. */
export function makeLlm(provider: LlmProvider, model: string | null, env: Env = process.env): Llm {
  const m = model || undefined;
  if (provider === "ollama") return ollamaLlm({ model: m, host: env.OLLAMA_HOST || undefined });
  const keyName = KEYS[provider];
  if (!keyName) throw new Error(`Unknown model provider "${provider}". Use one of: anthropic, openrouter, groq, openai, ollama.`);
  const apiKey = env[keyName];
  if (!apiKey) throw new Error(`The provider "${provider}" needs ${keyName}.`);
  if (provider === "anthropic") return anthropicLlm({ apiKey, model: m, baseUrl: env.ANTHROPIC_BASE_URL || undefined });
  return openAiCompatibleLlm({ provider, apiKey, model: m, baseUrl: provider === "openai" ? env.OPENAI_BASE_URL || undefined : undefined });
}

/**
 * The adapter for this environment.
 * EDITIN_LIVE_LLM=provider or provider:model wins (for example "ollama:qwen3:4b" or "openrouter:deepseek/deepseek-v4.1-flash").
 * Else the first key that is set: ANTHROPIC_API_KEY, OPENROUTER_API_KEY, GROQ_API_KEY, OPENAI_API_KEY. Else local Ollama.
 */
export function pickLlm(env: Env = process.env): Llm {
  const override = env.EDITIN_LIVE_LLM?.trim();
  if (override) {
    // Split at the first colon only: an Ollama model name has a colon too.
    const i = override.indexOf(":");
    const provider = (i < 0 ? override : override.slice(0, i)).toLowerCase() as LlmProvider;
    const model = i < 0 ? null : override.slice(i + 1).trim();
    return makeLlm(provider, model, env);
  }
  for (const p of ORDER) if (env[KEYS[p]]) return makeLlm(p, null, env);
  return makeLlm("ollama", null, env);
}
