// Keeps the `yt-dlp -J` JSON from probe() for a short time,
// so the audio step can skip a second slow extraction (`--load-info-json`).

const TTL_MS = 20 * 60 * 1000; // Media URLs in the JSON expire after some hours; 20 min is safe.
const cache = new Map<string, { json: string; at: number }>();

export function rememberInfo(url: string, json: string): void {
  cache.set(url.trim(), { json, at: Date.now() });
  // Keep the map small.
  if (cache.size > 20) cache.delete(cache.keys().next().value as string);
}

export function recallInfo(url: string): string | null {
  const hit = cache.get(url.trim());
  if (!hit) return null;
  if (Date.now() - hit.at > TTL_MS) {
    cache.delete(url.trim());
    return null;
  }
  return hit.json;
}

export function forgetInfo(url: string): void {
  cache.delete(url.trim());
}
