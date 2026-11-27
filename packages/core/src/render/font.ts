// A small TrueType reader and rasterizer, so we can draw captions when ffmpeg has no libass.
// It reads "glyf" outlines only (most .ttf files). It does no shaping and no kerning.
// The fill uses the signed area method of font-rs (Raph Levien): exact anti-aliased coverage.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

type Pt = { x: number; y: number; on: boolean };

export class TrueTypeFont {
  readonly unitsPerEm: number;
  readonly ascender: number;
  readonly descender: number;
  readonly family: string;
  private readonly dv: DataView;
  private readonly tables = new Map<string, { off: number; len: number }>();
  private readonly cmap = new Map<number, number>();
  private readonly loca: number[] = [];
  private readonly advances: number[] = [];
  private readonly glyphCache = new Map<number, Pt[][]>();

  /** `index` picks a face in a .ttc collection. */
  constructor(buf: Buffer, index = 0) {
    this.dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let base = 0;
    if (this.tag(0) === "ttcf") base = this.u32(12 + 4 * index);
    const n = this.u16(base + 4);
    for (let i = 0; i < n; i++) {
      const r = base + 12 + i * 16;
      this.tables.set(this.tag(r), { off: this.u32(r + 8), len: this.u32(r + 12) });
    }
    for (const t of ["head", "hhea", "hmtx", "maxp", "cmap", "loca", "glyf"]) {
      if (!this.tables.has(t)) throw new Error(`The font has no "${t}" table (only TrueType outlines work).`);
    }
    const head = this.t("head");
    this.unitsPerEm = this.u16(head + 18);
    const longLoca = this.i16(head + 50) === 1;
    const hhea = this.t("hhea");
    this.ascender = this.i16(hhea + 4);
    this.descender = this.i16(hhea + 6);
    const nMetrics = this.u16(hhea + 34);
    const nGlyphs = this.u16(this.t("maxp") + 4);
    const hmtx = this.t("hmtx");
    for (let g = 0; g < nGlyphs; g++) {
      this.advances.push(this.u16(hmtx + 4 * Math.min(g, nMetrics - 1)));
    }
    const loca = this.t("loca");
    for (let g = 0; g <= nGlyphs; g++) {
      this.loca.push(longLoca ? this.u32(loca + 4 * g) : this.u16(loca + 2 * g) * 2);
    }
    this.readCmap();
    this.family = this.readFamily() ?? "Sans";
  }

  private t(name: string): number {
    return this.tables.get(name)!.off;
  }
  private u16(o: number) { return this.dv.getUint16(o); }
  private i16(o: number) { return this.dv.getInt16(o); }
  private u32(o: number) { return this.dv.getUint32(o); }
  private tag(o: number) {
    return String.fromCharCode(this.dv.getUint8(o), this.dv.getUint8(o + 1), this.dv.getUint8(o + 2), this.dv.getUint8(o + 3));
  }

  private readCmap(): void {
    const cmap = this.t("cmap");
    const n = this.u16(cmap + 2);
    let best = -1, bestScore = -1;
    for (let i = 0; i < n; i++) {
      const pid = this.u16(cmap + 4 + i * 8), eid = this.u16(cmap + 6 + i * 8);
      const off = cmap + this.u32(cmap + 8 + i * 8);
      const fmt = this.u16(off);
      // Prefer a full Unicode table (format 12), then the BMP table (format 4).
      const score = fmt === 12 && (pid === 3 || pid === 0) ? 3 : fmt === 4 && ((pid === 3 && eid === 1) || pid === 0) ? 2 : -1;
      if (score > bestScore) { bestScore = score; best = off; }
    }
    if (best < 0) throw new Error("The font has no Unicode cmap.");
    const fmt = this.u16(best);
    if (fmt === 4) {
      const segX2 = this.u16(best + 6);
      const ends = best + 14, starts = ends + segX2 + 2, deltas = starts + segX2, ranges = deltas + segX2;
      for (let s = 0; s < segX2 / 2; s++) {
        const end = this.u16(ends + 2 * s), start = this.u16(starts + 2 * s);
        const delta = this.i16(deltas + 2 * s), ro = this.u16(ranges + 2 * s);
        for (let c = start; c <= end && c !== 0xffff; c++) {
          let g: number;
          if (ro === 0) g = (c + delta) & 0xffff;
          else {
            const at = ranges + 2 * s + ro + 2 * (c - start);
            g = this.u16(at);
            if (g !== 0) g = (g + delta) & 0xffff;
          }
          if (g) this.cmap.set(c, g);
        }
      }
    } else {
      const groups = this.u32(best + 12);
      for (let i = 0; i < groups; i++) {
        const r = best + 16 + i * 12;
        const s = this.u32(r), e = this.u32(r + 4), g0 = this.u32(r + 8);
        for (let c = s; c <= e && c - s < 0x10000; c++) this.cmap.set(c, g0 + (c - s));
      }
    }
  }

