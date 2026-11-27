// WAV helpers for 16 kHz mono 16-bit PCM (what all the transcribers want).
import { open, writeFile } from "node:fs/promises";

export const SAMPLE_RATE = 16000;
/** Bytes in one second of 16 kHz mono 16-bit audio. */
export const BYTES_PER_SECOND = SAMPLE_RATE * 2;

/** A 44-byte WAV header for `dataBytes` of 16 kHz mono 16-bit PCM. */
export function wavHeader(dataBytes: number): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "ascii");
  h.writeUInt32LE(36 + dataBytes, 4);
  h.write("WAVE", 8, "ascii");
  h.write("fmt ", 12, "ascii");
  h.writeUInt32LE(16, 16); // fmt chunk size
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(SAMPLE_RATE, 24);
  h.writeUInt32LE(BYTES_PER_SECOND, 28);
  h.writeUInt16LE(2, 32); // block align
  h.writeUInt16LE(16, 34); // bits per sample
  h.write("data", 36, "ascii");
  h.writeUInt32LE(dataBytes, 40);
  return h;
}

/** Writes raw PCM as a WAV file. */
export async function writeWav(path: string, pcm: Buffer): Promise<void> {
  await writeFile(path, Buffer.concat([wavHeader(pcm.length), pcm]));
}

/** The length in seconds of a 16 kHz mono 16-bit WAV file, from its header and size. */
export async function wavSeconds(path: string): Promise<number> {
  const fh = await open(path, "r");
  try {
    const { size } = await fh.stat();
    const head = Buffer.alloc(Math.min(4096, size));
    await fh.read(head, 0, head.length, 0);
    const dataAt = findDataChunk(head);
    if (dataAt < 0) return 0;
    const declared = head.readUInt32LE(dataAt + 4);
    const onDisk = size - (dataAt + 8);
    // ffmpeg may leave the size field at 0 or 0xFFFFFFFF; then use the file size.
    const bytes = declared > 0 && declared !== 0xffffffff ? Math.min(declared, onDisk) : onDisk;
    return Math.max(0, bytes) / BYTES_PER_SECOND;
  } finally {
    await fh.close();
  }
}

function findDataChunk(buf: Buffer): number {
  let p = 12;
  while (p + 8 <= buf.length) {
    const id = buf.toString("ascii", p, p + 4);
    const len = buf.readUInt32LE(p + 4);
    if (id === "data") return p;
    p += 8 + len + (len % 2);
  }
  return -1;
}
