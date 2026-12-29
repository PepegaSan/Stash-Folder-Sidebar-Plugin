/**
 * Generator stage "cutting": beats with energy and drops -> beat-aligned slots.
 * The automatic pace follows the PMV Generator's table. The editor can look ahead to accents and the end.
 */
import { MAX_BPM, MIN_BPM, type AudioTrack, type BeatGrid } from "../model/project";
import { EPS, beatIndexAt, beatLength, clamp, timeOfBeat } from "../timeline/time";
import type { Shape } from "./material";

export interface BeatInfo {
  t: number;
  /** Normalised loudness of this beat, 0..1 (0.5 without music). */
  e: number;
  /** Rise since the previous beat before suppressing isolated loudness outliers. */
  attack?: number;
  /** Position in the bar (0 = the "one"). */
  pos: number;
  downbeat: boolean;
  /** First beat of a 4-bar phrase. */
  phrase: boolean;
  drop: boolean;
}

/** Raw loudness (RMS of waveform peaks) of the timeline range [t0, t1). */
export type EnergyFn = (t0: number, t1: number) => number;

export function peaksEnergy(peaks: Float32Array, peaksPerSecond: number, audio: Pick<AudioTrack, "start" | "sourceIn">, legacy = false): EnergyFn {
  return (t0, t1) => {
    // Older projects used whole waveform buckets and could include the source before its in-point.
    const start = ((legacy ? t0 - audio.start : Math.max(0, t0 - audio.start)) + audio.sourceIn) * peaksPerSecond;
    const end = (t1 - audio.start + audio.sourceIn) * peaksPerSecond;
    const i0 = Math.max(0, legacy ? Math.floor(start) : start);
    const i1 = Math.min(peaks.length, legacy ? Math.ceil(end) : end);
    if (i1 <= i0) return 0;
    let s = 0;
    for (let i = Math.floor(i0); i < i1; i++) {
      const fraction = Math.min(i1, i + 1) - Math.max(i0, i);
      s += peaks[i] * peaks[i] * fraction;
    }
    return Math.sqrt(s / (i1 - i0));
  };
}

// The generator preview also runs while the user is editing grid settings.
function validRange(grid: BeatGrid, from: number, to: number): boolean {
  return grid.bpm >= MIN_BPM && grid.bpm <= MAX_BPM && Number.isInteger(grid.beatsPerBar) && grid.beatsPerBar >= 1 && grid.beatsPerBar <= 16 &&
    to > from + EPS && Number.isSafeInteger(Math.floor(beatIndexAt(from, grid))) && Number.isSafeInteger(Math.ceil(beatIndexAt(to, grid)));
}

/** Beats in [from, to). Scale to the song's dynamics, with headroom for quiet and compressed tracks. */
export function analyzeBeats(grid: BeatGrid, from: number, to: number, energy?: EnergyFn, legacy = false): BeatInfo[] {
  if (!validRange(grid, from, to)) return [];
  const bpb = grid.beatsPerBar;
  const first = beatIndexAt(from, grid);
  const idx: number[] = [];
  for (let b = Math.abs(first - Math.round(first)) < 1e-6 ? Math.round(first) : first; timeOfBeat(b, grid) < to - EPS; b = Math.floor(b + 1 + 1e-9)) idx.push(b);
  // less than half a beat before the first full one joins it – no cut a few milliseconds into the range
  const lead = idx.length > 1 && idx[1] - idx[0] < 0.5;
  if (lead) idx.shift();
  const at = (i: number) => (i === 0 && lead ? from : timeOfBeat(idx[i], grid));

  const rawE = idx.map((b, i) => {
    const end = legacy ? timeOfBeat(b, grid) + beatLength(grid) : i + 1 < idx.length ? at(i + 1) : to;
    const v = energy?.(at(i), end) ?? 0;
    return Number.isFinite(v) ? Math.max(0, v) : 0;
  });
  const sorted = [...rawE].sort((a, b) => a - b);
  const lo = sorted[Math.floor(0.1 * (sorted.length - 1))] ?? 0;
  const hi = sorted[Math.floor(0.9 * (sorted.length - 1))] ?? 0;
  const middle = (lo + hi) / 2;
  // Avoid turning a one-percent fluctuation in a heavily limited track into a full-range jump.
  const spread = Math.max(hi - lo, middle * 0.25, 1e-6);
  const raw = rawE.map((v) => {
    if (!energy) return 0.5;
    if (legacy) return hi - lo > 1e-9 ? clamp((v - lo) / (hi - lo), 0, 1) : 0.5;
    return v <= 1e-6 ? 0 : clamp(0.5 + (v - middle) / spread, 0, 1);
  });
  // Halfway to the three-beat median: soften isolated hits, leave a sustained step exactly on its beat.
  const level = legacy ? raw : raw.map((v, i) => {
    const left = raw[i - 1] ?? v, right = raw[i + 1] ?? v;
    return (v + clamp(v, Math.min(left, right), Math.max(left, right))) / 2;
  });
  const mean = (from: number, to: number) => {
    let sum = 0;
    for (let i = from; i < to; i++) sum += level[i];
    return sum / (to - from);
  };
  const strength = legacy ? [] : level.map((e, i) => {
    if (i < bpb || i + 1 === level.length || e < 0.6 || e - level[i - 1] < 0.15) return 0;
    const before = mean(i - bpb, i);
    const after = mean(i + 1, Math.min(level.length, i + 1 + clamp(bpb - 1, 1, 3)));
    if (e - before < 0.35 || after - before < 0.25 || after < 0.5) return 0;
    return after - before + 0.35 * (e - level[i - 1]) + (Math.abs(idx[i] % bpb) < EPS ? 0.1 : 0);
  });

  let lastDrop = -Infinity;
  return idx.map((b, i) => {
    const pos = (((b % bpb) + bpb) % bpb + 1e-9) % bpb;
    const downbeat = pos < 1e-6;
    const e = level[i];
    const attack = i > 0 ? Math.max(0, raw[i] - raw[i - 1]) : 0;
    // Let a stronger entrance on the next beat win over a pickup. Respect the project's meter.
    const drop = legacy
      ? !!energy && i >= 4 && e - raw[i - 4] > 0.35 && e > 0.6 && i - lastDrop >= 16
      : strength[i] > 0 && strength[i] >= (strength[i + 1] ?? 0) && i - lastDrop >= 4 * bpb;
    if (drop) lastDrop = i;
    return { t: at(i), e, attack, pos, downbeat, phrase: downbeat && Math.round(b / bpb) % 4 === 0, drop };
  });
}

