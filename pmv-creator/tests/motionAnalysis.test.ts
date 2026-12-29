// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyBeatSync, buildGeneration, defaultSettings, planSequence, projectMaterialSeconds } from "../src/generator/generate";
import { FULL_ONLY } from "../src/generator/layouts";
import type { MaterialItem } from "../src/generator/material";
import { grayFrames } from "../src/stash/backend";
import { loadSpeedMaps, measureRhythms, measureScenes, samplePlan } from "../src/ui/generator/motionAnalysis";
import { clip, project } from "./helpers";

vi.mock("../src/stash/backend", () => ({ grayFrames: vi.fn() }));
vi.mock("../src/stash/queries", () => ({ previewConfig: async () => null }));

const item = (id: string, a: number, b: number, fixedStart = false): MaterialItem => ({
  snippet: { id: id + "-" + a, in: a, out: b, markerId: fixedStart ? "m" : null, label: id, sceneId: id, tags: [] },
  fixedStart, performers: [],
});
const status = () => {};
const frames = vi.mocked(grayFrames);
beforeEach(() => {
  localStorage.clear();
  frames.mockReset();
});

describe("motion analysis in the generator", () => {
  it("limits uncached samples, covers each scene first and respects the selected ranges and markers", () => {
    const p = project();
    const input = Array.from({ length: 42 }, (_, i) => {
      const id = String(i + 1);
      p.sources[id] = { ...p.sources["1"], sceneId: id };
      return item(id, 4, 17, i === 0);
    });
    const samples = samplePlan(input, { "2": [{ t: 4, len: 1, speed: 1 }] }, p.sources);
    expect(samples).toHaveLength(64);
    expect(new Set(samples.slice(0, 41).map((s) => s.id)).size).toBe(41);
    expect(samples.every((s) => s.id !== "2" && s.start >= 4 && s.start + s.duration <= 17)).toBe(true);
    expect(samples.filter((s) => s.id === "1")).toEqual([{ id: "1", start: 4, duration: 1 }]);
    expect(samplePlan(input, { "2": [{ t: 30, len: 1, speed: 1 }] }, p.sources)[1].id).toBe("2");
  });

  it("does not cache a failed preview or read original files without opt-in", async () => {
    frames.mockRejectedValueOnce(new Error("network")).mockResolvedValue({});
    const p = project();
    const a = await measureScenes([item("1", 10, 20)], p.sources, false, status);
    expect(a).toEqual({ maps: {}, total: 1, mapped: 0 });
    await loadSpeedMaps([{ id: "1", duration: 100 }], status);
    expect(frames).toHaveBeenCalledTimes(2);
    expect(frames.mock.calls.every(([batch]) => batch.every((x) => x.preview && !x.path))).toBe(true);
    expect(localStorage.length).toBe(0);
  });

  it("restores the same ordered map with a partially invalid browser cache", async () => {
    const p = project();
    const data = btoa(String.fromCharCode(...Array.from({ length: 64 * 32 * 15 }, (_, i) => (i % 64) * 4)));
    frames.mockImplementation(async (batch) => Object.fromEntries(batch.filter((x) => !x.preview).map((x) =>
      [x.key, { data, w: 64, h: 32, fps: 15, t0: x.start! }])));
    const input = [item("1", 10, 21)];
    const cold = await measureScenes(input, p.sources, true, status);
    expect(cold.mapped).toBe(1);
    expect(cold.maps["1"]).toHaveLength(4);
    localStorage.setItem(localStorage.key(1)!, "{");
    const warm = await measureScenes(input, p.sources, true, status);
    expect(warm).toEqual(cold);
    expect(frames.mock.calls[frames.mock.calls.length - 1][0]).toHaveLength(1);
  });

  it("deduplicates motion probes but keeps nearby starts separate and clamps to the source window", async () => {
    const p = project();
    const list = [clip("1", 0, 1), clip("1", 1, 1), clip("1", 2, 1, { sourceIn: 10.01 })];
    frames.mockResolvedValue({});
    await measureRhythms(list, p.sources, status, { [list[2].id]: { in: 10, out: 11.51 } });
    expect(frames.mock.calls[0][0].map((x) => [x.start, x.duration])).toEqual([[10, 2], [10.01, 1.5]]);
  });

  it("shares the preview plan and keeps exclusions for sync even with bin updates disabled", () => {
    const p = project();
    p.exclusions = [{ sceneId: "1", in: 14, out: 17, markerId: null, id: "x" }];
    const s = defaultSettings(p.tracks[1].id);
    s.style.layouts = FULL_ONLY;
    s.select.beatSync = true;
    s.target.addToBin = false;
    const range = { from: 0, to: 7 };
    const energy = (t: number) => t > 3 ? 0.9 : 0.05;
    const preview = planSequence(p, s, range, energy);
    const { result } = buildGeneration(p, s, range, { pools: [[item("1", 10, 21)]], sources: [], energy, context: { speedMaps: {}, speedPct: () => null } });
    expect(result.clips.map((c) => c.start)).toEqual(preview.slots.map((slot) => slot.start));
    for (const c of result.clips) {
      expect(c.snippetId).toBeNull();
      const bounds = result.sourceWindows![c.id];
      expect(bounds.out <= 14 || bounds.in >= 17).toBe(true);
    }
    const c = clip("1", 0, 1);
    const r = { period: 0.53, half: null, turn: 10.2, q: 0.8 };
    const sync = (out: number, rhythm = r, duration = 100) => applyBeatSync([c], { [c.id]: rhythm }, 120, () => duration, () => false, { [c.id]: { in: 10, out } });
    expect(sync(11).synced).toBe(0);
    expect(sync(12, r, 11).synced).toBe(0);
    expect(sync(12, { ...r, q: 0.1 }).synced).toBe(0);
    expect(sync(11.1).clips[0]).toMatchObject({ sourceIn: 10, speed: 1.06 });
    expect(sync(12).clips[0]).toMatchObject({ sourceIn: 10.2, speed: 1.06 });
  });

  it("prevents beat sync from crossing speed limits or consuming a kept source range", () => {
    const p = project([], [clip("1", 5, 1, { pinned: true, sourceIn: 11 })]);
    const s = defaultSettings(p.tracks[1].id);
    s.style.layouts = FULL_ONLY;
    s.select = { ...s.select, beatSync: true, variance: 100 };
    const { result } = buildGeneration(p, s, { from: 0, to: 1 }, { pools: [[item("1", 10, 14, true)]], sources: [], context: { speedMaps: {}, speedPct: () => null } });
    const first = result.clips[0];
    expect(result.sourceWindows![first.id]).toMatchObject({ out: 14, syncEnd: 11 });
    const sync = (speed: number, period: number) => applyBeatSync([{ ...first, speed }], { [first.id]: { period, half: null, turn: 10.1, q: 1 } }, 120, () => 100, () => false, speed === 1 ? result.sourceWindows : {});
    expect(sync(1, 0.53).synced).toBe(0);
    expect(sync(1, 0.5).clips[0].sourceIn).toBe(10);
    expect(sync(0.1, 0.047).clips[0].speed).toBe(0.1);
    expect(sync(10, 5.3).clips[0].speed).toBe(10);
  });

  it("counts overlapping bin ranges once and removes the excluded parts in the overview", () => {
    const p = project();
    const c = defaultSettings("v").clips;
    p.bin = [item("1", 12, 24).snippet, item("1", 15, 30).snippet];
    p.exclusions = [{ sceneId: "1", in: 20, out: 22, id: "x", markerId: null }];
    expect(projectMaterialSeconds(p, { ...c, source: "bin", materialMode: "ranges" })).toBe(16);
    expect(projectMaterialSeconds(p, { ...c, source: "bin", materialMode: "whole", skipPercent: 10 })).toBe(78);
    expect(projectMaterialSeconds(p, { ...c, source: "project", skipPercent: 10 })).toBe(238);
  });
});
