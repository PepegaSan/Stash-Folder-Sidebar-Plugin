/** Generator stage "selection": which clip and which spot of it goes into each slot. */
import { uid } from "../model/ids";
import type { Clip, PmvProject, Transition, TransitionType } from "../model/project";
import { MAX_SPEED, MIN_SPEED } from "../timeline/ops";
import { EPS, beatLength, clamp } from "../timeline/time";
import { shapeFits } from "./layouts";
import type { MaterialItem } from "./material";
import type { SpeedSpot } from "./motion";
import { mulberry32 } from "./random";
import type { Slot } from "./rhythm";
import { SourceUsage } from "./usage";
import { finish } from "./cooperate";
import { SourceSpread, drawStart } from "./spread";
import { MotionIndex, type MotionMatch } from "./matching";

/** shuffle = seeded mix, interleave = round-robin over scenes, source = order as delivered. */
export type PickOrder = "shuffle" | "interleave" | "source";
/** Non-marker clips start at a seeded random spot, at the beginning, or where their last use stopped. */
export type OffsetMode = "random" | "start" | "continue";
/** Which cuts get a transition: none, every cut, the bar's "one", the start of a 4-bar phrase. */
export type TransitionWhen = "none" | "cut" | "bar" | "phrase";
/** One of the xfade transitions, or "mix": a different one each time (seeded). */
export type TransitionPick = TransitionType | "mix";
/** Settings saved before 0.9.4 named place and kind of the transitions in one value. */
export type TransitionPolicy = "none" | "flashBar" | "fadePhrase" | "fadeAll";

export interface FillOptions {
  seed: number;
  order: PickOrder;
  offset: OffsetMode;
  /** Avoid repeats across up to 24 clips (adaptive in small motion-matched pools) and 4 for performers. */
  variety: boolean;
  /** 0..100: how often unused source ranges take priority. Missing in old saved runs = 100. */
  variance?: number;
  /** Take a clip from the part of its scene that matches the song's progress (±12 %). */
  followTimeline: boolean;
  /** Choose scenes and in-points whose measured motion fits the music's energy. */
  paceMatch: boolean;
  speed: number;
  /** Slow motion in calm parts, faster in loud ones, a burst on drops. */
  speedRamps: boolean;
  transitionOn: TransitionWhen;
  transitionType: TransitionPick;
  flashDrops: boolean;
}

export interface FillContext {
  speedMaps: Record<string, SpeedSpot[]>;
  /** Library-relative speed percentile (0 calm … 1 fast). */
  speedPct: (v: number) => number | null;
}

const RECENT_SCENES = 24;
const RECENT_PERFORMERS = 4;
const LOOKAHEAD = 24;
const TIMELINE_WINDOW = 0.12;

