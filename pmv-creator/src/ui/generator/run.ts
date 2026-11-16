/** Runs the generator: fetches clips from Stash, analyses music/motion, builds the result (not yet applied). */
import { sceneToSource } from "../../culling/culling";
import { type GenerationResult, type GenerationStats, type GeneratorSettings, allowedParts, applyBeatSync, buildGenerationAsync, generationRange } from "../../generator/generate";
import { type ClipOptions, type MaterialItem, type MaterialMode, buildMarkerFilter, buildSceneFilter, clientAnyTags, markerItem, materialSeconds, normalizeMaterialOptions, sceneItems } from "../../generator/material";
import { DEFAULT_PREVIEW_CONFIG, type Rhythm, type SpeedSpot, decodeGrayFrames, makePercentile, motionCurve, rhythmOf, speedMapFromPreview, toFrames } from "../../generator/motion";
import { peaksEnergy } from "../../generator/rhythm";
import { t } from "../../i18n";
import { mulberry32 } from "../../generator/random";
import type { Clip, PmvProject, SourceMedia } from "../../model/project";
import { grayFrames } from "../../stash/backend";
import { PMV_TAG, SKIP_TAG, cachedTagId } from "../../stash/library";
import { fetchScenes, previewConfig, queryMarkers, queryScenes, tagIdByName } from "../../stash/queries";
import { savedSceneFilter } from "../../stash/savedFilters";
import { primeScenes } from "../../stash/sceneCache";
import type { StashRef, StashSceneCore } from "../../stash/types";
import { getAudioAnalysis } from "../hooks";
import { buildImageFilter } from "../../generator/material";
import { type PictureSettings, pictureSettings } from "../../generator/pictures";
import type { ImageMedia } from "../../model/pictures";
import { gql } from "../../stash/graphql";
import { hiddenFolderIds } from "../../stash/hidden";

export async function collectImages(s: PictureSettings, clips: ClipOptions, seed: number, overlay = false): Promise<ImageMedia[]> {
  const data = await gql<{ findImages: { images: Array<{ id: string; title: string | null; visual_files: Array<{ __typename: string; path?: string; width?: number; height?: number }> }> } }>(
    `query PmvImages($filter: FindFilterType, $image_filter: ImageFilterType) {
      findImages(filter: $filter, image_filter: $image_filter) { images { id title visual_files { __typename ... on ImageFile { path width height } } } }
    }`, { filter: { per_page: 120, sort: `random_${seed >>> 0}` }, image_filter: buildImageFilter(s, clips, overlay, await hiddenFolderIds()) });
  return data.findImages.images.flatMap((x) => {
    const file = x.visual_files.find((f) => f.__typename === "ImageFile" && f.path);
    return file ? [{ imageId: x.id, path: file.path!, title: x.title || x.id, width: file.width ?? 0, height: file.height ?? 0 }] : [];
  });
}

export type Status = (msg: string) => void;

const sourcesOf = (scenes: StashSceneCore[]) => scenes.map(sceneToSource).filter((s): s is SourceMedia => !!s);
const hasAny = (tagIds: Set<string>, tags: Array<{ id: string }>) => !tagIds.size || tags.some((t) => tagIds.has(t.id));

/**
 * Tags whose scenes are no material: ⊘ "never use it again", and the PMVs rendered here (labeled "PMV Creator") –
 * those only when the tags of the generator don't ask for them.
 */
async function skipTags(o: ClipOptions): Promise<StashRef[]> {
  if (o.source === "bin" && o.materialMode === "ranges") return [];
  const asked = new Set([...o.tags, ...o.mainTags, ...(o.stagesOn ? o.stages.flatMap((st) => st.tags) : [])].map((x) => x.id));
  const refs = await Promise.all([SKIP_TAG, PMV_TAG].map(async (name) => ({ id: await cachedTagId(name).catch(() => null), name })));
  return refs.filter((r): r is StashRef => !!r.id && (r.name === SKIP_TAG || !asked.has(r.id)));
}

