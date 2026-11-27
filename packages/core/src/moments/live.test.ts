import { describe, expect, it } from "vitest";
import { createMomentStream } from "./live.js";
import { clip, fakeLlm, fakeSegments } from "./test-helpers.js";

describe("createMomentStream", () => {
  it("waits for a full window, then sends the newest window plus the overlap", async () => {
    const llm = fakeLlm(() => []);
    const s = createMomentStream({ llm, window: 180, overlap: 60 });
    await s.push(fakeSegments(0, 60));
    expect(llm.calls.length).toBe(0);
    await s.push(fakeSegments(60, 180));
    expect(llm.calls.length).toBe(1);
    await s.push(fakeSegments(180, 360));
    expect(llm.calls.length).toBe(2);
    const lines = [...llm.calls[1]!.matchAll(/^\[(\d+)/gm)].map((m) => Number(m[1]));
    expect(lines[0]).toBe(120); // 60 s of overlap before the new window
    expect(lines.at(-1)).toBe(355);
    expect(s.analyzedTo).toBeCloseTo(359.9);
  });

  it("gives a moment only once when two windows find it (overlap dedupe)", async () => {
    const llm = fakeLlm((lines) => (lines.includes(130) ? [clip(130, 160)] : []));
    const s = createMomentStream({ llm });
    const a = await s.push(fakeSegments(0, 180));
    const b = await s.push(fakeSegments(180, 360));
    expect(a.map((m) => m.start)).toEqual([130]);
    expect(b).toEqual([]);
    expect(s.moments.length).toBe(1);
  });

  it("drops a new moment that overlaps one already given", async () => {
    let n = 0;
    const llm = fakeLlm(() => (n++ === 0 ? [clip(100, 140)] : [clip(130, 170), clip(250, 290)]));
    const s = createMomentStream({ llm });
    await s.push(fakeSegments(0, 180));
    const b = await s.push(fakeSegments(180, 360));
    expect(b.map((m) => m.start)).toEqual([250]);
  });

  it("holds back a moment at the end of the window, then gives the longer one that the next window finds", async () => {
    let n = 0;
    const llm = fakeLlm(() => (n++ === 0 ? [clip(40, 70), clip(155, 180)] : [clip(155, 215)]));
    const s = createMomentStream({ llm });
    const a = await s.push(fakeSegments(0, 180));
    expect(a.map((m) => m.start)).toEqual([40]);
    expect(s.held.map((m) => m.start)).toEqual([155]);
    const b = await s.push(fakeSegments(180, 360));
    expect(b.map((m) => [m.start, m.end])).toEqual([[155, 214.9]]);
    expect(s.held).toEqual([]);
  });

  it("gives a held moment at the next push when the next window does not find it again", async () => {
    let n = 0;
    const llm = fakeLlm(() => (n++ === 0 ? [clip(155, 180)] : [clip(300, 330)]));
    const s = createMomentStream({ llm });
    expect(await s.push(fakeSegments(0, 180))).toEqual([]);
    const b = await s.push(fakeSegments(180, 360));
    expect(b.map((m) => m.start)).toEqual([155, 300]);
  });

  it("flush() reads the rest and gives the held moments, with no hold-back", async () => {
    let n = 0;
    const llm = fakeLlm(() => (n++ === 0 ? [clip(155, 180)] : [clip(190, 215)]));
    const s = createMomentStream({ llm });
    expect(await s.push(fakeSegments(0, 180))).toEqual([]);
    await s.push(fakeSegments(180, 215)); // too little new speech for a call
    expect(llm.calls.length).toBe(1);
    const f = await s.flush();
    expect(llm.calls.length).toBe(2);
    expect(f.map((m) => m.start)).toEqual([155, 190]);
    expect(await s.flush()).toEqual([]);
    await expect(s.push(fakeSegments(215, 400))).rejects.toThrow();
  });

  it("flush() with no new speech gives the held moments with no call", async () => {
    const llm = fakeLlm(() => [clip(155, 180)]);
    const s = createMomentStream({ llm });
    await s.push(fakeSegments(0, 180));
    const f = await s.flush();
    expect(llm.calls.length).toBe(1);
    expect(f.map((m) => m.start)).toEqual([155]);
  });

  it("reads a long VOD chunk as many windows, in order", async () => {
    const llm = fakeLlm((lines) => [clip(lines.at(-1)! - 60, lines.at(-1)! - 30)]);
    const s = createMomentStream({ llm, window: 180, overlap: 60 });
    const out = await s.push(fakeSegments(0, 900));
    expect(llm.calls.length).toBeGreaterThanOrEqual(4);
    const starts = out.map((m) => m.start);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    expect(s.costUsd).toBeCloseTo(0.001 * llm.calls.length);
  });

  it("stops at maxMoments", async () => {
    const llm = fakeLlm((lines) => [clip(lines.at(-1)! - 100, lines.at(-1)! - 70), clip(lines.at(-1)! - 60, lines.at(-1)! - 30)]);
    const s = createMomentStream({ llm, maxMoments: 3 });
    await s.push(fakeSegments(0, 180));
    await s.push(fakeSegments(180, 360));
    const calls = llm.calls.length;
    await s.push(fakeSegments(360, 540));
    expect(s.moments.length).toBe(3);
    expect(llm.calls.length).toBe(calls);
  });

  it("skips segments that it already has", async () => {
    const llm = fakeLlm(() => []);
    const s = createMomentStream({ llm });
    await s.push(fakeSegments(0, 180));
    await s.push([...fakeSegments(170, 180), ...fakeSegments(180, 360)]);
    const lines = [...llm.calls[1]!.matchAll(/^\[(\d+)/gm)].map((m) => Number(m[1]));
    expect(new Set(lines).size).toBe(lines.length);
  });
});
