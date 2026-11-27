import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseDownloadOutput } from "./edit.js";

const dir = "/tmp/out/.work";

describe("parseDownloadOutput", () => {
  it("reads the title and the path from their own lines", () => {
    const out = `T "Me at the zoo"\nF ${JSON.stringify(join(dir, "source.mp4"))}\n`;
    expect(parseDownloadOutput(out, dir)).toEqual({ title: "Me at the zoo", path: join(dir, "source.mp4") });
  });

  it("keeps a tab or a new line in the title out of the path", () => {
    const title = "Talk\t/etc/passwd\nF \"/etc/passwd\"";
    const out = `T ${JSON.stringify(title)}\nF ${JSON.stringify(join(dir, "source.mp4"))}\n`;
    expect(parseDownloadOutput(out, dir)).toEqual({ title, path: join(dir, "source.mp4") });
  });

  it("refuses a path outside the work folder", () => {
    expect(parseDownloadOutput(`T "x"\nF "/etc/passwd"\n`, dir).path).toBeNull();
    expect(parseDownloadOutput(`F ${JSON.stringify(join(dir, "..", "..", "secret.mp4"))}\n`, dir).path).toBeNull();
  });

  it("gives null when yt-dlp prints no path", () => {
    expect(parseDownloadOutput("", dir)).toEqual({ title: null, path: null });
  });
});