async function collectOne(o: ClipOptions, p: PmvProject, seed: number, favId: string | null, skip: StashRef[]): Promise<{ items: MaterialItem[]; sources: SourceMedia[] }> {
  const find = { per_page: Math.max(1, Math.min(500, o.limit)), sort: `random_${seed}`, direction: "ASC" };
  // left out by the filter where Stash can, checked here anyway
  const skipIds = new Set(skip.map((x) => x.id));
  const ok = (s: StashSceneCore) => !s.tags.some((x) => skipIds.has(x.id));
  if (o.source === "bin") {
    if (o.materialMode === "ranges") return { items: p.bin.map((snippet) => ({ snippet, performers: [], fixedStart: !!snippet.markerId })), sources: [] };
    // The bin chooses which videos; only an explicit "selected ranges" choice limits where to cut them.
    const scenes = (await fetchScenes([...new Set(p.bin.map((sn) => sn.sceneId))])).filter(ok);
    primeScenes(scenes);
    return { items: scenes.flatMap((s) => sceneItems(s, o)), sources: sourcesOf(scenes) };
  }
  if (o.source === "project") {
    const ids = Object.keys(p.sources);
    let scenes;
    if (o.limitProjectScenes && ids.length > find.per_page) {
      // Sample without replacement. Refill past skipped/missing videos, without loading a large project for a small request.
      const rnd = mulberry32(seed);
      for (let i = ids.length - 1; i > 0; --i) {
        const j = Math.floor(rnd() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]];
      }
      scenes = [] as Awaited<ReturnType<typeof fetchScenes>>;
      let offset = 0;
      while (offset < ids.length && scenes.length < find.per_page) {
        const n = Math.max(offset ? 32 : 1, find.per_page - scenes.length);
        const batch = await fetchScenes(ids.slice(offset, offset + n));
        scenes.push(...batch.filter((s) => ok(s) && (s.files[0]?.duration ?? 0) > 0).slice(0, find.per_page - scenes.length));
        offset += n;
      }
    } else {
      scenes = (await fetchScenes(ids)).filter(ok);
    }
    primeScenes(scenes);
    return { items: scenes.flatMap((s) => sceneItems(s, o)), sources: sourcesOf(scenes) };
  }
  if (o.source === "watched") {
    // most played in the last 30 days; too few -> of all time
    const recent = { play_count: { value: 0, modifier: "GREATER_THAN" }, last_played_at: { value: new Date(Date.now() - 30 * 864e5).toISOString(), modifier: "GREATER_THAN" } };
    const byPlays = { per_page: find.per_page, sort: "play_count", direction: "DESC" };
    let r = await queryScenes(recent, byPlays);
    if (r.scenes.length < 8) r = await queryScenes({ play_count: { value: 0, modifier: "GREATER_THAN" } }, byPlays);
    const scenes = r.scenes.filter(ok);
    primeScenes(scenes);
    return { items: scenes.flatMap((s) => sceneItems(s, o)), sources: sourcesOf(scenes) };
  }
  if (o.source === "saved") {
    if (!o.savedFilter) throw new Error(t("Pick one of your saved filters first."));
    const sf = await savedSceneFilter(o.savedFilter.id);
    if (!sf) throw new Error(t("The saved filter “{name}” no longer exists in Stash.", { name: o.savedFilter.name }));
    const r = await queryScenes(sf.filter, { ...find, q: sf.q || undefined });
    const scenes = r.scenes.filter(ok);
    primeScenes(scenes);
    return { items: scenes.flatMap((s) => sceneItems(s, o)), sources: sourcesOf(scenes) };
  }
  const any = new Set(clientAnyTags(o, favId));
  if (o.kind === "markers") {
    const r = await queryMarkers(buildMarkerFilter(o, favId), find);
    const markers = r.markers.filter((m) => ok(m.scene) && hasAny(any, [...m.tags, m.primary_tag, ...m.scene.tags]));
    return { items: markers.map((m) => markerItem(m, m.scene, o.markerLength)), sources: sourcesOf(markers.map((m) => m.scene)) };
  }
  const r = await queryScenes(buildSceneFilter({ ...o, xtags: [...o.xtags, ...skip] }, favId), find);
  const scenes = r.scenes.filter((s) => ok(s) && hasAny(any, s.tags));
  primeScenes(scenes);
  return { items: scenes.flatMap((s) => sceneItems(s, o)), sources: sourcesOf(scenes) };
}

