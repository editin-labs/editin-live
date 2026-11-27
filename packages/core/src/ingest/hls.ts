// A small HLS playlist reader: how much past (DVR) a live playlist keeps.

export type HlsMediaPlaylist = {
  /** True when the text is a master playlist (a list of variants). */
  master: boolean;
  /** Variant URLs of a master playlist, best bandwidth last. */
  variants: string[];
  /** Segment lengths in seconds, oldest first. */
  segments: number[];
  /** EXT-X-PROGRAM-DATE-TIME of the first segment, in ms since epoch, when given. */
  firstDateMs: number | null;
  ended: boolean;
};

/** Parses an m3u8 text. Relative variant URLs resolve against `base`. */
export function parseM3u8(text: string, base?: string): HlsMediaPlaylist {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const out: HlsMediaPlaylist = { master: false, variants: [], segments: [], firstDateMs: null, ended: false };
  const variants: { bw: number; url: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.startsWith("#EXT-X-STREAM-INF")) {
      out.master = true;
      const bw = Number(/BANDWIDTH=(\d+)/.exec(l)?.[1] ?? 0);
      const next = lines.slice(i + 1).find((x) => x && !x.startsWith("#"));
      if (next) variants.push({ bw, url: base ? new URL(next, base).toString() : next });
    } else if (l.startsWith("#EXTINF:")) {
      out.segments.push(parseFloat(l.slice(8)));
    } else if (l.startsWith("#EXT-X-PROGRAM-DATE-TIME:") && out.firstDateMs === null && out.segments.length === 0) {
      const t = Date.parse(l.slice("#EXT-X-PROGRAM-DATE-TIME:".length));
      if (!Number.isNaN(t)) out.firstDateMs = t;
    } else if (l === "#EXT-X-ENDLIST") {
      out.ended = true;
    }
  }
  out.variants = variants.sort((a, b) => a.bw - b.bw).map((v) => v.url);
  return out;
}

/**
 * Picks the start segment to get about `rewind` seconds of past.
 * Returns ffmpeg's -live_start_index (a negative number), the seconds we will get,
 * and the wall clock time of that start when the playlist gives dates.
 */
export function rewindPlan(pl: HlsMediaPlaylist, rewind: number): { liveStartIndex: number; seconds: number; startDateMs: number | null } {
  const segs = pl.segments;
  let n = 0;
  let secs = 0;
  while (n < segs.length && secs < rewind) {
    secs += segs[segs.length - 1 - n]!;
    n++;
  }
  n = Math.max(n, 1);
  let startDateMs: number | null = null;
  if (pl.firstDateMs !== null) {
    const before = segs.slice(0, segs.length - n).reduce((a, b) => a + b, 0);
    startDateMs = pl.firstDateMs + before * 1000;
  }
  return { liveStartIndex: -n, seconds: secs, startDateMs };
}
