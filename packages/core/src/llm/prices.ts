// Prices in US dollars for each 1 million tokens: [input, output].
// Use them only when the provider does not report the cost. The values are estimates; update them when the prices change.
export const PRICES: Record<string, [number, number]> = {
  // Anthropic (prompts up to 100K tokens for Haiku 5.5).
  "claude-haiku-5-5": [0.1, 0.5],
  "claude-sonnet-5-5": [2, 10],
  "claude-opus-5-5": [4, 20],
  "claude-haiku-4-5": [1, 5],
  // OpenAI.
  "gpt-5-mini": [0.25, 2],
  "gpt-5-nano": [0.05, 0.4],
  "gpt-5": [1.25, 10],
  // Groq.
  "openai/gpt-oss-20b": [0.075, 0.3],
  "openai/gpt-oss-120b": [0.15, 0.6],
  "llama-3.3-70b-versatile": [0.59, 0.79],
};

/** The cost of a call from its tokens, or null if the model is not in the table. */
export function estimateCost(model: string, inputTokens: number, outputTokens: number): number | null {
  const p = PRICES[model];
  if (!p) return null;
  return (inputTokens * p[0] + outputTokens * p[1]) / 1e6;
}
