/** Motion probes run on Stash. Store only measurements, never frame buffers or source paths. */
import type { MaterialItem } from "../../generator/material";
import { DEFAULT_PREVIEW_CONFIG, type GrayFrames, type Rhythm, type SpeedSpot, decodeGrayFrames, motionCurve, rhythmOf, speedMapFromPreview, speedSpotFromFrames, toFrames } from "../../generator/motion";
import { t } from "../../i18n";
import type { Clip, SourceMedia } from "../../model/project";
import { type GrayItem, grayFrames } from "../../stash/backend";
import { previewConfig } from "../../stash/queries";

type Status = (message: string) => void;
type Maps = Record<string, SpeedSpot[]>;
type Sources = Record<string, SourceMedia>;
type Windows = Record<string, { in: number; out: number }>;
const SPEED_V = 2;

function read(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? undefined : JSON.parse(raw);
  } catch { return undefined; }
}

function cache(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode or quota */ }
}

function validSpot(x: unknown): x is SpeedSpot {
  const spot = x as SpeedSpot;
  return !!spot && Number.isFinite(spot.t) && spot.len > 0 && Number.isFinite(spot.speed) && Number.isFinite(spot.quality);
}

/** A missing preview or failed backend operation must not prevent a cut. */
async function probe(items: GrayItem[]): Promise<Record<string, GrayFrames>> {
  const frames: Record<string, GrayFrames> = {};
  const data = await grayFrames(items).catch(() => null);
  for (const { key } of items) {
    const r = data?.[key];
    if (!r || r.error || !r.data || !(r.w > 0 && r.h > 0 && r.fps > 0)) continue;
    try {
      frames[key] = decodeGrayFrames(r.data, r.w, r.h, r.fps, r.t0);
    } catch { /* invalid frame payload */ }
  }
  return frames;
}

type Scene = { id: string; duration: number; fileId?: string | null };
export async function loadSpeedMaps(scenes: Scene[], status: Status): Promise<Maps> {
  const cfg = (await previewConfig().catch(() => null)) ?? DEFAULT_PREVIEW_CONFIG;
  const sig = [cfg.previewSegments, cfg.previewSegmentDuration, cfg.previewExcludeStart, cfg.previewExcludeEnd].join("|");
  const keyOf = (s: Scene) => `pmv-creator:speed:${SPEED_V}:${s.id}:${s.fileId ?? ""}:${s.duration}:${sig}`;
  const maps: Maps = {};
  const todo: Scene[] = [];
  for (const s of scenes) {
    const hit = read(keyOf(s));
    if (Array.isArray(hit) && hit.length && hit.every(validSpot)) maps[s.id] = hit;
    else todo.push(s);
  }
  for (let i = 0; i < todo.length; i += 4) {
    status(t("Speed maps from scene previews: {i}/{n}…", { i, n: todo.length }));
    const batch = todo.slice(i, i + 4);
    const res = await probe(batch.map((s) => ({ key: s.id, preview: true, sceneId: s.id, fps: 15 })));
    for (const s of batch) {
      const map = res[s.id] && speedMapFromPreview(res[s.id], s.duration, cfg);
      if (map?.length) {
        cache(keyOf(s), map);
        maps[s.id] = map;
      }
    }
  }
  return maps;
}

const useful = (spot: SpeedSpot) => (spot.quality ?? 1) >= 0.15;
function covers(spot: SpeedSpot, it: MaterialItem) {
  const sn = it.snippet;
  return spot.t < Math.min(sn.out, it.fixedStart ? sn.in + 1 : Infinity) && spot.t + spot.len > sn.in;
}

interface Sample { id: string; start: number; duration: number }
/** One pass over all scenes before a second sample. Never cross an exclusion or move a marker. */
export function samplePlan(items: MaterialItem[], maps: Maps, sources: Sources): Sample[] {
  const byScene = new Map<string, Sample[]>();
  for (const fraction of [0.35, 0.75, 0.1, 0.95]) {
    for (const it of items) {
      const { sceneId: id, in: from, out } = it.snippet;
      if (!sources[id]?.path || maps[id]?.some((spot) => useful(spot) && covers(spot, it))) continue;
      const span = Math.min(out, sources[id].duration) - from;
      if (span < 0.5) continue;
      const samples = byScene.get(id) ?? [];
      const duration = Math.min(1, span);
      const start = it.fixedStart ? from : from + fraction * (span - duration);
      if (samples.length >= 4 || samples.some((x) => Math.abs(x.start - start) < 0.75)) continue;
      samples.push({ id, start, duration });
      byScene.set(id, samples);
    }
  }
  const plan: Sample[] = [];
  for (let k = 0; k < 4; ++k) {
    for (const row of byScene.values()) {
      if (row[k]) plan.push(row[k]);
      if (plan.length >= 64) return plan;
    }
  }
  return plan;
}

