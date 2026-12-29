import { EPS, clamp } from "../timeline/time";
import type { SpeedSpot } from "./motion";
import type { Slot } from "./rhythm";
import type { SourceSpread } from "./spread";
import type { SourceUsage } from "./usage";

interface Sample { t: number; end: number; pct: number | null; quality: number }
export interface MotionMatch { start: number; cost: number }

/** Reuse ranks and media timestamps across all slots. The selected scene and its actual in-point share one score. */
export class MotionIndex {
  private byScene = new Map<string, Sample[]>();

  constructor(maps: Record<string, SpeedSpot[]>, percentile: (speed: number) => number | null) {
    for (const [id, spots] of Object.entries(maps)) {
      const sorted = spots.filter((x) => Number.isFinite(x.t) && x.len > 0 && Number.isFinite(x.speed))
        .map((x) => ({ t: x.t, end: x.t + x.len, pct: percentile(x.speed), quality: clamp(x.quality ?? 1, 0, 1) }))
        .sort((a, b) => a.t - b.t);
      if (sorted.some((x) => x.pct != null)) this.byScene.set(id, sorted);
    }
  }

  has(scene: string): boolean {
    return this.byScene.has(scene);
  }

  varied(scenes: string[]): boolean {
    let low = 1, high = 0;
    for (const id of new Set(scenes)) {
      for (const sample of this.byScene.get(id) ?? []) {
        if (sample.pct == null || sample.quality < 0.15) continue;
        low = Math.min(low, sample.pct);
        high = Math.max(high, sample.pct);
        if (high - low > 0.15) return true;
      }
    }
    return false;
  }

  best(scene: string, lo: number, hi: number, need: number, fixed: number | undefined, slot: Slot,
       protect: boolean, usage: SourceUsage, spread: SourceSpread, random: () => number): MotionMatch | null {
    const samples = this.byScene.get(scene);
    if (!samples) return null;
    const sectionCost = protect && fixed == null ? spread.motionPenalty(scene, lo, hi, need, usage) : null;
    const target = slot.drop ? Math.max(0.9, slot.energy) : slot.energy;
    let best: MotionMatch | null = null;
    const lastStart = Math.max(lo, hi - need);
    let previous = -Infinity, firstOverlap = 0;
    for (let i = 0; i < samples.length; i++) {
      const first = samples[i];
      // A late sample can still be seen in a window ending at the source boundary.
      const start = fixed ?? clamp(first.t, lo, lastStart);
      if (start + need > hi + EPS || first.t >= start + need) break;
      if (first.end <= start || (first.pct == null && first.quality >= 0.15)) continue;
      if (start === previous) continue;
      previous = start;
      const fresh = usage.fresh(scene, start, need);
      if (protect && !fresh) continue;
      const section = sectionCost?.(start) ?? 0;
      if (!Number.isFinite(section)) continue;

      // Score only observed footage. A short good opening followed by several slow samples is a poor
      // match for a sustained loud section. Unmeasured gaps carry a small uncertainty penalty.
      let total = 0, observed = 0, cursor = start, onset = 0;
      while (firstOverlap < i && samples[firstOverlap].end <= start) firstOverlap++;
      for (let j = firstOverlap; j < samples.length && samples[j].t < start + need; j++) {
        const x = samples[j];
        const duration = Math.min(start + need, x.end) - Math.max(cursor, x.t);
        if (duration <= 0) continue;
        const cost = Math.abs((x.pct ?? 0.5) - target) + (1 - x.quality) * 1.15;
        if (!observed) onset = cost;
        total += cost * duration;
        observed += duration;
        cursor = x.end;
      }
      if (!observed) continue;
      const onsetWeight = slot.drop ? 0.65 : 0.25;
      const cost = onset * onsetWeight + total / observed * (1 - onsetWeight) + 0.1 * (1 - observed / need)
        + section + (fresh ? 0 : 0.5) + random() * 0.025;
      if (!best || cost < best.cost) best = { start, cost };
      if (fixed != null) break;
    }
    return best;
  }
}
