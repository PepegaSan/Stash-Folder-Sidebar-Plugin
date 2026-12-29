import { describe, expect, it } from "vitest";
import { markerRange } from "../src/culling/culling";
import { type FillOptions, fillSlots } from "../src/generator/assemble";
import { defaultSettings } from "../src/generator/generate";
import type { MaterialItem } from "../src/generator/material";
import { type SpeedSpot, makePercentile, speedSpotFromFrames } from "../src/generator/motion";
import type { Slot } from "../src/generator/rhythm";
import { clip, project } from "./helpers";

const item = (id: string, start = 0, end = 120, marker = false): MaterialItem => ({
  snippet: { id: "sn-" + id, sceneId: id, markerId: marker ? "m-" + id : null, in: start, out: end, label: id, tags: [] },
  performers: [], fixedStart: marker,
});
const slot = (energy: number, duration = 1): Slot => ({ start: 0, duration, energy, downbeat: true, drop: false, phrase: false, progress: 0 });
const generate = (pool: MaterialItem[], slots: Slot[], speedMaps: Record<string, SpeedSpot[]>, patch: Partial<FillOptions> = {}) => {
  const settings = defaultSettings("t");
  return fillSlots(project(), slots, slots.map(() => 0), [pool], { seed: 7, ...settings.select, ...settings.style, paceMatch: true, ...patch },
    { speedMaps, speedPct: makePercentile(Object.values(speedMaps).flatMap((map) => map.filter((x) => (x.quality ?? 1) >= 0.15).map((x) => x.speed))) });
};

describe("motion-aware scene selection", () => {
  it("can match a late sample by ending the clip exactly at the source boundary", () => {
    const map = { source: [{ t: 0, len: 1, speed: 2 }, { t: 8, len: 1, speed: 40 }] };
    expect(generate([item("source", 0, 10)], [slot(1, 4)], map)[0].sourceIn).toBe(6);
  });

  it("reduces motion mismatch across seeds while using fresh, distant sections even at full variance", () => {
    // Both samples in each ten-second section agree. A random section would often lose the right pace.
    const map = Array.from({ length: 24 }, (_, i) => ({ t: i * 5 + 1, len: 4, speed: Math.floor(i / 2) % 2 ? 40 : 2 }));
    const slots = Array.from({ length: 12 }, (_, i) => ({ ...slot(i % 2 ? 0.9 : 0.1), start: i }));
    const pool = [item("source")];
    let autoMismatch = 0, plainMismatch = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const run = (paceMatch: boolean) => generate(pool, slots, { source: map }, { seed, paceMatch, variance: 100 }).map((c) => c.sourceIn);
      const auto = run(true), plain = run(false);
      expect(auto).toEqual(run(true));
      expect(new Set(auto).size).toBe(slots.length);
      for (let i = 1; i < auto.length; i++) expect(Math.abs(auto[i] - auto[i - 1])).toBeGreaterThanOrEqual(120 * 0.18 - 1e-6);
      const mismatches = (starts: number[]) => starts.filter((start, i) => (map[Math.floor(start / 5)].speed > 20) !== (slots[i].energy > 0.5)).length;
      autoMismatch += mismatches(auto);
      plainMismatch += mismatches(plain);
    }
    expect(plainMismatch).toBeGreaterThan(35);
    expect(autoMismatch).toBeLessThan(plainMismatch * 0.2);
  });

  it("compares the whole measured passage, not just a fast opening frame", () => {
    const map = (speeds: number[]) => speeds.map((speed, i) => ({ t: i, len: 1, speed }));
    const measurements = { opening: map([60, 0, 0, 0]), sustained: map([45, 50, 50, 50]) };
    const pool = [item("opening", 0, 4), item("sustained", 0, 4)];
    expect(generate(pool, [slot(1, 4)], measurements)[0].sceneId).toBe("sustained");
    expect(generate(pool, [slot(1, 1)], measurements)[0].sceneId).toBe("opening");
  });

  it("balances a small pool by musical section instead of forcing the same scene rotation forever", () => {
    const pool = Array.from({ length: 8 }, (_, i) => item("scene-" + i));
    const maps = Object.fromEntries(pool.map(({ snippet }, i) => [snippet.sceneId,
      Array.from({ length: 12 }, (_, j) => ({ t: j * 10, len: 1, speed: i < 4 ? 2 : 30 }))]));
    const slots = Array.from({ length: 32 }, (_, i) => ({ ...slot(Math.floor(i / 8) % 2), start: i }));
    const picks = generate(pool, slots, maps);
    const ids = picks.map((c) => c.sceneId);
    const wrong = picks.filter((c, i) => (maps[c.sceneId][0].speed > 10) !== (slots[i].energy > 0.5));
    expect(wrong.length).toBeLessThan(4);
    for (let i = 1; i < ids.length; i++) expect(ids[i]).not.toBe(ids[i - 1]);
    for (const { snippet } of pool) {
      const count = ids.filter((id) => id === snippet.sceneId).length;
      expect(count).toBeGreaterThanOrEqual(3);
      expect(count).toBeLessThanOrEqual(5);
    }
  });

  it("favours movement on a drop and preserves the exact marker in-point", () => {
    const pool = [item("medium", 5, 10, true), item("strong", 10, 15, true)];
    const speedMaps = { medium: [{ t: 4.9, len: 1, speed: 13 }], strong: [{ t: 10.1, len: 1, speed: 30 }],
      context: [1, 4, 7, 9, 21, 28].map((speed, i) => ({ t: i, len: 1, speed })) };
    expect(generate(pool, [slot(0.6)], speedMaps)[0]).toMatchObject({ sceneId: "medium", sourceIn: 5 });
    expect(generate(pool, [{ ...slot(0.6), drop: true }], speedMaps)[0]).toMatchObject({ sceneId: "strong", sourceIn: 10 });
  });

  it("distinguishes blank footage from a usable still and rejects a cut as a motion sample", () => {
    const blank = new Uint8Array(64 * 36);
    const texture = Uint8Array.from(blank, (_, i) => (i * 13) % 255);
    const sample = (frames: Uint8Array[], t0: number) => speedSpotFromFrames({ w: 64, h: 36, fps: 15, t0, frames });
    const dark = sample(Array(15).fill(blank), 10)!;
    const still = sample(Array(15).fill(texture), 60)!;
    expect(dark).toEqual({ t: 10, len: 1, speed: 0, quality: 0 });
    expect(still).toMatchObject({ t: 60, len: 1, speed: 0, quality: 1 });
    expect(sample([...Array(8).fill(blank), ...Array(7).fill(texture)], 2)).toBeNull();
    expect(generate([item("source")], [slot(0)], { source: [dark, still] })[0].sourceIn).toBe(60);
  });

  it("saves short markers for short slots without requiring any expensive motion analysis", () => {
    for (let seed = 0; seed < 10; seed++) {
      const clips = generate([item("short", 0, 0.5, true), item("long", 0, 4, true)],
        [slot(0.1, 4), { ...slot(0.9, 0.5), start: 4 }], {}, { seed, paceMatch: false });
      expect(clips.map((c) => [c.sceneId, c.speed])).toEqual([["long", 1], ["short", 1]]);
    }
  });

  it("respects explicit starts, continuations and the song-progress window even when a faster spot exists elsewhere", () => {
    const pool = [item("source", 10, 110)];
    const slots = [slot(1), { ...slot(1), start: 1 }];
    const map = { source: [10, 11, 50, 90].map((t, i) => ({ t, len: 1, speed: i })) };
    expect(generate(pool, slots, map, { offset: "start" }).map((c) => c.sourceIn)).toEqual([10, 10]);
    expect(generate(pool, slots, map, { offset: "continue" }).map((c) => c.sourceIn)).toEqual([10, 11]);
    expect(generate(pool, [{ ...slot(1), progress: 0.5 }], map, { followTimeline: true })[0].sourceIn).toBe(50);
  });

  it("retains the original seeded picks if the selected pool has no measurements", () => {
    const pool = [item("a"), item("b"), item("c")];
    const slots = Array.from({ length: 10 }, (_, i) => ({ ...slot(i % 2), start: i }));
    for (const variance of [0, 50, 100]) for (const offset of ["random", "start", "continue"] as const) {
      for (const followTimeline of [false, true]) {
        const run = (paceMatch: boolean) => generate(pool, slots, {}, { paceMatch, variance, offset, followTimeline }).map((c) => [c.sceneId, c.sourceIn]);
        expect(run(true)).toEqual(run(false));
      }
    }
  });
});