/** One pool per tag stage (or a single pool). */
export async function collectPools(o: ClipOptions, p: PmvProject, seed: number): Promise<{ pools: MaterialItem[][]; sources: SourceMedia[] }> {
  o = normalizeMaterialOptions(o);
  let favId: string | null = null;
  if (o.favoritesOnly && o.source === "filter") {
    favId = await tagIdByName("Favorite");
    if (!favId) throw new Error(t("“Favorites only”: Stash has no tag “Favorite”."));
  }
  const skip = await skipTags(o);
  const stages = o.source === "filter" && o.stagesOn && o.stages.length >= 2 ? o.stages : null;
  const runs = stages ? await Promise.all(stages.map((st) => collectOne({ ...o, tags: st.tags, xtags: st.xtags }, p, seed, favId, skip))) : [await collectOne(o, p, seed, favId, skip)];
  const sources = new Map<string, SourceMedia>();
  for (const r of runs) for (const s of r.sources) sources.set(s.sceneId, s);
  return { pools: runs.map((r) => r.items), sources: [...sources.values()] };
}

// ------------------------------------------------------------------ experimental: speed maps & beat sync

const SPEED_V = 1;
const lsGet = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const lsSet = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* quota */
  }
};

/** Speed map per scene from its Stash preview; cached per browser (scene, file length, preview settings). */
export async function loadSpeedMaps(scenes: Array<{ id: string; duration: number }>, status: Status): Promise<Record<string, SpeedSpot[]>> {
  const cfg = (await previewConfig()) ?? DEFAULT_PREVIEW_CONFIG;
  const sig = [cfg.previewSegments, cfg.previewSegmentDuration, cfg.previewExcludeStart, cfg.previewExcludeEnd].join("|");
  const keyOf = (s: { id: string; duration: number }) => `pmv-creator:speed:${SPEED_V}:${s.id}:${s.duration.toFixed(1)}:${sig}`;
  const maps: Record<string, SpeedSpot[]> = {};
  const todo: Array<{ id: string; duration: number }> = [];
  for (const s of scenes) {
    const hit = lsGet(keyOf(s));
    if (hit === null) todo.push(s);
    else if (hit !== "null") maps[s.id] = JSON.parse(hit) as SpeedSpot[];
  }
  for (let i = 0; i < todo.length; i += 4) {
    status(t("Speed maps from scene previews: {i}/{n}…", { i, n: todo.length }));
    const batch = todo.slice(i, i + 4);
    const res = await grayFrames(batch.map((s) => ({ key: s.id, preview: true, sceneId: s.id, fps: 15 })));
    for (const s of batch) {
      const r = res[s.id];
      const map = r && !r.error ? speedMapFromPreview(decodeGrayFrames(r.data, r.w, r.h, r.fps, r.t0), s.duration, cfg) : null;
      lsSet(keyOf(s), JSON.stringify(map));
      if (map) maps[s.id] = map;
    }
  }
  return maps;
}

const RHYTHM_WINDOW = 2.0;

const RHYTHM_V = 1;
/** A measured spot is remembered per browser (scene + start), so the same seed – or the same spot in another run – costs nothing again. */
const rhythmKey = (c: Pick<Clip, "sceneId" | "sourceIn">) => `pmv-creator:rhythm:${RHYTHM_V}:${c.sceneId}:${(Math.round(c.sourceIn * 20) / 20).toFixed(2)}`;
/** Clips per backend call (the backend allows 32; each call is one plugin process). */
const RHYTHM_BATCH = 32;

/** Motion rhythm at the start of each clip (2 s of its source at 30 fps). */
export async function measureRhythms(clips: Clip[], sources: Record<string, SourceMedia>, status: Status): Promise<Record<string, Rhythm | null>> {
  const out: Record<string, Rhythm | null> = {};
  const todo: Clip[] = [];
  for (const c of clips.filter((x) => sources[x.sceneId]?.path)) {
    const hit = lsGet(rhythmKey(c));
    if (hit === null) todo.push(c);
    else out[c.id] = JSON.parse(hit) as Rhythm | null;
  }
  for (let i = 0; i < todo.length; i += RHYTHM_BATCH) {
    status(t("Motion on the beat: {i}/{n} clips measured…", { i, n: todo.length }));
    const batch = todo.slice(i, i + RHYTHM_BATCH);
    const res = await grayFrames(batch.map((c) => ({ key: c.id, path: sources[c.sceneId].path, start: c.sourceIn, duration: RHYTHM_WINDOW, fps: 30 })));
    for (const c of batch) {
      const r = res[c.id];
      const pts = r && !r.error ? motionCurve(toFrames(decodeGrayFrames(r.data, r.w, r.h, r.fps, r.t0))) : null;
      out[c.id] = pts ? rhythmOf(pts) : null;
      // a backend failure (missing file, timeout) is not remembered – it may work next time
      if (r && !r.error) lsSet(rhythmKey(c), JSON.stringify(out[c.id]));
    }
  }
  return out;
}

