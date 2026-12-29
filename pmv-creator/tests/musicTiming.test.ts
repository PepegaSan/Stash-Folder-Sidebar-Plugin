import { describe, expect, it } from "vitest";
import { computePeaks, detectSongGrid, detectTempo } from "../src/audio/analysis";
import { mulberry32 } from "../src/generator/random";
import { type CutOptions, analyzeBeats, peaksEnergy, planCuts } from "../src/generator/rhythm";

const grid = { bpm: 120, offset: 0, beatsPerBar: 4 };
const auto: CutOptions = { mode: "auto", pace: "normal", every: 2, pattern: [], onGrid: true, minBeats: 0, maxBeats: 0 };
const sr = 24000;

/** Constant background, short percussive tones and optional offbeat noise. No recorded music needed. */
function pulses(bpm: number, offset: number, duration: number, background: number, frequency: number, offbeat = false) {
  const samples = new Float32Array(sr * duration);
  const random = mulberry32(89);
  if (background) {
    for (let i = 0; i < samples.length; i++) samples[i] = 0.45 * Math.sin((2 * Math.PI * background * i) / sr) + 0.01 * (random() - 0.5);
  }
  for (let t = offset; t < duration; t += 60 / bpm) {
    const first = Math.round(t * sr);
    for (let j = 0; j < sr * 0.08 && first + j < samples.length; j++) {
      samples[first + j] += (offbeat ? 0.4 : 0.08) * Math.sin((2 * Math.PI * frequency * j) / sr) * Math.exp(-j / (sr * 0.04));
      const hat = first + j + Math.round((30 * sr) / bpm);
      if (offbeat && hat < samples.length) samples[hat] += (random() - 0.5) * Math.exp(-j / (sr * 0.006));
    }
  }
  return samples;
}