  private readFamily(): string | null {
    const t = this.tables.get("name");
    if (!t) return null;
    const n = this.u16(t.off + 2), strings = t.off + this.u16(t.off + 4);
    for (let i = 0; i < n; i++) {
      const r = t.off + 6 + i * 12;
      const pid = this.u16(r), nameId = this.u16(r + 6), len = this.u16(r + 8), off = this.u16(r + 10);
      if (nameId !== 1 || pid !== 3) continue;
      let s = "";
      for (let k = 0; k < len; k += 2) s += String.fromCharCode(this.u16(strings + off + k));
      return s;
    }
    return null;
  }

  glyphIndex(cp: number): number {
    return this.cmap.get(cp) ?? 0;
  }

  advance(g: number): number {
    return this.advances[g] ?? 0;
  }

  /** The contours of a glyph in font units (y up). */
  contours(g: number, depth = 0): Pt[][] {
    const hit = this.glyphCache.get(g);
    if (hit) return hit;
    const out: Pt[][] = [];
    const start = this.loca[g], end = this.loca[g + 1];
    if (start === undefined || end === undefined || end <= start || depth > 8) return out;
    const o = this.t("glyf") + start;
    const nc = this.i16(o);
    if (nc >= 0) {
      const endPts: number[] = [];
      for (let i = 0; i < nc; i++) endPts.push(this.u16(o + 10 + 2 * i));
      const nPts = (endPts.at(-1) ?? -1) + 1;
      let p = o + 10 + 2 * nc;
      p += 2 + this.u16(p); // skip the instructions
      const flags: number[] = [];
      while (flags.length < nPts) {
        const f = this.dv.getUint8(p++);
        flags.push(f);
        if (f & 8) {
          let rep = this.dv.getUint8(p++);
          while (rep-- > 0) flags.push(f);
        }
      }
      const xs: number[] = [], ys: number[] = [];
      let v = 0;
      for (const f of flags) {
        if (f & 2) { const d = this.dv.getUint8(p++); v += f & 16 ? d : -d; }
        else if (!(f & 16)) { v += this.i16(p); p += 2; }
        xs.push(v);
      }
      v = 0;
      for (const f of flags) {
        if (f & 4) { const d = this.dv.getUint8(p++); v += f & 32 ? d : -d; }
        else if (!(f & 32)) { v += this.i16(p); p += 2; }
        ys.push(v);
      }
      let s = 0;
      for (const e of endPts) {
        const c: Pt[] = [];
        for (let i = s; i <= e; i++) c.push({ x: xs[i]!, y: ys[i]!, on: (flags[i]! & 1) === 1 });
        out.push(c);
        s = e + 1;
      }
    } else {
      // A composite glyph: parts of other glyphs, moved and scaled.
      let p = o + 10;
      for (;;) {
        const flags = this.u16(p), gi = this.u16(p + 2);
        p += 4;
        let dx: number, dy: number;
        if (flags & 1) { dx = this.i16(p); dy = this.i16(p + 2); p += 4; }
        else { dx = this.dv.getInt8(p); dy = this.dv.getInt8(p + 1); p += 2; }
        let a = 1, b = 0, c = 0, d = 1;
        const f2 = (q: number) => this.i16(q) / 16384;
        if (flags & 8) { a = d = f2(p); p += 2; }
        else if (flags & 0x40) { a = f2(p); d = f2(p + 2); p += 4; }
        else if (flags & 0x80) { a = f2(p); b = f2(p + 2); c = f2(p + 4); d = f2(p + 6); p += 8; }
        // Bit 2 off means the arguments are point numbers; that is rare, so we use 0 offset.
        if (!(flags & 2)) { dx = 0; dy = 0; }
        for (const cont of this.contours(gi, depth + 1)) {
          out.push(cont.map((q) => ({ x: a * q.x + c * q.y + dx, y: b * q.x + d * q.y + dy, on: q.on })));
        }
        if (!(flags & 0x20)) break;
      }
    }
    this.glyphCache.set(g, out);
    return out;
  }