function shuffle<T>(list: T[], rnd: () => number): T[] {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function interleave(items: MaterialItem[]): MaterialItem[] {
  const groups = new Map<string, MaterialItem[]>();
  for (const it of items) {
    const k = it.snippet.sceneId;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(it);
  }
  const lists = [...groups.values()];
  const out: MaterialItem[] = [];
  for (let round = 0; out.length < items.length; round++) for (const l of lists) if (round < l.length) out.push(l[round]);
  return out;
}

/** Cost above which (pace match) already used clips are considered again – Pepega's "low > 0.12" × 2.5. */
const REUSE_THRESHOLD = 0.3;
const REUSE_PENALTY = 0.6;

/** A queue that refills (re-shuffled) when it runs dry; picks the best of the next few in line. */
class Pool {
  private queue: MaterialItem[] = [];
  private queued = new Set<MaterialItem>();
  private uses = new Map<MaterialItem, number>();
  readonly scenes: number;
  readonly shortest: number;
  readonly longest: number;
  constructor(
    readonly items: MaterialItem[],
    private order: PickOrder,
    private rnd: () => number,
  ) {
    this.scenes = new Set(items.map((i) => i.snippet.sceneId)).size;
    this.shortest = items.reduce((len, it) => Math.min(len, it.snippet.out - it.snippet.in), Infinity);
    this.longest = items.reduce((len, it) => Math.max(len, it.snippet.out - it.snippet.in), 0);
  }

  /**
   * `reuse`: if nothing in line costs less than `threshold`, clips used before count too (less with every use) –
   * a fast scene has more than one fast spot, and on a long loud part the fast ones in line run out.
   */
  take(cost: (it: MaterialItem) => number, reuse = false, threshold = REUSE_THRESHOLD, lookahead = LOOKAHEAD, smallMotionPool = false): MaterialItem {
    if (this.items.length === 1) return this.items[0];
    if (!this.queue.length) {
      this.queue = this.order === "shuffle" ? shuffle(this.items, this.rnd) : this.order === "interleave" ? interleave(this.items) : this.items.slice();
      this.queued = new Set(this.queue);
    }
    let best = 0;
    let low = Infinity;
    for (let i = 0; i < Math.min(lookahead, this.queue.length); i++) {
      const c = cost(this.queue[i]) + Math.min(i, LOOKAHEAD) * 1e-3; // (earlier in line wins ties)
      if (c < low) [low, best] = [c, i];
    }
    let pick: MaterialItem | null = null;
    if (low === Infinity || (reuse && low > threshold)) {
      for (const [it, n] of this.uses) {
        if (this.queued.has(it)) continue;
        // In a small pool the absolute number of uses grows with song length. Keep preference for
        // the unused queue, but never let that counter drown out all measured movement.
        const c = cost(it) + REUSE_PENALTY * (smallMotionPool ? n / (n + 1) : n);
        if (c < low) [low, pick] = [c, it];
      }
    }
    pick ??= this.queue.splice(best, 1)[0];
    this.queued.delete(pick);
    this.uses.set(pick, (this.uses.get(pick) ?? 0) + 1);
    return pick;
  }
}

/** What "mix" draws from – the flash and the black dip are choices of their own. */
export const MIX_TRANSITIONS: TransitionType[] = ["fade", "wipeleft", "wiperight", "slideleft", "slideright", "circleopen", "zoomin", "hblur", "radial", "pixelize"];

function transitionFor(o: FillOptions, slot: Slot, beat: number, mix: () => TransitionType): Transition | null {
  if (slot.flash || (slot.drop && o.flashDrops)) return { type: "fadewhite", duration: Math.min(0.15, beat / 3) };
  const on = o.transitionOn === "cut" || (o.transitionOn === "bar" && slot.downbeat) || (o.transitionOn === "phrase" && slot.phrase);
  if (!on) return null;
  const type = o.transitionType === "mix" ? mix() : o.transitionType;
  // a flash is a blink, a phrase gets a whole beat; else short, so the clips keep their beat
  if (type === "fadewhite") return { type, duration: Math.min(0.12, beat / 4) };
  if (o.transitionOn === "phrase") return { type, duration: beat };
  if (o.transitionOn === "cut" && (type === "fade" || type === "dissolve")) return { type, duration: Math.min(0.15, slot.duration / 3) };
  return { type, duration: Math.min(0.3, beat / 2, slot.duration / 3) };
}

function rampedSpeed(o: FillOptions, slot: Slot): number {
  if (!o.speedRamps) return o.speed;
  if (slot.drop) return o.speed * 1.4;
  if (slot.energy > 0.72) return o.speed * 1.15;
  if (slot.energy < 0.4) return o.speed * 0.75;
  return o.speed;
}

/** In a split screen's field: cost per |log(clip shape / field shape)| (Pepega's) – a portrait clip in a wide field ≈ 1.2. */
const SHAPE_COST = 1;
/** A clip of the wrong shape for its layout ("portrait only" …) – taken only when nothing that fits is in line. */
const WRONG_SHAPE = 200;
/** The scene another field of the split screen shows right now – the same scene twice at once looks like a mistake. */
const ON_SCREEN = 150;

/** A saved range may precede a replacement file or extend past its end. Unknown file lengths are 0. */
export function boundedItem(it: MaterialItem, fileDuration = 0): MaterialItem | null {
  const s = it.snippet;
  const a = Math.max(0, s.in), b = fileDuration > 0 ? Math.min(fileDuration, s.out) : s.out;
  if (!Number.isFinite(b - a) || b - a < 0.1 - EPS) return null;
  return a === s.in && b === s.out ? it : { ...it, snippet: { ...s, in: a, out: b } };
}

/** Split only at pin boundaries or when even the longest candidate cannot play at minimum speed. */
function playableSlots(slots: Slot[], stages: number[], queues: Pool[], pinned: Clip[][], frame: number) {
  const result: { slot: Slot; stage: number; pin?: Clip }[] = [];
  slots.forEach((slot, i) => {
    const stage = queues[stages[i]] ? stages[i] : 0;
    const end = slot.start + slot.duration;
    let from = slot.start;
    const fill = (to: number) => {
      const whole = from === slot.start && to === end;
      const len = whole ? slot.duration : to - from;
      if (!whole && len < frame - EPS) return;
      const count = Math.max(1, Math.ceil((len * MIN_SPEED - EPS) / queues[stage].longest));
      const duration = len / count;
      for (let j = 0; j < count; j++) {
        const start = from + j * duration;
        result.push({ stage, slot: whole && count === 1 ? slot : { ...slot, start, duration, hard: slot.hard || start > slot.start } });
      }
    };
    for (const pin of pinned[slot.group ?? 0] ?? []) {
      if (pin.start >= end - EPS || pin.start + pin.duration <= from + EPS) continue;
      fill(pin.start);
      result.push({ stage, slot: { ...slot, start: Math.max(from, pin.start) }, pin });
      from = pin.start + pin.duration;
    }
    fill(end);
  });
  return result.sort((a, b) => a.slot.start - b.slot.start);
}

/** Unpinned clips in timeline order (see fillGroups). */
export function fillSlots(p: PmvProject, slots: Slot[], stages: number[], pools: MaterialItem[][], o: FillOptions, ctx: FillContext, pinned: Clip[] = []): Clip[] {
  return fillGroups(p, slots, stages, pools, o, ctx, [pinned])
    .flat()
    .sort((a, b) => a.start - b.start);
}

/**
 * Fill each slot per field group (a split screen fills several tracks). `pools[stage]` holds the candidates of
 * each tag stage, `stages[i]` the stage of slot i. Pinned clips keep their exact positions and count for variety.
 * In a split screen's field the clips whose shape fits it come
 * first. Deterministic: all randomness comes from `o.seed`.
 */
export function fillGroups(p: PmvProject, slots: Slot[], stages: number[], pools: MaterialItem[][], o: FillOptions, ctx: FillContext, pinned: Clip[][] = []): Clip[][] {
  return finish(fillGroupsSteps(p, slots, stages, pools, o, ctx, pinned));
}

export function* fillGroupsSteps(p: PmvProject, slots: Slot[], stages: number[], pools: MaterialItem[][], o: FillOptions, ctx: FillContext, pinned: Clip[][] = []): Generator<number, Clip[][]> {
  const rnd = mulberry32(o.seed ^ 0x9e3779b9);
  // Direct callers can supply snippets made before a source was shortened or replaced.
  pools = pools.map((pool) => pool.flatMap((it) => {
    const bounded = boundedItem(it, p.sources[it.snippet.sceneId]?.duration);
    return bounded ? [bounded] : [];
  }));
  const available = pools.flat();
  if (!available.length) return [];
  pools = pools.map((pool) => pool.length ? pool : available);
  const queues = pools.map((items) => new Pool(items, o.order, rnd));
  const beat = beatLength(p.beatGrid);
  // transitions draw from their own sequence: the clips of a seed stay the same whatever transition is chosen
  const mixRnd = mulberry32(o.seed ^ 0x2f6b3c1d);
  let lastMix: TransitionType | null = null;
  const mix = (): TransitionType => {
    const from = MIX_TRANSITIONS.filter((x) => x !== lastMix);
    lastMix = from[Math.floor(mixRnd() * from.length)];
    return lastMix;
  };
  const recentScenes: string[] = [];
  const recentPerformers: string[][] = [];
  const usage = new SourceUsage();
  const spread = new SourceSpread(available);
  const motionIndex = o.paceMatch ? new MotionIndex(ctx.speedMaps, ctx.speedPct) : null;
  const stageMotion = pools.map((pool) => motionIndex && pool.some((it) => motionIndex.has(it.snippet.sceneId)) ? motionIndex : null);
  const smallMotionPools = queues.map((pool, i) => o.order === "shuffle" && pool.scenes > 2 && pool.scenes <= RECENT_SCENES &&
    !!stageMotion[i]?.varied(pool.items.map((it) => it.snippet.sceneId)));
  const matchRnd = mulberry32(o.seed ^ 0x6d617463);
  const seenPins = new Set<string>();
  // Independent of the pool/transition draws; turning up variance stays deterministic.
  const varianceRnd = mulberry32(o.seed ^ 0x6a09e667);
  const variance = clamp(Number.isFinite(o.variance) ? o.variance! : 100, 0, 100) / 100;
  for (const pin of pinned.flat()) usage.add(pin.sceneId, pin.sourceIn, pin.duration * pin.speed);
  const continued = new Map<string, number>();
  const variesOffset = o.offset === "random" || o.followTimeline;

  const fresh = (sceneId: string, t: number, need: number) => usage.fresh(sceneId, t, need);
  const windowFor = (it: MaterialItem, need: number, slot: Slot): [number, number] => {
    const s = it.snippet;
    const [a, b] = o.followTimeline && !it.fixedStart ? timelineWindow(s.in, s.out, slot.progress) : [s.in, s.out];
    // Keep the whole clip inside the snippet, even in the narrow window at a scene's end.
    const lo = Math.min(a, Math.max(s.in, s.out - need));
    return [lo, Math.max(b, lo + need)];
  };
  const fixedStart = (it: MaterialItem, need: number, protect: boolean) => {
    const s = it.snippet;
    if (!it.fixedStart && o.offset === "start") return s.in;
    const off = continued.get(s.id) ?? 0;
    const start = s.in + (off + need <= s.out - s.in + EPS ? off : 0);
    return it.fixedStart && protect && !fresh(s.sceneId, start, need) ? usage.free(s.sceneId, s.in, s.out, need)[0]?.[0] : start;
  };
  const out: Clip[][] = [];
  // what each field shows (scene, until when)
  const showing: Array<{ sceneId: string; until: number } | undefined> = [];
  const work = playableSlots(slots, stages, queues, pinned, 1 / p.output.fps);
  for (let k = 0; k < work.length; k++) {
    const { slot, stage, pin } = work[k];
    const group = slot.group ?? 0;
    if (pin) {
      if (!seenPins.has(pin.id)) { spread.record(pin.sceneId, pin.sourceIn, pin.duration * pin.speed); seenPins.add(pin.id); }
      recentScenes.push(pin.sceneId);
      recentPerformers.push([]);
      showing[group] = { sceneId: pin.sceneId, until: pin.start + pin.duration };
      yield (k + 1) / work.length;
      continue;
    }
    const others = new Set(showing.flatMap((x, g) => (x && g !== group && x.until > slot.start + EPS ? [x.sceneId] : [])));
    const pool = queues[stage];
    const motion = stageMotion[stage];
    const smallMotionPool = smallMotionPools[stage];
    const wantedSpeed = clamp(rampedSpeed(o, slot), MIN_SPEED, MAX_SPEED);
    const wantedNeed = slot.duration * wantedSpeed;
    const minNeed = slot.duration * MIN_SPEED - EPS;
    const protect = variance > 0 && (variance === 1 || varianceRnd() < variance);
    const varietyWindow = Math.min(RECENT_SCENES, Math.max(0, pool.scenes - 1));
    const recent = varietyWindow ? recentScenes.slice(-varietyWindow) : [];
    const lastPerformers = recentPerformers.slice(-RECENT_PERFORMERS);
    // A strict (pool size - 1) cooldown forces an endless loop in the exact same order. Keep
    // immediate repeats out, then let an excellent musical match outweigh an older appearance.
    const cooldown = smallMotionPool ? Math.max(1, Math.floor(pool.scenes / 3)) : varietyWindow;
    const matches = motion ? new Map<MaterialItem, MotionMatch | null>() : null;
    const match = (cand: MaterialItem, need: number) => {
      if (!matches || !motion) return null;
      if (matches.has(cand)) return matches.get(cand);
      const [lo, hi] = windowFor(cand, need, slot);
      const fixed = cand.fixedStart || !variesOffset ? fixedStart(cand, need, protect) : undefined;
      const result = cand.fixedStart && fixed == null ? null :
        motion.best(cand.snippet.sceneId, lo, hi, need, fixed, slot, protect && (cand.fixedStart || variesOffset), usage, spread, matchRnd);
      matches.set(cand, result);
      return result;
    };
    const it = pool.take((cand) => {
      if (cand.snippet.out - cand.snippet.in < minNeed) return Infinity;
      let c = 0;
      const need = Math.min(wantedNeed, cand.snippet.out - cand.snippet.in);
      if (protect && (cand.fixedStart || variesOffset)) {
        const [lo, hi] = windowFor(cand, need, slot);
        if (!usage.hasFree(cand.snippet.sceneId, lo, hi, need)) c += 1000;
      }
      if (o.variety) {
        const idx = recent.lastIndexOf(cand.snippet.sceneId);
        if (idx >= 0) {
          const age = recent.length - idx;
          c += age <= cooldown ? 100 : 0.5 * (1 - age / (varietyWindow + 1));
        }
        for (const perfs of lastPerformers) for (const id of cand.performers) if (perfs.includes(id)) c += 0.6;
      }
      // Reserve short ranges for short slots when a longer range can play at the requested speed.
      if (need < wantedNeed - EPS && o.order === "shuffle") c += 3 * (1 - need / wantedNeed);
      if (motion) c += 2.5 * (match(cand, need)?.cost ?? 0.3);
      const src = slot.aspect || slot.shape ? p.sources[cand.snippet.sceneId] : undefined;
      if (src && src.width > 0 && src.height > 0) {
        if (slot.aspect) c += SHAPE_COST * Math.abs(Math.log(src.width / src.height / slot.aspect));
        if (!shapeFits(slot.shape, src.width, src.height)) c += WRONG_SHAPE;
      }
      if (others.has(cand.snippet.sceneId)) c += ON_SCREEN;
      return c;
      // in a split screen, when only scenes on screen are left in line, clips used before count too
    }, protect || !!motion || others.size > 0, protect || motion ? REUSE_THRESHOLD : ON_SCREEN - 1,
      protect || pool.shortest < minNeed ? Infinity : LOOKAHEAD, smallMotionPool);
    const s = it.snippet;
    const len = s.out - s.in;
    // A short marker/range fills the slot by slowing down instead of spilling past its end.
    const speed = Math.max(MIN_SPEED, Math.min(wantedSpeed, len / slot.duration));
    const need = slot.duration * speed;
    let start = s.in;

    if (it.fixedStart || !variesOffset) {
      // Motion can rank these candidates, but must not move an explicit start or continuation.
      start = fixedStart(it, need, protect) ?? usage.pick(s.sceneId, s.in, s.out, need, rnd);
      continued.set(s.id, start - s.in + need);
    } else {
      const [lo, hi] = windowFor(it, need, slot);
      const choice = match(it, need);
      if (choice) start = choice.start;
      else if (protect) {
        const windows = spread.windows(s.sceneId, lo, hi, need, usage, rnd);
        start = windows.length ? drawStart(windows, rnd) : usage.pick(s.sceneId, lo, hi, need, rnd);
      } else {
        const room = Math.max(0, Math.min(hi, s.out) - need - lo);
        start = lo + rnd() * room;
      }
    }
    start = clamp(start, s.in, Math.max(s.in, s.out - need));

    recentScenes.push(s.sceneId);
    recentPerformers.push(it.performers);
    usage.add(s.sceneId, start, need);
    spread.record(s.sceneId, start, need);

    (out[group] ??= []).push({
      id: uid("clip"),
      sceneId: s.sceneId,
      snippetId: s.id,
      markerId: s.markerId,
      start: slot.start,
      duration: slot.duration,
      sourceIn: start,
      speed,
      volume: p.clipVolume,
      transitionIn: k === 0 || slot.hard ? null : transitionFor(o, slot, beat, mix),
      fit: null,
      label: s.label,
    });
    showing[group] = { sceneId: s.sceneId, until: slot.start + slot.duration };
    yield (k + 1) / work.length;
  }
  return Array.from(out, (x) => x ?? []);
}

/** The part of [a, b] that matches song progress p (±12 % of the length). */
export function timelineWindow(a: number, b: number, p: number): [number, number] {
  const len = b - a;
  const c = a + clamp(p, 0, 1) * len;
  return [Math.max(a, c - TIMELINE_WINDOW * len), Math.min(b, c + TIMELINE_WINDOW * len)];
}
