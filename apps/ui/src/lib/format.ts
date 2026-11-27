// Small helpers for times and links.

/** 754 -> "12:34", 3754 -> "1:02:34". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** "12:04 to 12:52" (no dashes, by the house rules). */
export function range(start: number, end: number): string {
  return `${clock(start)} to ${clock(end)}`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Returns a full link or null. Adds https:// when the scheme is missing. */
export function normalizeLink(input: string): string | null {
  const text = input.trim();
  if (!text || /\s/.test(text)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (!url.hostname.includes(".") && url.hostname !== "localhost") return null;
    return url.toString();
  } catch {
    return null;
  }
}

/** The YouTube video id of a link, or null. */
export function youtubeId(link: string): string | null {
  try {
    const url = new URL(link);
    const host = url.hostname.replace(/^www\.|^m\./, "");
    if (host === "youtu.be") return url.pathname.slice(1).split("/")[0] || null;
    if (host === "youtube.com" || host === "music.youtube.com") {
      const v = url.searchParams.get("v");
      if (v) return v;
      const m = /^\/(live|shorts|embed)\/([\w-]+)/.exec(url.pathname);
      return m?.[2] ?? null;
    }
  } catch {
    /* not a link */
  }
  return null;
}

/** A link that opens the source at a time, when the site supports it. */
export function linkAt(link: string, seconds: number, site: string | null): string {
  try {
    const url = new URL(link);
    const t = Math.floor(seconds);
    if (youtubeId(link)) {
      url.searchParams.set("t", `${t}s`);
      return url.toString();
    }
    if (site === "twitch" || url.hostname.endsWith("twitch.tv")) {
      if (url.pathname.startsWith("/videos/")) {
        url.searchParams.set("t", `${Math.floor(t / 3600)}h${Math.floor(t / 60) % 60}m${t % 60}s`);
      }
      return url.toString();
    }
    return url.toString();
  } catch {
    return link;
  }
}