  /** The width of a text in pixels at a size. */
  measure(text: string, size: number): number {
    const k = size / this.unitsPerEm;
    let w = 0;
    for (const ch of text) w += this.advance(this.glyphIndex(ch.codePointAt(0)!)) * k;
    return w;
  }

  /** Adds the outline of a text to a coverage buffer. (x, baseline) is the pen start in pixels. */
  drawText(r: Raster, text: string, size: number, x: number, baseline: number): void {
    const k = size / this.unitsPerEm;
    let pen = x;
    for (const ch of text) {
      const g = this.glyphIndex(ch.codePointAt(0)!);
      for (const c of this.contours(g)) r.addContour(c, pen, baseline, k);
      pen += this.advance(g) * k;
    }
  }
}

/** A coverage buffer (0..1 per pixel) that outlines are filled into. */
export class Raster {
  private readonly acc: Float32Array;
  /** The rows that have ink, so coverage() can skip the rest. */
  private minY = Infinity;
  private maxY = -Infinity;
  constructor(readonly w: number, readonly h: number) {
    this.acc = new Float32Array(w * h + 4);
  }

  /** Adds one TrueType contour (y up, font units) at a pen position and scale. */
  addContour(pts: Pt[], ox: number, oy: number, k: number): void {
    const n = pts.length;
    if (n < 2) return;
    const tx = (p: { x: number; y: number }) => ({ x: ox + p.x * k, y: oy - p.y * k });
    // Find a start point that is on the curve (or make one between two off points).
    let si = pts.findIndex((p) => p.on);
    let start: { x: number; y: number };
    if (si < 0) {
      start = { x: (pts[0]!.x + pts[1]!.x) / 2, y: (pts[0]!.y + pts[1]!.y) / 2 };
      si = 0;
    } else start = pts[si]!;
    let cur = tx(start);
    const first = cur;
    let ctrl: { x: number; y: number } | null = null;
    for (let i = 1; i <= n; i++) {
      const p = pts[(si + i) % n]!;
      const q = tx(p);
      if (p.on) {
        if (ctrl) this.quad(cur, ctrl, q);
        else this.line(cur, q);
        cur = q;
        ctrl = null;
      } else {
        if (ctrl) {
          const mid = { x: (ctrl.x + q.x) / 2, y: (ctrl.y + q.y) / 2 };
          this.quad(cur, ctrl, mid);
          cur = mid;
        }
        ctrl = q;
      }
    }
    if (ctrl) this.quad(cur, ctrl, first);
    else if (cur.x !== first.x || cur.y !== first.y) this.line(cur, first);
  }

