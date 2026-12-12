// Render: one moment to a short vertical MP4 with burned word captions, plus an SRT.
export { renderMoment, renderMomentWith, slugify, localPath, type RenderExtras, type CaptionEngine, type RenderStep } from "./render.js";
export {
  buildAss,
  buildSrt,
  clipWords,
  groupWords,
  timeLines,
  lineFrames,
  spreadWords,
  defaultCaptionStyle,
  assEscape,
  assTime,
  srtTime,
  SHORT_LINES,
  SRT_LINES,
  type CaptionLine,
  type CaptionStyle,
  type GroupOptions,
} from "./captions.js";
export { cropBox, outputSize, centerReframer, subjectReframer, pickCenter, type Reframer, type ReframeInput, type Crop, type Aspect } from "./crop.js";
export { directMedia, downloadSection, FORMAT as RENDER_FORMAT, type FetchMethod, type DirectMedia, type MediaInput } from "./fetch.js";
export { RenderError, ffmpegFilters } from "./tools.js";
// The text raster, for other tools that draw their own graphics (editin-news draws lower thirds with it).
export { TrueTypeFont, Raster, loadCaptionFont, fontCandidates } from "./font.js";
export { encodePng } from "./png.js";
export { bin, probeMedia, ffmpegError, type MediaInfo } from "./tools.js";
export { run, startProcess, stopProcess, lastErrorLine, type RunResult } from "../ingest/proc.js";
