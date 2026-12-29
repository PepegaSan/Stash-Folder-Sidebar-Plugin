import { describe, expect, it } from "vitest";
import { buildRenderPlan } from "../src/export/renderPlan";
import { effectFrame, effectTimeline, type EffectTimeline } from "../src/fx/timeline";
import { DEFAULT_EFFECTS, EFFECTS, withEffects } from "../src/model/effects";
import { createPicture } from "../src/model/pictures";
import { migrateProject } from "../src/model/project";
import { Compositor } from "../src/ui/preview/compositor";
import { clip, project } from "./helpers";

const song = (t: number) => t >= 8 - 1e-6 ? 1 : 0.1;

function denseCut(musical: boolean) {
  const p = project(Array.from({ length: 64 }, (_, k) => clip(String(1 + k % 2), k / 2, 0.5)));
  p.effects = { ...withEffects(DEFAULT_EFFECTS, EFFECTS), words: "GO, MORE", musical };
  return p;
}

function accentsAt(tl: EffectTimeline, t: number) {
  const f = effectFrame(tl, t);
  return [f.shake, f.strobe, f.glitch, f.tunnel, f.invert, f.rgb, f.echo, f.text, f.flash].filter(Boolean).length;
}

describe("musical effects", () => {
  it("replaces a pile-up at the drop with one accent and spaces out loud cuts", () => {
    const original = effectTimeline(denseCut(false), song)!;
    const musical = effectTimeline(denseCut(true), song)!;
    expect(accentsAt(original, 8)).toBe(8);
    expect(accentsAt(musical, 8)).toBe(1);
    const frames = Array.from({ length: 960 }, (_, f) => f / 30);
    expect(Math.max(...frames.map((t) => accentsAt(musical, t)))).toBe(1);
    const starts = [
      ...[musical.shakes, musical.strobes, musical.inverts, musical.echoes, musical.glitches].flatMap((a) => a.map((e) => e.t0)),
      ...[musical.tunnels, musical.texts, musical.rgb, musical.flashes].flatMap((a) => a.map((e) => e.t)),
      ...musical.stutters,
    ].sort((a, b) => a - b);
    expect(starts.length).toBeGreaterThan(8);
    expect(starts.every((t, i) => !i || Math.round((t - starts[i - 1]) * 30) >= 23)).toBe(true);
    expect(musical.rgb.length).toBeGreaterThan(0);
    expect(musical.shakes.length).toBeGreaterThan(0);
    expect(musical.pulses.filter((x) => !x.ease).map((x) => x.t)).toEqual(musical.stutters);
    expect(musical.hue).toEqual(original.hue);
    expect(musical.glow).toEqual(original.glow);
    expect(musical.pulses.find((x) => x.t === 8)?.a).toBe(original.pulses.find((x) => x.t === 8)?.a);
    expect(musical.pulses.find((x) => x.t === 8.5)!.a).toBeLessThan(original.pulses.find((x) => x.t === 8.5)!.a);
  });

  it("responds to an off-bar energy attack inside a long shot, without adding disabled effects", () => {
    const p = project([clip("1", 0, 32)]);
    const attacks = (t: number) => (t === 4 || t === 5.5 || t >= 12 ? 1 : 0.1);
    p.effects = { ...DEFAULT_EFFECTS, rgb: true };
    const old = effectTimeline(p, attacks)!;
    p.effects.musical = true;
    const tl = effectTimeline(p, attacks)!;
    expect(effectFrame(old, 5.5).rgb).toBe(0);
    expect(effectFrame(tl, 5.5).rgb).toBeGreaterThan(0);
    expect(tl.strobes).toEqual([]);
    expect(tl.shakes).toEqual([]);
    expect(tl.pulses).toEqual([]);
    expect(tl.rgb.every((x) => x.t === 5.5 || x.t % 2 === 0)).toBe(true);
  });

  it("keeps image flashes clear, including tails from a previous beat, at fractional frame rates", () => {
    const p = project([clip("1", 0, 32)]);
    p.output.fps = 29.97;
    p.effects = { ...DEFAULT_EFFECTS, musical: true, tunnel: true, text: true, words: "Go", rgb: true };
    const before = effectTimeline(p, song)!;
    expect(accentsAt(before, 8.25)).toBe(1);
    p.pictures = [createPicture("flash", 8.2, 2.5, ["1"])];
    const after = effectTimeline(p, song)!;
    for (let frame = Math.round(8.2 * after.fps); frame < Math.round(10.7 * after.fps); frame++) {
      expect(accentsAt(after, frame / after.fps)).toBe(0);
    }
    expect(after.rgb.some((event) => event.t > 10.7)).toBe(true);
  });

  it("uses a white cut as the accent and reveals the title after it, without a second white flash", () => {
    const p = project([clip("1", 0, 8), clip("2", 8, 24, { transitionIn: { type: "fadewhite", duration: 0.15 } })]);
    p.effects = { ...DEFAULT_EFFECTS, musical: true, text: true, words: "GO", strobe: true, invert: true };
    const tl = effectTimeline(p, song)!;
    for (let frame = 238; frame < 243; frame++) expect(accentsAt(tl, frame / 30)).toBe(0);
    expect(effectFrame(tl, 243 / 30).text?.word).toBe("GO");
    const transition = buildRenderPlan(p, tl).plan.pieces.find((piece) => piece.kind === "xfade")!;
    expect(transition.frames).toBe(5);
    expect(transition.fx?.strobe).toBeUndefined();
  });

  it("counts every other loud bar in the project's meter, preserving the legacy eight-beat pattern", () => {
    const p = project([clip("1", 0, 15)]);
    p.beatGrid.beatsPerBar = 3;
    p.effects = { ...DEFAULT_EFFECTS, invert: true };
    const music = (t: number) => t >= 3 ? 1 : 0.1;
    expect(effectTimeline(p, music)!.inverts.map((x) => x.t0)).toEqual([3, 4, 8, 12]);
    p.effects.musical = true;
    expect(effectTimeline(p, music)!.inverts.map((x) => x.t0)).toEqual([3, 6, 9, 12]);
  });

  it("keeps a title off a fade made possible by a preceding stutter at the source's end", () => {
    const p = project([
      clip("1", 0, 8, { sourceIn: 92 }),
      clip("2", 8, 24, { sourceIn: 0, transitionIn: { type: "fadeblack", duration: 0.15 } }),
    ]);
    p.effects = { ...DEFAULT_EFFECTS, musical: true, text: true, words: "GO", stutter: true };
    const tl = effectTimeline(p, (t) => t < 4 || t >= 8 ? 1 : 0.1)!;
    expect(tl.stutters.some((t) => t < 4)).toBe(true);
    const transition = buildRenderPlan(p, tl).plan.pieces.find((piece) => piece.kind === "xfade")!;
    expect(transition.frames).toBe(3);
    expect(transition.fx?.text).toBeUndefined();
    expect(effectFrame(tl, 8).text).toBeNull();
    expect(effectFrame(tl, 243 / 30).text?.word).toBe("GO");
  });

  it("preserves old projects and the selected pulse grid, even without audio analysis", () => {
    const p = denseCut(false);
    delete p.effects.musical;
    const migrated = migrateProject(p);
    expect(migrated.effects.musical).toBe(false);
    expect(effectTimeline(migrated, song)).toEqual(effectTimeline(p, song));
    p.effects = { ...DEFAULT_EFFECTS, zoom: true, pulseOn: "bar", musical: true };
    expect(effectTimeline(p)!.pulses.map((x) => x.t)).toEqual(Array.from({ length: 16 }, (_, k) => 2 * k));
  });

  it("replays the original drop timing of a saved project until musical timing is enabled", () => {
    const p = migrateProject({ ...project([clip("1", 0, 16)]), effects: { tunnel: true, zoom: true } });
    const music = (t: number) => t === 4 || t >= 12 ? 1 : 0.1;
    // The old detector classified even a single loud beat as a drop, then waited 16 beats.
    const legacy = effectTimeline(p, music)!;
    expect(legacy.tunnels.map((tunnel) => tunnel.t)).toEqual([4, 12]);
    expect(effectFrame(legacy, 4).zoom).toBeCloseTo(1.2);
    p.effects.musical = true;
    const musical = effectTimeline(p, music)!;
    expect(musical.tunnels.map((tunnel) => tunnel.t)).toEqual([12]);
    expect(effectFrame(musical, 4).zoom).toBeLessThan(1.1);
  });

  it("sends the same deterministic accent frames to the compositor and render plan", () => {
    const p = denseCut(true);
    const tl = effectTimeline(p, song)!;
    expect(effectTimeline(p, song)).toEqual(tl);
    const { plan } = buildRenderPlan(p, tl);
    let frame = 0;
    for (const piece of plan.pieces) {
      const { fx } = piece;
      for (let i = 0; i < piece.frames; i++, frame++) {
        const preview = effectFrame(tl, frame / tl.fps);
        expect(fx?.rgb?.[i] ?? 0).toBeCloseTo(preview.rgb, 5);
        expect(fx?.echo?.[i] ?? 0).toBeCloseTo(preview.echo, 4);
        expect(fx?.strobe?.some(([a, b]) => a <= i && i < b) ?? false).toBe(preview.strobe);
      }
    }
    expect(frame).toBe(960);
  });

  it("draws the rendered zoom even when the preview clock is near the end of a fractional-rate frame", () => {
    const p = project([clip("1", 0, 4)]);
    p.output.fps = 29.97;
    p.effects = { ...DEFAULT_EFFECTS, musical: true, zoom: true };
    const tl = effectTimeline(p)!;
    const zoom = buildRenderPlan(p, tl).plan.pieces[0].fx!.zoom!;
    let drawn = 1;
    const ctx = { save() {}, restore() {}, fillRect() {}, translate() {}, scale(x: number) { drawn = x; } };
    const canvas = { width: 640, height: 360, getContext: () => ctx } as unknown as HTMLCanvasElement;
    const compositor = new Compositor(canvas);
    const view = { layers: [], wash: { alpha: 0, color: "" }, layout: null };
    for (const t of [0, 0.9, 1, 1.9]) {
      compositor.draw(view, null, { tl, t: t / tl.fps });
      expect(drawn).toBeCloseTo(zoom[Math.floor(t)], 5);
    }
  });
});