export interface RunOutcome {
  result: GenerationResult;
  stats: GenerationStats;
  /** Clips adjusted by "motion on the beat". */
  synced: number;
  /** Scenes with a speed map (clip speed follows the music). */
  mapped: number;
  material: { mode: MaterialMode; availableSeconds: number };
}

export async function runGenerator(p: PmvProject, s: GeneratorSettings, playhead: number, status: Status): Promise<RunOutcome> {
  s = { ...s, clips: normalizeMaterialOptions(s.clips), style: { ...s.style, pictures: pictureSettings(s.style.pictures) } };
  const range = generationRange(p, s.target, playhead);
  if (!(range.to > range.from)) throw new Error(t("No range: without music choose “Bars” from the playhead."));

  status(t("Loading clips from Stash…"));
  const { pools, sources } = await collectPools(s.clips, p, s.seed);
  if (!pools.some((x) => x.length)) throw new Error(t("No matching clips – loosen the filters."));
  const material = { mode: s.clips.materialMode ?? "whole", availableSeconds: materialSeconds(pools.flat().flatMap((it) => allowedParts(it, p.exclusions))) };

  let energy;
  if (p.audio?.url) {
    status(t("Analysing music…"));
    const a = await getAudioAnalysis(p.audio.url);
    energy = peaksEnergy(a.peaks, a.peaksPerSecond, p.audio);
  }

  let speedMaps: Record<string, SpeedSpot[]> = {};
  if (s.select.paceMatch) {
    const durations = new Map<string, number>();
    for (const src of [...Object.values(p.sources), ...sources]) durations.set(src.sceneId, src.duration);
    const ids = [...new Set(pools.flat().filter((it) => !it.fixedStart).map((it) => it.snippet.sceneId))];
    speedMaps = await loadSpeedMaps(ids.map((id) => ({ id, duration: durations.get(id) ?? 0 })).filter((x) => x.duration > 0), status);
  }
  const speedPct = makePercentile(Object.values(speedMaps).flatMap((m) => m.map((x) => x.speed)));

  status(t("Cutting to the beat…"));
  const ps = s.style.pictures;
  const pictures = { main: [] as ImageMedia[], overlay: [] as ImageMedia[] };
  if (ps.picFlash || ps.picOverlay) {
    status(t("Loading pictures from Stash…"));
    if (ps.picFlash || ps.picOverSame) pictures.main = await collectImages(ps, s.clips, s.seed);
    if (ps.picOverlay) pictures.overlay = ps.picOverSame ? pictures.main : await collectImages(ps, s.clips, s.seed ^ 0x6f766572, true);
    if ((ps.picFlash && !pictures.main.length) || (ps.picOverlay && !pictures.overlay.length)) throw new Error(t("No images found for the pictures – loosen their filters."));
  }
  let percent = -1;
  const built = await buildGenerationAsync(p, s, range, { pools, sources, pictures, energy, context: { speedMaps, speedPct } }, (fraction) => {
    const next = Math.floor(fraction * 100);
    if (next !== percent) { percent = next; status(t("Cutting to the beat… {percent}%", { percent })); }
  });
  // (with split screens the clips go onto V1, whatever track was chosen)
  const onto = p.tracks.find((x) => x.id === built.result.trackId);
  if (onto?.locked) throw new Error(t("Track {name} is locked – unlock it (L) to generate onto it.", { name: onto.name }));

  let synced = 0;
  if (s.select.beatSync && built.result.clips.length) {
    const all = { ...p.sources, ...Object.fromEntries(sources.map((x) => [x.sceneId, x])) };
    // the clips of every field of the split screens too
    const lists = [built.result.clips, ...built.result.fields];
    const rhythms = await measureRhythms(lists.flat(), all, status);
    const done = lists.map((list) => applyBeatSync(list, rhythms, p.beatGrid.bpm, (id) => all[id]?.duration ?? 0, (c) => !!c.markerId));
    built.result.clips = done[0].clips;
    built.result.fields = done.slice(1).map((x) => x.clips);
    synced = done.reduce((n, x) => n + x.synced, 0);
  }
  return { ...built, synced, mapped: Object.keys(speedMaps).length, material };
}