/**
 * auto    – cut length follows the energy: calm · medium · loud = PACE[pace] beats
 * fixed   – a cut every `every` beats
 * pattern – beat lengths cycled ([4, 2, 2]); fractions allowed (0.5 = eighths)
 * template – the cuts of another PMV (project.cutTemplate, see template.ts)
 */
export type CutMode = "auto" | "fixed" | "pattern" | "template";
export type Pace = "slow" | "normal" | "fast";
export const PACE: Record<Pace, [number, number, number]> = { slow: [8, 4, 2], normal: [4, 2, 1], fast: [2, 1, 1] };

export interface CutOptions {
  mode: CutMode;
  pace: Pace;
  every: number;
  pattern: number[];
  /** Cuts sit on the bar grid (every beat, beats 1 and 3, or the "one") instead of "N beats after the last cut". */
  onGrid: boolean;
  /** A clip stays at least / at most this many beats (0 = off). */
  minBeats: number;
  maxBeats: number;
}

export interface Slot {
  start: number;
  duration: number;
  energy: number;
  downbeat: boolean;
  phrase: boolean;
  drop: boolean;
  /** Position of the slot in the generated range, 0..1. */
  progress: number;
  /** The template PMV flashes here. */
  flash?: boolean;
  /** Split screens (layouts.ts): the field group this slot fills (0 = full screen or the first field) … */
  group?: number;
  /** … the shape of its field (width / height; only in a split screen) … */
  aspect?: number;
  /** … that it begins or follows a split screen: a hard cut, no transition … */
  hard?: boolean;
  /** … and the clip shape its layout asks for (none = any). */
  shape?: Shape;
}

const beatIndexAtTime = (beats: BeatInfo[], t: number): number => {
  let lo = 0;
  let hi = beats.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (beats[mid].t <= t + EPS) lo = mid;
    else hi = mid - 1;
  }
  return lo;
};

/**
 * Plan from the end back to the start. Integrate the desired cut rate over each candidate clip,
 * so a change of pace halfway through it counts. A slightly longer/shorter hold is preferable
 * to missing a drop or leaving a tiny tail. Layout changes are hard boundaries. The search
 * only needs two of the slowest holds, or the user's longest requested hold.
 */
function autoStarts(beats: BeatInfo[], grid: BeatGrid, to: number, o: CutOptions, must: (time: number) => boolean): number[] {
  const beat = beatLength(grid), bar = grid.beatsPerBar;
  const min = Math.max(0, o.minBeats || 0);
  const max = o.maxBeats > 0 ? Math.max(min, o.maxBeats) : Infinity;
  const pace = beats.map((b) => {
    const n = PACE[o.pace][b.e > 0.72 ? 2 : b.e > 0.4 ? 1 : 0];
    // Slow holds of one or two bars should still land on the one in e.g. 3/4.
    return clamp(o.onGrid && n >= 4 ? (n / 4) * bar : n, min, max);
  });
  const search = Math.min(max, 2 * pace.reduce((a, b) => Math.max(a, b), 1));
  const next = new Int32Array(beats.length);
  const best = new Float64Array(beats.length + 1);
  const forced = beats.map((b) => must(b.t));
  for (let i = beats.length - 1; i >= 0; i--) {
    next[i] = i + 1;
    best[i] = Infinity;
    let expected = 0, missed = 0;
    for (let j = i + 1; j <= beats.length; j++) {
      const end = beats[j];
      const time = end?.t ?? to;
      const held = (time - beats[i].t) / beat;
      if (j > i + 1 && held > search + EPS) break;
      expected += (time - beats[j - 1].t) / beat / pace[j - 1];
      let cost = (expected - 1) ** 2 + missed + best[j];
      // Permit an unavoidable short remainder at a hard boundary, while preferring legal
      // lengths everywhere else. A fractional pickup is legitimate at the very start.
      if (held < min - EPS) cost += 1000 + (min - held) ** 2;
      else if (held < 0.5 - EPS && i > 0) cost += 5;
      if (o.onGrid && end && !end.drop && !forced[j]) {
        const n = pace[j];
        if (n > 1 && !end.downbeat && (n >= bar || end.pos % n > EPS)) cost += 0.55;
      }
      if (cost < best[i]) {
        best[i] = cost;
        next[i] = j;
      }
      if (!end || forced[j]) break;
      if (end.drop) missed += 8;
    }
  }
  const starts: number[] = [];
  for (let i = 0; i < beats.length; i = next[i]) starts.push(beats[i].t);
  return starts;
}

