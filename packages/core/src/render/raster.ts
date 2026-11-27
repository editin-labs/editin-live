// Draws caption lines into transparent PNG files, for an ffmpeg build without libass.
// Each state of a line (which word is spoken now) is one PNG; an ffconcat list shows them in time.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { lineFrames, type CaptionLine, type CaptionStyle } from "./captions.js";
import { Raster, type TrueTypeFont } from "./font.js";
import { encodePng } from "./png.js";

type Rgb = [number, number, number];

function hexRgb(hex: string): Rgb {
  const h = hex.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

type PlacedWord = { text: string; x: number; baseline: number };
type Layout = { size: number; words: PlacedWord[] };

/** Puts the words of a line in one row, or in two rows when one row is too wide. Shrinks the text if it still does not fit. */
export function layoutLine(font: TrueTypeFont, texts: string[], style: CaptionStyle, bandH: number): Layout {
  const maxW = style.width - 2 * style.marginX;
  const rowW = (ws: string[], size: number) => font.measure(ws.join(" "), size);
  let size = style.fontSize;
  let rows: string[][] = [texts];
  // A line that is only a little too wide gets smaller text; a much wider one goes to two rows.
  const oneRow = rowW(texts, size);
  if (oneRow > maxW && oneRow <= maxW / 0.85) size = Math.floor((size * maxW) / oneRow);
  else if (oneRow > maxW && texts.length > 1) {
    // Two rows: pick the split with the smallest wider row.
    let best = 1, bestW = Infinity;
    for (let k = 1; k < texts.length; k++) {
      const w = Math.max(rowW(texts.slice(0, k), size), rowW(texts.slice(k), size));
      if (w < bestW) { bestW = w; best = k; }
    }
    rows = [texts.slice(0, best), texts.slice(best)];
  }
  const widest = Math.max(...rows.map((r) => rowW(r, size)));
  if (widest > maxW) size = Math.max(8, Math.floor((size * maxW) / widest));

  const lineH = size * 1.3;
  const capH = size * 0.72; // about the height of a capital letter
  const blockH = lineH * (rows.length - 1) + capH;
  const top = (bandH - blockH) / 2;
  const space = font.measure(" ", size);
  const words: PlacedWord[] = [];
  rows.forEach((row, r) => {
    const baseline = top + capH + r * lineH;
    let x = (style.width - rowW(row, size)) / 2;
    for (const t of row) {
      words.push({ text: t, x, baseline });
      x += font.measure(t, size) + space;
    }
  });
  return { size, words };
}

/** The height of the caption band image: room for two rows and the outline. */
export function bandHeight(style: CaptionStyle): number {
  return Math.ceil(style.fontSize * 2.8 + style.outline * 4) & ~1;
}

/** Grows a coverage mask by `r` pixels with a soft edge: the outline. Works only inside the box. */
function dilate(src: Float32Array, w: number, h: number, r: number, box: [number, number, number, number]): Float32Array {
  const out = new Float32Array(w * h);
  const R = Math.ceil(r + 1);
  const offs: Array<[number, number, number]> = [];
  for (let dy = -R; dy <= R; dy++) {
    for (let dx = -R; dx <= R; dx++) {
      const wgt = Math.min(1, Math.max(0, r + 0.5 - Math.hypot(dx, dy)));
      if (wgt > 0) offs.push([dx, dy, wgt]);
    }
  }
  // Offset by offset over the box: simple, tight loops.
  const [x0, y0, x1, y1] = box;
  const ya = Math.max(0, y0 - R), yb = Math.min(h, y1 + R);
  const xa = Math.max(0, x0 - R), xb = Math.min(w, x1 + R);
  for (const [dx, dy, wgt] of offs) {
    const sy0 = Math.max(ya, -dy), sy1 = Math.min(yb, h - dy);
    const sx0 = Math.max(xa, -dx), sx1 = Math.min(xb, w - dx);
    for (let y = sy0; y < sy1; y++) {
      const row = y * w, srow = (y + dy) * w + dx;
      for (let x = sx0; x < sx1; x++) {
        const v = src[srow + x]! * wgt;
        if (v > out[row + x]!) out[row + x] = v;
      }
    }
  }
  return out;
}

/** The box (x0, y0, x1, y1) of the non-zero pixels. */
function boundsOf(m: Float32Array, w: number, h: number): [number, number, number, number] {
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (m[y * w + x]! > 0) {
        if (x < x0) x0 = x;
        if (x >= x1) x1 = x + 1;
        if (y < y0) y0 = y;
        if (y >= y1) y1 = y + 1;
      }
    }
  }
  return x0 > x1 ? [0, 0, 0, 0] : [x0, y0, x1, y1];
}

