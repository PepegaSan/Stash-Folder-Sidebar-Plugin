/** Temporal variety: balance sections of a long source and avoid its last neighbourhood. */
import type { MaterialItem } from "./material";
import type { SourceUsage } from "./usage";
import { EPS } from "../timeline/time";

type Window = [number, number];
const SECTIONS = 12;
const JUMP = 0.18;
interface SceneSpread { from: number; to: number; load: number[]; last: number | null }

export class SourceSpread {
  private scenes = new Map<string, SceneSpread>();

  constructor(items: MaterialItem[]) {
    for (const { snippet: s } of items) {
      const state = this.scenes.get(s.sceneId);
      if (state) { state.from = Math.min(state.from, s.in); state.to = Math.max(state.to, s.out); }
      else this.scenes.set(s.sceneId, { from: s.in, to: s.out, load: Array(SECTIONS).fill(0), last: null });
    }
  }

  record(sceneId: string, t: number, need: number): void {
    const s = this.scenes.get(sceneId);
    if (!s) return;
    const i = Math.max(0, Math.min(SECTIONS - 1, Math.floor((t - s.from) / Math.max(EPS, s.to - s.from) * SECTIONS)));
    s.load[i] += need;
    s.last = t;
  }

  /** Rank measured starts without first drawing a random section and discarding the best motion match. */
  motionPenalty(sceneId: string, lo: number, hi: number, need: number, usage: SourceUsage): (t: number) => number {
    const s = this.scenes.get(sceneId);
    if (!s || s.last === null) return () => 0;
    const span = Math.max(EPS, s.to - s.from);
    const left = s.last - span * JUMP, right = s.last + span * JUMP;
    const canJump = usage.hasFree(sceneId, lo, Math.min(hi, left + need), need) ||
      usage.hasFree(sceneId, Math.max(lo, right), hi, need);
    return (t) => {
      if (canJump && t > left + EPS && t < right - EPS) return Infinity;
      const section = Math.max(0, Math.min(SECTIONS - 1, Math.floor((t - s.from) / span * SECTIONS)));
      // Among similarly suitable moments, prefer the sections with less material already on the timeline.
      return 0.15 * s.load[section] / (s.load[section] + need);
    };
  }

  /** Fresh start windows in a lightly used, distant section; bounded to twelve section checks. */
  windows(sceneId: string, lo: number, hi: number, need: number, usage: SourceUsage, rnd: () => number): Window[] {
    const s = this.scenes.get(sceneId);
    let free = usage.free(sceneId, lo, hi, need);
    if (!s || !free.length) return free;
    const span = s.to - s.from;
    if (s.last !== null) {
      const left = s.last - span * JUMP, right = s.last + span * JUMP;
      const distant: Window[] = [];
      for (const [a, b] of free) {
        if (a <= left) distant.push([a, Math.min(b, left)]);
        if (b >= right) distant.push([Math.max(a, right), b]);
      }
      if (distant.length) free = distant;
    }
    const candidates: Array<{ windows: Window[]; load: number }> = [];
    for (let i = 0; i < SECTIONS; i++) {
      const a = s.from + span * i / SECTIONS, b = s.from + span * (i + 1) / SECTIONS;
      const windows = free.flatMap(([x, y]): Window[] => {
        const from = Math.max(a, x), to = Math.min(b, y);
        return to >= from ? [[from, to]] : [];
      });
      if (!windows.length) continue;
      candidates.push({ windows, load: s.load[i] });
    }
    const lowest = Math.min(...candidates.map((c) => c.load));
    const choices = candidates.filter((c) => c.load <= lowest + EPS).map((c) => c.windows);
    return choices.length ? choices[Math.floor(rnd() * choices.length)] : free;
  }
}

export function drawStart(windows: Window[], rnd: () => number): number {
  const width = windows.reduce((sum, [a, b]) => sum + b - a, 0);
  if (width <= EPS) return windows[Math.floor(rnd() * windows.length)][0];
  let t = rnd() * width;
  for (const [a, b] of windows) { if (t <= b - a) return a + t; t -= b - a; }
  return windows[windows.length - 1][1];
}