describe("source and slot boundaries", () => {
  it("does not extend a short explicit marker or a point marker at the file end", () => {
    const marker = { id: "m", title: "", seconds: 5, end_seconds: 5.05, primary_tag: { id: "t", name: "" },
      tags: [], screenshot: null, preview: null, stream: null };
    expect(markerRange(marker, 100, 8)).toEqual([5, 5.05]);
    expect(markerRange({ ...marker, seconds: 99.96, end_seconds: null }, 100, 8)).toEqual([99.96, 100]);
    expect(markerRange({ ...marker, seconds: 101, end_seconds: null }, 100, 8)).toEqual([100, 100]);
  });

  it("clips stale ranges to the file before choosing speed, never moving before a marker", () => {
    const marker = item("1", 99, 110, true);
    const clips = generate([marker], [slot(1, 4)], {});
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({ sourceIn: 99, duration: 4, speed: 0.25 });
    expect(marker.snippet.out).toBe(110);
    expect(generate([item("1", 102, 110, true)], [slot(1, 4)], {})).toEqual([]);
  });

  it("uses the shortest playable subdivision when only very short markers exist", () => {
    const clips = generate([item("1", 10, 10.1, true)], [slot(1, 4)], {}, { transitionOn: "cut" });
    expect(clips.map((c) => c.start)).toEqual([0, 1, 2, 3]);
    for (const c of clips) expect(c).toMatchObject({ duration: 1, sourceIn: 10, speed: 0.1, transitionIn: null });
  });

  it("selects a playable source beyond the queue lookahead even if it must be reused", () => {
    const pool = [...Array.from({ length: 25 }, (_, i) => item("short-" + i, 0, 0.1, true)), item("long", 0, 10)];
    const clips = generate(pool, [slot(1, 4), { ...slot(1, 4), start: 4 }], {}, { variance: 0, order: "source" });
    expect(clips.map((c) => c.sceneId)).toEqual(["long", "long"]);
  });

  it("fills both sides of a pin covering the middle of a slot without changing its stage", () => {
    const settings = defaultSettings("t");
    const pin = clip("1", 0.7, 0.5, { pinned: true });
    const clips = fillSlots(project(), [slot(1, 2), { ...slot(0), start: 2 }], [1, 0], [[item("2")], [item("3")]],
      { seed: 7, ...settings.select, ...settings.style, transitionOn: "cut" }, { speedMaps: {}, speedPct: () => null }, [pin]);
    expect(clips.map((c) => [c.sceneId, c.start, c.duration])).toEqual([["3", 0, 0.7], ["3", 1.2, 0.8], ["2", 2, 1]]);
    expect(clips[1].transitionIn).toBeNull();
  });
});