/** Paints fill masks (one colour each) over an outline mask into straight RGBA. */
function compose(w: number, h: number, outline: Float32Array, outlineRgb: Rgb, outlineAlpha: number, fills: Array<{ mask: Float32Array; rgb: Rgb }>): Uint8Array {
  const px = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const ao = outline[i]! * outlineAlpha;
    let af = 0;
    let fr = 0, fg = 0, fb = 0;
    for (const f of fills) {
      const a = f.mask[i]!;
      if (a > af) { af = a; [fr, fg, fb] = f.rgb; }
    }
    const A = af + ao * (1 - af);
    if (A <= 0) continue;
    const k = ao * (1 - af);
    px[i * 4] = Math.round((fr * af + outlineRgb[0] * k) / A);
    px[i * 4 + 1] = Math.round((fg * af + outlineRgb[1] * k) / A);
    px[i * 4 + 2] = Math.round((fb * af + outlineRgb[2] * k) / A);
    px[i * 4 + 3] = Math.round(A * 255);
  }
  return px;
}

/** A rounded box mask (soft edge) around [x0, y0, x1, y1]. */
function boxMask(w: number, h: number, x0: number, y0: number, x1: number, y1: number, r: number): Float32Array {
  const m = new Float32Array(w * h);
  const X0 = Math.max(0, Math.floor(x0)), X1 = Math.min(w, Math.ceil(x1)), Y0 = Math.max(0, Math.floor(y0)), Y1 = Math.min(h, Math.ceil(y1));
  for (let y = Y0; y < Y1; y++) {
    for (let x = X0; x < X1; x++) {
      // The distance outside the rounded corner, for a soft edge of about 1 px.
      const dx = Math.max(x0 + r - (x + 0.5), 0, x + 0.5 - (x1 - r));
      const dy = Math.max(y0 + r - (y + 0.5), 0, y + 0.5 - (y1 - r));
      const d = Math.hypot(dx, dy) - r;
      m[y * w + x] = Math.max(0, Math.min(1, 0.5 - d));
    }
  }
  return m;
}

/** Puts straight RGBA pixels over a box of one colour. */
function overBox(px: Uint8Array, box: Float32Array, rgb: Rgb, alpha: number): Uint8Array {
  for (let i = 0; i < box.length; i++) {
    const ab = box[i]! * alpha;
    if (ab <= 0) continue;
    const as = px[i * 4 + 3]! / 255;
    const A = as + ab * (1 - as);
    const k = ab * (1 - as);
    for (let c = 0; c < 3; c++) px[i * 4 + c] = Math.round((px[i * 4 + c]! * as + rgb[c]! * k) / A);
    px[i * 4 + 3] = Math.round(A * 255);
  }
  return px;
}

export type RasterCaptions = {
  /** The ffconcat list of the caption PNGs, or null when there are no lines. */
  list: string | null;
  /** The top of the band in the output, in pixels. */
  y: number;
  height: number;
  /** How many PNG files were made. */
  images: number;
};

