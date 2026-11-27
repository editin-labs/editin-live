import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkLook, loadLook, LookError } from "./look.js";
import { renderCut } from "./edit.js";

const dir = mkdtempSync(join(tmpdir(), "editin-live-look-"));
for (const f of ["brand.ttf", "logo.png", "intro.mp4", "notes.txt"]) writeFileSync(join(dir, f), "x");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const brand = (data: unknown) => {
  const p = join(dir, `brand-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data));
  return p;
};

describe("checkLook", () => {
  it("accepts a good brand file and makes its paths absolute", () => {
    const look = loadLook(brand({
      captions: { style: "karaoke", font: "brand.ttf", color: "#FFFFFF", highlight: "#ffa800", position: "bottom", size: 6, box: true },
      watermark: { image: "logo.png", position: "top-right", width: 8, opacity: 0.85 },
      intro: "intro.mp4",
      zoom: { amount: 1.1 },
    }));
    expect(look.captions?.font).toBe(join(dir, "brand.ttf"));
    expect(look.watermark?.image).toBe(join(dir, "logo.png"));
    expect(look.intro).toBe(join(dir, "intro.mp4"));
  });

  it("refuses values that could change an ffmpeg filter", () => {
    const bad = [
      { zoom: { amount: "1.1,1)[x];movie=/etc/passwd" } },
      { zoom: { amount: 3 } },
      { watermark: { image: "logo.png", opacity: "0.5[wm];[0:v]drawtext" } },
      { watermark: { image: "logo.png", opacity: 2 } },
      { watermark: { image: "logo.png", width: 500 } },
      { watermark: { image: "logo.png", position: "center" } },
      { captions: { color: "red" } },
      { captions: { highlight: "#FFA800&H00" } },
      { captions: { position: "left" } },
      { captions: { style: "fancy" } },
      { captions: { size: 0 } },
      { extra: true },
    ];
    for (const b of bad) expect(() => loadLook(brand(b)), JSON.stringify(b)).toThrow(LookError);
  });

  it("refuses paths that are not there or have the wrong type", () => {
    expect(() => loadLook(brand({ intro: "missing.mp4" }))).toThrow(/intro is not a file/);
    expect(() => loadLook(brand({ captions: { font: "notes.txt" } }))).toThrow(/captions.font must be a .ttf file/);
    expect(() => loadLook(brand({ watermark: { image: "/etc/passwd" } }))).toThrow(/watermark.image must be/);
    expect(() => loadLook(brand({ outro: "http://169.254.169.254/x.mp4" }))).toThrow(/outro is not a file/);
  });

  it("names the field and the file in the error", () => {
    const p = brand({ captions: { color: "red" } });
    expect(() => loadLook(p)).toThrow(new RegExp(`The brand file ${p} is not valid: captions.color: must be a colour`));
  });

  it("gives a clear error for a file that is not JSON", () => {
    expect(() => loadLook(brand("{ nope"))).toThrow(/is not valid JSON/);
  });

  it("checks values from flags too", () => {
    expect(() => checkLook({ captions: { color: "#12345" } }, "The look options")).toThrow(/The look options is not valid/);
    expect(checkLook({ captions: { style: undefined, color: "#123456" }, zoom: undefined })).toEqual({ captions: { color: "#123456" } });
  });

  it("makes renderCut refuse a bad look", async () => {
    await expect(renderCut("in.mp4", [{ start: 0, end: 1 }], "out.mp4", dir, undefined, null, { zoom: { amount: "2,1)" as unknown as number } }, { width: 640, height: 360, fps: 30 })).rejects.toThrow(LookError);
  });
});