  private quad(p0: { x: number; y: number }, p1: { x: number; y: number }, p2: { x: number; y: number }): void {
    const dd = Math.hypot(p0.x - 2 * p1.x + p2.x, p0.y - 2 * p1.y + p2.y);
    const steps = Math.max(1, Math.ceil(Math.sqrt(dd * 2)));
    let prev = p0;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, u = 1 - t;
      const p = { x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x, y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y };
      this.line(prev, p);
      prev = p;
    }
  }

  /** The signed area line of font-rs. Points must stay inside 0 <= x < w - 1. */
  line(a: { x: number; y: number }, b: { x: number; y: number }): void {
    if (Math.abs(a.y - b.y) <= 1e-6) return;
    const acc = this.acc, w = this.w;
    let dir: number, p0, p1;
    if (a.y < b.y) { dir = 1; p0 = a; p1 = b; } else { dir = -1; p0 = b; p1 = a; }
    const clampX = (x: number) => Math.min(Math.max(x, 0), w - 2);
    const dxdy = (p1.x - p0.x) / (p1.y - p0.y);
    let x = p0.x;
    if (p0.y < 0) x -= p0.y * dxdy;
    const yEnd = Math.min(this.h, Math.ceil(p1.y));
    this.minY = Math.min(this.minY, Math.max(0, Math.floor(p0.y)));
    this.maxY = Math.max(this.maxY, yEnd);
    for (let y = Math.max(0, Math.floor(p0.y)); y < yEnd; y++) {
      const ls = y * w;
      const dy = Math.min(y + 1, p1.y) - Math.max(y, p0.y);
      const xnext = x + dxdy * dy;
      const d = dy * dir;
      const x0 = clampX(Math.min(x, xnext)), x1 = clampX(Math.max(x, xnext));
      const x0f = Math.floor(x0), x0i = x0f;
      const x1c = Math.ceil(x1), x1i = x1c;
      if (x1i <= x0i + 1) {
        const xmf = 0.5 * (x0 + x1) - x0f;
        acc[ls + x0i] = acc[ls + x0i]! + d - d * xmf;
        acc[ls + x0i + 1] = acc[ls + x0i + 1]! + d * xmf;
      } else {
        const s = 1 / (x1 - x0);
        const fx0 = x0 - x0f;
        const a0 = 0.5 * s * (1 - fx0) * (1 - fx0);
        const fx1 = x1 - x1c + 1;
        const am = 0.5 * s * fx1 * fx1;
        acc[ls + x0i] = acc[ls + x0i]! + d * a0;
        if (x1i === x0i + 2) acc[ls + x0i + 1] = acc[ls + x0i + 1]! + d * (1 - a0 - am);
        else {
          const a1 = s * (1.5 - fx0);
          acc[ls + x0i + 1] = acc[ls + x0i + 1]! + d * (a1 - a0);
          for (let xi = x0i + 2; xi < x1i - 1; xi++) acc[ls + xi] = acc[ls + xi]! + d * s;
          const a2 = a1 + (x1i - x0i - 3) * s;
          acc[ls + x1i - 1] = acc[ls + x1i - 1]! + d * (1 - a2 - am);
        }
        acc[ls + x1i] = acc[ls + x1i]! + d * am;
      }
      x = xnext;
    }
  }

  /** The final coverage, 0..1 for each pixel. */
  coverage(): Float32Array {
    const out = new Float32Array(this.w * this.h);
    for (let y = this.minY; y < this.maxY; y++) {
      // The sum runs along each row; a row that ends with a non-zero sum is rare and is cut here.
      let s = 0;
      for (let x = 0; x < this.w; x++) {
        const i = y * this.w + x;
        s += this.acc[i]!;
        out[i] = Math.min(1, Math.abs(s));
      }
    }
    return out;
  }
}

/** Bold sans fonts to try, best first. Only TrueType outline files work here. */
export function fontCandidates(): string[] {
  const home = homedir();
  const list = [
    process.env.EDITIN_FONT ?? "",
    // Inter Bold ships with editin-live (SIL Open Font License), so captions look the same everywhere.
    fileURLToPath(new URL("../../assets/fonts/Inter-Bold.ttf", import.meta.url)),
    join(home, "Library/Fonts/Inter-Bold.ttf"),
    join(home, "Library/Fonts/Inter_18pt-Bold.ttf"),
    "/Library/Fonts/Inter-Bold.ttf",
    join(home, ".local/share/fonts/Inter-Bold.ttf"),
    "/usr/share/fonts/truetype/inter/Inter-Bold.ttf",
    "/usr/share/fonts/inter/Inter-Bold.ttf",
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/Library/Fonts/Arial Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "/usr/share/fonts/liberation-sans/LiberationSans-Bold.ttf",
    "/usr/share/fonts/liberation/LiberationSans-Bold.ttf",
    "C:\\Windows\\Fonts\\arialbd.ttf",
  ];
  return list.filter(Boolean);
}

let cached: { font: TrueTypeFont; path: string } | null | undefined;

/** Loads the first bold sans font that works, or null when none is found. */
export function loadCaptionFont(): { font: TrueTypeFont; path: string } | null {
  if (cached !== undefined) return cached;
  cached = null;
  for (const p of fontCandidates()) {
    if (!existsSync(p)) continue;
    try {
      cached = { font: new TrueTypeFont(readFileSync(p)), path: p };
      break;
    } catch {
      // Not a TrueType outline font (for example CFF); try the next one.
    }
  }
  return cached;
}