/** Draws all caption states of a clip as PNG files in `dir` and writes the ffconcat list. */
export async function rasterCaptions(font: TrueTypeFont, lines: CaptionLine[], style: CaptionStyle, duration: number, dir: string): Promise<RasterCaptions> {
  const w = style.width, h = bandHeight(style);
  const y = Math.max(0, Math.min(style.height - h, Math.round(style.centerY - h / 2))) & ~1;
  const frames = lineFrames(lines);
  if (frames.length === 0) return { list: null, y, height: h, images: 0 };

  const textRgb = hexRgb(style.textColor), hiRgb = hexRgb(style.highlightColor), olRgb = hexRgb(style.outlineColor);
  const blank = join(dir, "blank.png");
  await writeFile(blank, encodePng(w, h, new Uint8Array(w * h * 4)));

  // Draw each line once (masks and outline), then paint each state of it.
  const perLine = new Map<CaptionLine, { masks: Float32Array[]; outline: Float32Array; box: Float32Array | null }>();
  const boxRgb = style.box ? hexRgb(style.box.color) : null;
  const entries: Array<{ file: string; dur: number }> = [];
  let t = 0, n = 0;
  for (const f of frames) {
    if (f.start > t + 0.001) entries.push({ file: blank, dur: f.start - t });
    let drawn = perLine.get(f.line);
    if (!drawn) {
      const layout = layoutLine(font, f.line.words.map((x) => x.text), style, h);
      const masks = layout.words.map((pw) => {
        const r = new Raster(w, h);
        font.drawText(r, pw.text, layout.size, pw.x, pw.baseline);
        return r.coverage();
      });
      const union = new Float32Array(w * h);
      for (const m of masks) for (let i = 0; i < m.length; i++) if (m[i]! > union[i]!) union[i] = m[i]!;
      const ol = (style.outline * layout.size) / style.fontSize;
      const bounds = boundsOf(union, w, h);
      let box: Float32Array | null = null;
      if (style.box) {
        const px = layout.size * 0.45, py = layout.size * 0.28;
        box = boxMask(w, h, bounds[0] - px, bounds[1] - py, bounds[2] + px, bounds[3] + py, layout.size * 0.3);
      }
      drawn = { masks, outline: ol > 0 ? dilate(union, w, h, ol, bounds) : new Float32Array(w * h), box };
      perLine.set(f.line, drawn);
    }
    const fills = drawn.masks.map((mask, i) => ({ mask, rgb: i === f.active ? hiRgb : textRgb }));
    const file = join(dir, `cap${String(++n).padStart(4, "0")}.png`);
    let px = compose(w, h, drawn.outline, olRgb, 1, fills);
    if (drawn.box && boxRgb) px = overBox(px, drawn.box, boxRgb, style.box!.opacity);
    await writeFile(file, encodePng(w, h, px));
    entries.push({ file, dur: f.end - f.start });
    t = f.end;
  }
  if (duration > t + 0.001) entries.push({ file: blank, dur: duration - t });
  // The concat demuxer drops the time of the last entry unless the file shows again.
  entries.push({ file: blank, dur: 0.04 });

  const list = join(dir, "captions.ffconcat");
  const body = ["ffconcat version 1.0", ...entries.flatMap((e) => [`file '${e.file.replace(/'/g, "'\\''")}'`, `duration ${e.dur.toFixed(3)}`])];
  await writeFile(list, body.join("\n") + "\n");
  return { list, y, height: h, images: n };
}

/** Draws the small "editin-live" mark as a PNG. Returns its size. */
export async function rasterWatermark(font: TrueTypeFont, style: CaptionStyle, file: string): Promise<{ w: number; h: number }> {
  const size = Math.max(14, Math.round(style.fontSize * 0.36));
  const pad = Math.ceil(size * 0.3);
  const text = "editin-live";
  const w = (Math.ceil(font.measure(text, size)) + 2 * pad + 1) & ~1;
  const h = (Math.ceil(size * 1.3) + 2 * pad) & ~1;
  const r = new Raster(w, h);
  font.drawText(r, text, size, pad, pad + size * 0.95);
  const fill = r.coverage();
  const outline = dilate(fill, w, h, Math.max(1, size * 0.08), [0, 0, w, h]);
  const px = compose(w, h, outline, [0, 0, 0], 0.5, [{ mask: fill, rgb: [255, 255, 255] }]);
  // Make the mark a little see-through.
  for (let i = 3; i < px.length; i += 4) px[i] = Math.round(px[i]! * 0.8);
  await writeFile(file, encodePng(w, h, px));
  return { w, h };
}