/** `forced`: times that must be cuts (where a split screen changes) – the count towards the next cut starts there. */
export function planCuts(beats: BeatInfo[], grid: BeatGrid, from: number, to: number, o: CutOptions, forced: number[] = [], fps = 120): Slot[] {
  if (!beats.length || !validRange(grid, from, to)) return [];
  let starts: number[] = [];
  const must = (t: number) => forced.some((f) => Math.abs(f - t) < EPS);

  if (o.mode === "auto") {
    starts = autoStarts(beats, grid, to, o, must);
  } else if (o.mode === "pattern") {
    // Ignore steps shorter than one output frame. Tiny increments can even leave b unchanged.
    const rate = Number.isFinite(fps) && fps > 0 ? Math.min(fps, 120) : 120;
    const minStep = grid.bpm / (60 * rate);
    const pattern = Array.isArray(o.pattern) ? o.pattern.filter((x) => Number.isFinite(x) && x >= minStep) : [];
    if (!pattern.length) pattern.push(Math.max(2, minStep));
    starts.push(beats[0].t);
    // counted from the first full beat, so a range that starts between beats keeps its cuts on the grid
    let b = Math.ceil(beatIndexAt(beats[0].t, grid) - 1e-6);
    for (let k = 0; ; k++) {
      const next = b + pattern[k % pattern.length];
      if (!(next > b) || timeOfBeat(next, grid) >= to - EPS) break;
      b = next;
      starts.push(timeOfBeat(b, grid));
    }
    if (forced.length) starts = [...starts, ...forced.filter((f) => f > from + EPS && f < to - EPS && !starts.some((s) => Math.abs(s - f) < EPS))].sort((a, b) => a - b);
  } else {
    const bpb = grid.beatsPerBar;
    let last = 0;
    starts.push(beats[0].t);
    for (let k = 1; k < beats.length; k++) {
      const B = beats[k];
      const held = k - last;
      const every = Math.max(1, Math.round(o.every));
      let cut: boolean;
      if (o.onGrid && bpb % every === 0) cut = B.pos % every < 1e-6 && held >= Math.min(every, 2);
      else if (o.onGrid && every % bpb === 0) cut = B.downbeat && held >= every * 0.75;
      else cut = held >= every;
      if (B.drop && held >= Math.max(1, o.minBeats)) cut = true;
      if (o.maxBeats > 0 && held >= o.maxBeats) cut = true;
      if (o.minBeats > 0 && held < o.minBeats) cut = false;
      if (cut || must(B.t)) {
        starts.push(B.t);
        last = k;
      }
    }
  }

  const span = to - from;
  return starts
    .map((start, i) => {
      const end = Math.min(starts[i + 1] ?? to, to);
      const k = beatIndexAtTime(beats, start);
      const B = beats[k];
      const onBeat = Math.abs(B.t - start) < EPS;
      let energy = B.e;
      if (o.mode === "auto" && !B.drop && end > start + EPS) {
        // Match motion to the whole hold, while keeping the entrance more prominent than later beats.
        let total = 0;
        for (let j = k; j < beats.length && beats[j].t < end; j++) {
          total += beats[j].e * (Math.min(end, beats[j + 1]?.t ?? end) - Math.max(start, beats[j].t));
        }
        energy = clamp(0.4 * B.e + 0.6 * total / (end - start), 0, 1);
      }
      return {
        start,
        duration: end - start,
        energy,
        downbeat: onBeat && B.downbeat,
        phrase: onBeat && B.phrase,
        drop: onBeat && B.drop,
        progress: clamp((start - from) / span, 0, 1),
      };
    })
    .filter((s) => s.duration > EPS);
}

/** Tag stages: 1…n-1 share the song up to the finale (last tenth); the last plays on drops (two bars) and in the finale. */
export function assignStages(slots: Slot[], stages: number, beatLen: number, beatsPerBar = 4): number[] {
  if (stages < 2) return slots.map(() => 0);
  let dropUntil = -Infinity;
  return slots.map((s) => {
    if (s.drop) dropUntil = s.start + 2 * beatsPerBar * beatLen;
    if (s.start < dropUntil - EPS || s.progress >= 0.9) return stages - 1;
    return Math.min(stages - 2, Math.floor((s.progress / 0.9) * (stages - 1)));
  });
}