export async function measureScenes(items: MaterialItem[], sources: Sources, originals: boolean, status: Status) {
  const ranges = new Map<string, MaterialItem[]>();
  for (const it of items) {
    const id = it.snippet.sceneId;
    if (!ranges.has(id)) ranges.set(id, []);
    ranges.get(id)!.push(it);
  }
  const scenes = [...ranges.keys()].filter((id) => sources[id]?.duration > 0).map((id) => ({ id, duration: sources[id].duration, fileId: sources[id].fileId }));
  const maps = await loadSpeedMaps(scenes, status);
  for (const id of Object.keys(maps)) {
    maps[id] = maps[id].filter((spot) => ranges.get(id)!.some((it) => covers(spot, it)));
    if (!maps[id].length) delete maps[id];
  }
  const plan = originals ? samplePlan(items, maps, sources) : [];
  const keyOf = (x: Sample) => `pmv-creator:sample:${SPEED_V}:${x.id}:${sources[x.id].fileId ?? ""}:${x.start}:${x.duration}`;
  // Commit results in plan order regardless of which probes were cached.
  for (let i = 0; i < plan.length; i += 8) {
    status(t("Sampling original videos: {i}/{n}…", { i, n: plan.length }));
    const batch = plan.slice(i, i + 8);
    const hits = batch.map((x) => read(keyOf(x)));
    const todo = batch.flatMap((x, k) => validSpot(hits[k]) ? [] : [{ key: String(k), path: sources[x.id].path, start: x.start, duration: x.duration, fps: 15 }]);
    const data = todo.length ? await probe(todo) : {};
    batch.forEach((x, k) => {
      const hit = hits[k];
      const spot = validSpot(hit) ? hit : data[k] && speedSpotFromFrames(data[k]);
      if (spot) {
        if (data[k]) cache(keyOf(x), spot);
        (maps[x.id] ??= []).push(spot);
      }
    });
  }
  for (const spots of Object.values(maps)) spots.sort((a, b) => a.t - b.t);
  return { maps, total: ranges.size, mapped: Object.values(maps).filter((spots) => spots.some(useful)).length };
}

/** Deduplicate identical probes, retaining sub-frame starts and the selected source bounds. */
export async function measureRhythms(clips: Clip[], sources: Sources, status: Status, windows: Windows = {}): Promise<Record<string, Rhythm | null>> {
  const out: Record<string, Rhythm | null> = {};
  const todo = new Map<string, { item: GrayItem; ids: string[] }>();
  for (const c of clips) {
    const src = sources[c.sceneId];
    if (!src?.path || c.pinned) continue;
    const duration = Math.min(2, Math.min(src.duration, windows[c.id]?.out ?? Infinity) - c.sourceIn);
    if (duration < 1) continue;
    const key = `pmv-creator:rhythm:2:${c.sceneId}:${src.fileId ?? ""}:${c.sourceIn}:${duration}`;
    const hit = read(key) as Rhythm | null | undefined;
    if (hit === null || (hit && hit.period > 0 && Number.isFinite(hit.turn) && Number.isFinite(hit.q) && (hit.half === null || hit.half > 0))) {
      out[c.id] = hit;
      continue;
    }
    if (!todo.has(key)) todo.set(key, { item: { key: c.id, path: src.path, start: c.sourceIn, duration, fps: 30 }, ids: [] });
    todo.get(key)!.ids.push(c.id);
  }
  const entries = [...todo];
  for (let i = 0; i < entries.length; i += 16) {
    status(t("Motion on the beat: {i}/{n} clips measured…", { i, n: entries.length }));
    const batch = entries.slice(i, i + 16);
    const data = await probe(batch.map(([, x]) => x.item));
    for (const [key, { item, ids }] of batch) {
      const g = data[item.key];
      const pts = g && motionCurve(toFrames(g));
      const rhythm = pts ? rhythmOf(pts) : null;
      if (g) cache(key, rhythm);
      for (const id of ids) out[id] = rhythm;
    }
  }
  return out;
}