describe("musical timing", () => {
  it("does not iterate over invalid tempo grids or unbounded ranges", () => {
    const beats = analyzeBeats(grid, 0, 3);
    for (const bpm of [-1, 0, NaN, 1e15, Infinity]) {
      const invalid = { ...grid, bpm };
      expect(analyzeBeats(invalid, 0, 3)).toEqual([]);
      expect(planCuts(beats, invalid, 0, 3, auto)).toEqual([]);
    }
    expect(analyzeBeats(grid, 0, Infinity)).toEqual([]);
    expect(analyzeBeats({ ...grid, offset: 1e23 }, 0, 3)).toEqual([]);
  });

  it("drops sub-frame pattern steps without stalling on a nonzero beat or discarding valid steps", () => {
    const beats = analyzeBeats(grid, 5, 8);
    const starts = (pattern: number[], fps = 30) => planCuts(beats, grid, 5, 8, { ...auto, mode: "pattern", pattern }, [], fps).map((s) => s.start);
    expect(starts([1e-20, 0.000001])).toEqual([5, 6, 7]);
    expect(starts([0.02, 0.5, Infinity, 1, NaN])).toEqual([5, 5.25, 5.75, 6, 6.5, 6.75, 7.25, 7.5]);
    expect(starts([0.02, 0.5], 120)[1]).toBeCloseTo(5.01);
    expect(starts([1 / 15])).toHaveLength(90);
  });

  it("rejects silence, a sustained tone and a single hit instead of inventing a pulse", () => {
    const samples = new Float32Array(sr * 8);
    expect(detectTempo(samples, sr)).toBeNull();
    samples[sr] = 1;
    expect(detectTempo(samples, sr)).toBeNull();
    for (let i = 0; i < samples.length; i++) samples[i] = 0.2 * Math.sin((2 * Math.PI * 56 * i) / sr);
    expect(detectTempo(samples, sr)).toBeNull();
  });

  it.each([[90, 56, 1500], [165, 431, 85]])("finds %i BPM even under a louder sustained tone", (bpm, background, frequency) => {
    const result = detectTempo(pulses(bpm, 0.235, 30, background, frequency), sr)!;
    expect(Math.abs(result.bpm - bpm)).toBeLessThan(0.1);
    expect(Math.abs(result.offset - 0.235)).toBeLessThan(0.012);
    expect(result.confidence).toBeGreaterThan(1.5);
  });

  it.each([82, 168])("separates the %i BPM bass pulse from alternating hi-hats", (bpm) => {
    const result = detectTempo(pulses(bpm, 0.235, 30, 0, 85, true), sr)!;
    expect(Math.abs(result.bpm - bpm)).toBeLessThan(0.1);
    expect(Math.abs(result.offset - 0.235)).toBeLessThan(0.012);
  });

  it("searches beyond a silent intro and translates the detected phase through trim and placement", () => {
    const mono = pulses(120, 132.235, 160, 0, 180);
    const result = detectSongGrid({ mono, duration: 160, sampleRate: sr, peaks: computePeaks(mono, sr), peaksPerSecond: 200 }, 2.17, 1.53)!;
    expect(result.bpm).toBe(120);
    expect(Math.abs(result.offset - 0.375)).toBeLessThan(0.012);
  });

  it("chooses a rhythmic section over a louder sustained bass intro", () => {
    const mono = pulses(120, 120.135, 160, 0, 80);
    for (let i = 0; i < 120 * sr; i++) mono[i] = 0.5 * Math.sin((2 * Math.PI * 56 * i) / sr);
    const result = detectSongGrid({ mono, duration: 160, sampleRate: sr, peaks: computePeaks(mono, sr), peaksPerSecond: 200 }, 0)!;
    expect(result.bpm).toBe(120);
    expect(Math.abs(result.offset - 0.135)).toBeLessThan(0.012);
  });

  it("keeps trimmed and off-range material out of beat energies", () => {
    const energy = peaksEnergy(new Float32Array([1, 1, 0.2, 0.2, 1, 1]), 2, { sourceIn: 1, start: 5 });
    expect(energy(4, 5)).toBe(0);
    expect(energy(4.5, 5.25)).toBeCloseTo(0.2);
    const legacy = peaksEnergy(new Float32Array([1, 1, 0.2, 0.2, 1, 1]), 2, { sourceIn: 1, start: 5 }, true);
    expect(legacy(4, 5)).toBe(1);
    const sampled: number[][] = [];
    analyzeBeats({ ...grid, offset: 0.3 }, 0, 0.9, (a, b) => { sampled.push([a, b]); return 0; });
    expect(sampled).toEqual([[0, 0.3], [0.3, 0.8], [0.8, 0.9]]);
  });

  it("uses the movement demand over a hold, giving its first beat extra weight", () => {
    const beats = analyzeBeats(grid, 0, 2).map((b, i) => ({ ...b, e: i === 0 ? 1 : 0 }));
    const slots = planCuts(beats, grid, 0, 2, { ...auto, minBeats: 4 });
    expect(slots).toHaveLength(1);
    expect(slots[0].energy).toBeCloseTo(0.55);
  });

  it("keeps compressed tracks stable and a single spike from stealing the real drop", () => {
    const limited = analyzeBeats(grid, 0, 16, (t) => 0.95 + 0.002 * Math.sin(2 * t));
    expect(limited.every((b) => b.e > 0.4 && b.e < 0.6 && !b.drop)).toBe(true);
    const beats = analyzeBeats(grid, 0, 16, (t) => t === 6 || t >= 8 ? 1 : 0.1);
    expect(beats.find((b) => b.t === 6)?.attack).toBe(1);
    expect(beats.filter((b) => b.drop).map((b) => b.t)).toEqual([8]);
  });

  it("uses the chosen meter for full-bar holds and the four-bar drop cooldown", () => {
    const triple = { ...grid, beatsPerBar: 3 };
    const beats = analyzeBeats(triple, 0, 15, (t) => (t >= 3 && t < 6) || t >= 9 ? 1 : 0.1);
    expect(beats.filter((b) => b.drop).map((b) => b.t)).toEqual([3, 9]);
    const slots = planCuts(beats, triple, 0, 15, auto);
    expect(slots.filter((s) => s.start < 3).map((s) => s.duration)).toEqual([1.5, 1.5]);
  });

  it("looks ahead to a drop so a preceding cut cannot block it with the minimum duration", () => {
    const beats = analyzeBeats(grid, 0, 12, (t) => t >= 4.5 ? 1 : 0.1);
    const slots = planCuts(beats, grid, 0, 12, { ...auto, minBeats: 2, maxBeats: 5 });
    expect(slots.some((s) => s.start === 4.5 && s.drop)).toBe(true);
    expect(slots.every((s) => s.duration >= 1 && s.duration <= 2.5)).toBe(true);
  });

  it("balances the tail, preserves mandatory changes and covers the range without fragments", () => {
    const beats = analyzeBeats(grid, 0, 16.02, () => 1);
    const slots = planCuts(beats, grid, 0, 16.02, { ...auto, minBeats: 2, maxBeats: 4 }, [5.5]);
    expect(slots.some((s) => s.start === 5.5)).toBe(true);
    expect(slots.every((s) => s.duration >= 1 && s.duration <= 2)).toBe(true);
    expect(slots.reduce((sum, s) => sum + s.duration, 0)).toBeCloseTo(16.02);
  });
});
