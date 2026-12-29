/**
 * Track-based timeline. Gestures never mutate anything while in flight: a drag only produces a
 * pending EditAction, the timeline renders applyEdit(project, pending) (exact WYSIWYG incl. ripple
 * and clamping), and pointer-up dispatches that same action -> one undo step per gesture.
 */
import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { overlapsExclusion } from "../../culling/culling";
import { uid } from "../../model/ids";
import { LAYOUT_INFO, type LayoutRange, cleanLayouts } from "../../model/layouts";
import { type Clip, type Track, audioEnd, clipEnd, clipSourceOut, projectDuration } from "../../model/project";
import { t } from "../../i18n";
import { useScenes } from "../../stash/sceneCache";
import type { StashScene } from "../../stash/types";
import { type EditAction, applyEdit } from "../../state/reducer";
import { useEditor } from "../../state/store";
import { clipFromSnippet, findClip } from "../../timeline/ops";
import { EPS, beatLength, clamp, formatBarBeat, formatTime, nearestGridTime, snapRange, snapTime } from "../../timeline/time";
import { SpriteThumb, sceneHue, transitionLabel } from "../common";
import { ClipActions, ClipNotice, ReplaceAllButton, SourceToggle } from "../monitor";
import { currentSnippetDrag, dropDuration, endSnippetDrag, markerAt, snapOptions, toggleMarkerAction, wholeSceneAction } from "../editing";
import { rememberWaveforms } from "../../state/prefs";
import { peaksProgress, usePeaksVersion } from "../peaks";
import { ClipWaves } from "./ClipWaves";
import { useAudioAnalysis, useListen, useSprites, useTransportTime } from "../hooks";
import { LayoutIcon, layoutLabel } from "../LayoutFields";
import { reviewCut } from "../review";
import { Waveform } from "./Waveform";
import { ClearTimelineButton } from "./ClearTimelineButton";
import { type PictureClip, createPicture } from "../../model/pictures";
import { defaultSettings } from "../../generator/generate";
import { pictureSettings } from "../../generator/pictures";
import { collectImages } from "../generator/run";

const HEAD_W = 120;
const RULER_H = 30;
const AUDIO_H = 56;
const LAY_H = 24;
const LANE_H = 52;
/** Video tracks while 〰 is on: the clips' sound gets its own band under thumbnail and label (NLEs expand tracks for audio too). */
const LANE_H_WAVES = 76;

type DragKind = "move" | "trim-start" | "trim-end" | "slip";
type LayoutDragKind = Exclude<DragKind, "slip">;

interface DragState {
  kind: DragKind;
  clip: Clip;
  trackId: string;
  x0: number;
  y0: number;
  moved: boolean;
}

function rulerStep(zoom: number): number {
  for (const s of [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120]) if (s * zoom >= 70) return s;
  return 300;
}

function rulerLabel(t: number, step: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${(step < 1 ? s.toFixed(2) : Math.round(s).toString()).padStart(step < 1 ? 5 : 2, "0")}`;
}

export function Timeline() {
  const { state, getState, dispatch, transport } = useEditor();
  const project = state.present;
  const ui = state.ui;
  const zoom = ui.zoom;
  const [pending, setPendingState] = useState<EditAction | null>(null);
  const pendingRef = useRef<EditAction | null>(null);
  const setPending = (a: EditAction | null) => {
    pendingRef.current = a;
    setPendingState(a);
  };
  const view = useMemo(() => (pending ? applyEdit(project, pending) : project), [project, pending]);
  const selectedScene = ui.selectedClipId ? findClip(project, ui.selectedClipId)?.clip.sceneId ?? null : null;
  const scrollRef = useRef<HTMLDivElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const latest = useRef({ project, ui });
  latest.current = { project, ui };
  const [vp, setVp] = useState({ left: 0, width: 1000 });
  const scenes = useScenes(useMemo(() => Object.keys(project.sources), [project.sources]));
  const { analysis } = useAudioAnalysis(project.audio?.url);
  const now = useTransportTime(transport, 100);
  usePeaksVersion();
  const waveLoad = ui.waveforms ? peaksProgress() : null;
  const laneH = ui.waveforms ? LANE_H_WAVES : LANE_H;

  const contentDur = Math.max(projectDuration(view) + 30, 60);
  const width = contentDur * zoom;

  useEffect(() => {
    const el = scrollRef.current!;
    let raf = 0;
    const update = () => {
      raf = 0;
      setVp({ left: el.scrollLeft, width: Math.max(0, el.clientWidth - HEAD_W) });
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    el.addEventListener("scroll", onScroll);
    const ro = new ResizeObserver(update);
    ro.observe(el);
    update();
    return () => {
      el.removeEventListener("scroll", onScroll);
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, []);

  // Playhead outside React: 60 fps without re-rendering the timeline.
  useEffect(() => {
    const update = () => {
      const x = transport.time * latest.current.ui.zoom;
      if (playheadRef.current) playheadRef.current.style.transform = `translateX(${x}px)`;
      const el = scrollRef.current;
      if (el && transport.playing) {
        const visible = el.clientWidth - HEAD_W;
        if (x > el.scrollLeft + visible - 30 || x < el.scrollLeft) el.scrollLeft = Math.max(0, x - 60);
      }
    };
    update();
    return transport.subscribe(update);
  }, [transport, zoom]);

  // wheel = horizontal scroll, shift+wheel = vertical, ctrl+wheel = zoom around the cursor
  useEffect(() => {
    const el = scrollRef.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const rect = el.getBoundingClientRect();
        const x = e.clientX - rect.left - HEAD_W;
        const z0 = latest.current.ui.zoom;
        const t = (el.scrollLeft + x) / z0;
        const z = clamp(z0 * (e.deltaY < 0 ? 1.2 : 1 / 1.2), 4, 1000);
        dispatch({ type: "ui", patch: { zoom: z } });
        requestAnimationFrame(() => (el.scrollLeft = t * z - x));
      } else if (e.shiftKey) {
        el.scrollTop += e.deltaY;
      } else {
        el.scrollLeft += e.deltaY + e.deltaX;
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [dispatch]);

  const timeAt = (clientX: number) => {
    const el = scrollRef.current!;
    return Math.max(0, (clientX - el.getBoundingClientRect().left - HEAD_W + el.scrollLeft) / latest.current.ui.zoom);
  };
  const trackAt = (clientX: number, clientY: number): string | null => {
    const hit = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    return hit?.closest<HTMLElement>("[data-track-id]")?.dataset.trackId ?? null;
  };

  // ------------------------------------------------------------------ clip drag / trim / slip
  const onMove = (e: PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    if (!d.moved && Math.abs(e.clientX - d.x0) < 3 && Math.abs(e.clientY - d.y0) < 3) return;
    d.moved = true;
    const { project: p, ui: u } = latest.current;
    const dx = (e.clientX - d.x0) / u.zoom;
    const opts = e.shiftKey ? null : snapOptions(p, u, transport.time, d.clip.id);
    const snap = (t: number) => (opts ? snapTime(t, opts) : t);
    const c = d.clip;
    let action: EditAction;
    switch (d.kind) {
      case "move": {
        const raw = Math.max(0, c.start + dx);
        const start = opts ? snapRange(raw, c.duration, opts) : raw;
        action = { type: "clip/move", clipId: c.id, trackId: trackAt(e.clientX, e.clientY) ?? d.trackId, start: Math.max(0, start), mode: u.editMode };
        break;
      }
      case "trim-start":
        action = { type: "clip/trim", clipId: c.id, edge: "start", time: snap(c.start + dx), mode: u.editMode };
        break;
      case "trim-end":
        action = { type: "clip/trim", clipId: c.id, edge: "end", time: snap(clipEnd(c) + dx), mode: u.editMode };
        break;
      case "slip":
        action = { type: "clip/slip", clipId: c.id, sourceIn: c.sourceIn - dx * c.speed };
        break;
    }
    setPending(action);
  };

  // A plain click shows the clip in the player: the playhead jumps to its start unless it is already inside.
  const showClip = (c: Clip) => {
    if (transport.time < c.start - EPS || transport.time >= clipEnd(c) - EPS) transport.seek(c.start);
  };

  const onUp = () => {
    window.removeEventListener("pointermove", onMove);
    const d = dragRef.current;
    dragRef.current = null;
    if (d?.moved && pendingRef.current) dispatch(pendingRef.current);
    else if (d && !d.moved && d.kind === "move") showClip(d.clip);
    setPending(null);
  };

  const beginDrag = (e: React.PointerEvent, clip: Clip, track: Track, kind: DragKind) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    dispatch({ type: "ui", patch: { selectedClipId: clip.id, selectedLayoutId: null } });
    if (track.locked) {
      showClip(clip);
      return;
    }
    dragRef.current = { kind: kind === "move" && e.altKey ? "slip" : kind, clip, trackId: track.id, x0: e.clientX, y0: e.clientY, moved: false };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
  };
  // Stable identities so memoised ClipBlocks only re-render when their own clip changes.
  const handlers = useRef({ beginDrag, openSource: (c: Clip) => dispatch({ type: "ui", patch: { activeSceneId: c.sceneId, activeSceneSeek: c.sourceIn } }) });
  handlers.current.beginDrag = beginDrag;
  const stable = useMemo(
    () => ({
      beginDrag: (e: React.PointerEvent, c: Clip, t: Track, k: DragKind) => handlers.current.beginDrag(e, c, t, k),
      openSource: (c: Clip) => handlers.current.openSource(c),
    }),
    [],
  );

  // ------------------------------------------------------------------ split screen ranges: move / change length
  const layDragRef = useRef<{ kind: LayoutDragKind; range: LayoutRange | PictureClip; x0: number; moved: boolean } | null>(null);
  const onLayMove = (e: PointerEvent) => {
    const d = layDragRef.current;
    if (!d) return;
    if (!d.moved && Math.abs(e.clientX - d.x0) < 3) return;
    d.moved = true;
    const { project: p, ui: u } = latest.current;
    const dx = (e.clientX - d.x0) / u.zoom;
    const opts = e.shiftKey ? null : snapOptions(p, u, transport.time, d.range.id);
    const snap = (t: number) => (opts ? snapTime(t, opts) : t);
    const r = d.range;
    const end = r.start + r.duration;
    const min = 1 / p.output.fps;
    let start = r.start;
    let stop = end;
    if (d.kind === "move") {
      const raw = Math.max(0, r.start + dx);
      start = Math.max(0, opts ? snapRange(raw, r.duration, opts) : raw);
      stop = start + r.duration;
    } else if (d.kind === "trim-start") start = clamp(snap(r.start + dx), 0, end - min);
    else stop = Math.max(r.start + min, snap(end + dx));
    setPending("images" in r ? { type: "picture/put", picture: { ...r, start, duration: stop - start } } : { type: "layout/put", layout: { ...r, start, duration: stop - start } });
  };
  const onLayUp = () => {
    window.removeEventListener("pointermove", onLayMove);
    const d = layDragRef.current;
    layDragRef.current = null;
    if (d?.moved && pendingRef.current) dispatch(pendingRef.current);
    else if (d && !d.moved && (transport.time < d.range.start - EPS || transport.time >= d.range.start + d.range.duration - EPS)) transport.seek(d.range.start);
    setPending(null);
  };
  const beginLayDrag = (e: React.PointerEvent, range: LayoutRange | PictureClip, kind: LayoutDragKind) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    dispatch({ type: "ui", patch: "images" in range ? { selectedPictureId: range.id } : { selectedLayoutId: range.id } });
    layDragRef.current = { kind, range, x0: e.clientX, moved: false };
    window.addEventListener("pointermove", onLayMove);
    window.addEventListener("pointerup", onLayUp, { once: true });
  };
  /** + : a 2-way split screen of two bars from the bar at the playhead (it replaces what lies there). */
  const addLayout = () => {
    const { project: p } = latest.current;
    const bar = beatLength(p.beatGrid) * p.beatGrid.beatsPerBar;
    let start = Math.max(0, nearestGridTime(transport.time, p.beatGrid, p.beatGrid.beatsPerBar));
    if (start > transport.time + EPS) start = Math.max(0, start - bar);
    const layout: LayoutRange = { id: uid("lay"), start, duration: 2 * bar, kind: "duo", dir: "cols" };
    dispatch({ type: "layout/put", layout });
    dispatch({ type: "ui", patch: { selectedLayoutId: layout.id, selectedClipId: null } });
  };

  // ------------------------------------------------------------------ drop from the bin
  const [pictureBusy, setPictureBusy] = useState(false);
  const [pictureError, setPictureError] = useState("");
  const addPicture = async () => {
    const p = getState().present;
    const start = Math.max(0, nearestGridTime(transport.time, p.beatGrid, 1));
    setPictureBusy(true); setPictureError("");
    try {
      const s = p.generator?.settings ?? defaultSettings(p.tracks[0].id);
      const media = await collectImages(pictureSettings(s.style.pictures), s.clips, s.seed + p.pictures.length);
      if (!media.length) throw new Error(t("No images found for the pictures – loosen their filters."));
      if (getState().present.id !== p.id) return;
      const picture = createPicture("flash", start, beatLength(p.beatGrid), [media[0].imageId]);
      dispatch({ type: "picture/put", picture, images: media });
      dispatch({ type: "ui", patch: { selectedPictureId: picture.id } });
    } catch (e) { setPictureError(String(e)); } finally { setPictureBusy(false); }
  };

  const dropAction = (e: React.DragEvent): EditAction | null => {
    const payload = currentSnippetDrag();
    if (!payload) return null;
    const { project: p, ui: u } = latest.current;
    const trackId = trackAt(e.clientX, e.clientY);
    if (!trackId) return null;
    const opts = snapOptions(p, u, transport.time);
    const raw = timeAt(e.clientX);
    if (payload.source) {
      const start = opts ? snapRange(raw, payload.source.duration, opts) : raw;
      return wholeSceneAction(p, u, payload.source, start, trackId, payload.clipId);
    }
    const s = p.bin.find((x) => x.id === payload.snippetId);
    if (!s) return null;
    const duration = dropDuration(p, u, s);
    const start = opts ? snapRange(raw, duration, opts) : raw;
    return { type: "clip/insert", trackId, clip: { ...clipFromSnippet(s, start, { duration, volume: p.clipVolume }), id: payload.clipId }, mode: u.editMode };
  };

  // ------------------------------------------------------------------ rendering helpers
  const g = view.beatGrid;
  const beatPx = beatLength(g) * zoom;
  const barPx = beatPx * g.beatsPerBar;
  const gridStyle: React.CSSProperties =
    beatPx >= 5
      ? {
          backgroundImage: `linear-gradient(to right, var(--pmv-grid-bar) 1px, transparent 1px), linear-gradient(to right, var(--pmv-grid-beat) 1px, transparent 1px)`,
          backgroundSize: `${barPx}px 100%, ${beatPx}px 100%`,
          backgroundPosition: `${(g.offset % (beatLength(g) * g.beatsPerBar)) * zoom}px 0, ${(g.offset % beatLength(g)) * zoom}px 0`,
          width,
        }
      : { width };

  const step = rulerStep(zoom);
  const t0 = vp.left / zoom;
  const t1 = (vp.left + vp.width) / zoom;
  const ticks: number[] = [];
  for (let t = Math.floor(t0 / step) * step; t <= t1 + step; t += step) ticks.push(t);
  const bars: number[] = [];
  if (barPx >= 28) {
    const first = Math.floor((t0 - g.offset) / (beatLength(g) * g.beatsPerBar));
    for (let b = first; ; b++) {
      const t = g.offset + b * beatLength(g) * g.beatsPerBar;
      if (t > t1) break;
      if (t >= 0) bars.push(t);
    }
  }

  const seekFromPointer = (e: React.PointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    transport.seek(timeAt(e.clientX));
  };

  return (
    <div className="pmv-timeline">
      <div className="pmv-tl-toolbar">
        <span className="pmv-mono">{formatTime(now)}</span>
        <span className="pmv-mono pmv-dim">{formatBarBeat(now, project.beatGrid)}</span>
        <span className="pmv-btn-group">
          <button className="btn btn-sm btn-secondary" title={t("Previous cut: selects the clip and plays from a second before it ([ or ↑)")} onClick={() => reviewCut(getState(), dispatch, transport, -1)}>
            ⏮
          </button>
          <button className="btn btn-sm btn-secondary" title={t("Next cut: selects the clip and plays from a second before it (] or ↓) – press again for the one after")} onClick={() => reviewCut(getState(), dispatch, transport, 1)}>
            ⏭
          </button>
        </span>
        <ListenVolume />
        <span className="pmv-spacer" />
        <SourceToggle />
        <ReplaceAllButton />
        <ClearTimelineButton />
        <ClipActions />
        <span className="pmv-spacer" />
        {ui.advanced && (
          <>
            <button
              className="btn btn-sm btn-secondary"
              title={
                markerAt(project, now)
                  ? t("Removes the timeline marker at the playhead (M)")
                  : t("Timeline marker at the playhead – a note for yourself in the ruler (a click there jumps to it) that goes into the OTIO export; not a Stash marker. On a marker the button removes it (M)")
              }
              onClick={() => dispatch(toggleMarkerAction(project, transport.time))}
            >
              ◆ {markerAt(project, now) ? t("Remove marker") : t("Timeline marker")}
            </button>
            <button className="btn btn-sm btn-secondary" onClick={() => dispatch({ type: "track/add" })}>
              + {t("Track")}
            </button>
          </>
        )}
        <button
          className={`btn btn-sm ${ui.waveforms ? "btn-primary" : "btn-secondary"}`}
          title={t("Shows the clips' sound over the clips. The sound of every scene in view is worked out once on the server (it reads the whole file) and kept.")}
          onClick={() => {
            rememberWaveforms(!ui.waveforms);
            dispatch({ type: "ui", patch: { waveforms: !ui.waveforms } });
          }}
        >
          〰 {t("Waveform")}
        </button>
        {waveLoad && waveLoad.loading > 0 && <span className="pmv-li-meta">{t("Waveform: {n} of {m} scenes", { n: waveLoad.total - waveLoad.loading, m: waveLoad.total })}</span>}
        <button className="btn btn-sm btn-secondary" title={t("Zoom out")} onClick={() => dispatch({ type: "ui", patch: { zoom: clamp(zoom / 1.5, 4, 1000) } })}>
          −
        </button>
        <button className="btn btn-sm btn-secondary" title={t("Zoom in")} onClick={() => dispatch({ type: "ui", patch: { zoom: clamp(zoom * 1.5, 4, 1000) } })}>
          +
        </button>
        <button
          className="btn btn-sm btn-secondary"
          title={t("Fit the whole sequence")}
          onClick={() => {
            const dur = Math.max(10, projectDuration(project));
            dispatch({ type: "ui", patch: { zoom: clamp((vp.width - 20) / dur, 4, 1000) } });
            if (scrollRef.current) scrollRef.current.scrollLeft = 0;
          }}
        >
          {t("Fit")}
        </button>
      </div>
      <ClipNotice />

      <div
        className="pmv-tl-scroll"
        ref={scrollRef}
        onDragOver={(e) => {
          const a = dropAction(e);
          if (!a) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          setPending(a);
        }}
        onDragLeave={(e) => {
          if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setPending(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          const a = dropAction(e) ?? pendingRef.current;
          if (a) dispatch(a);
          setPending(null);
          endSnippetDrag();
        }}
      >
        <div className="pmv-tl-grid" style={{ width: width + HEAD_W }}>
          <div className="pmv-tl-row pmv-tl-ruler-row" style={{ height: RULER_H }}>
            <div className="pmv-tl-head">{project.beatGrid.bpm} BPM</div>
            <div className="pmv-ruler" style={{ width }} onPointerDown={seekFromPointer} onPointerMove={(e) => e.buttons === 1 && transport.seek(timeAt(e.clientX))}>
              {ticks.map((t) => (
                <span key={`t${t}`} className="pmv-ruler-tick" style={{ left: t * zoom }}>
                  {rulerLabel(t, step)}
                </span>
              ))}
              {bars.map((t) => (
                <span key={`b${t}`} className="pmv-ruler-bar" style={{ left: t * zoom }}>
                  {Math.round((t - g.offset) / (beatLength(g) * g.beatsPerBar)) + 1}
                </span>
              ))}
              {project.markers.map((m) => (
                <span
                  key={m.id}
                  className="pmv-ruler-marker"
                  style={{ left: m.time * zoom }}
                  title={t("{label} – click: jump there, then “◆ Remove marker” above the timeline takes it away (a double-click here does too)", { label: m.label })}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    transport.seek(m.time);
                  }}
                  onDoubleClick={() => dispatch({ type: "marker/remove", markerId: m.id })}
                >
                  ◆
                </span>
              ))}
            </div>
          </div>

          <div className="pmv-tl-row" style={{ height: AUDIO_H }}>
            <div className="pmv-tl-head pmv-tl-head-audio">
              <span className="pmv-track-name" title={project.audio?.name}>
                ♪ {project.audio ? project.audio.name || t("Music") : t("no music")}
              </span>
              {project.audio && <MusicLevel gainDb={project.audio.gainDb} />}
            </div>
            <div className="pmv-lane pmv-lane-audio" style={{ ...gridStyle, height: AUDIO_H }} onPointerDown={seekFromPointer}>
              {project.audio && (
                <>
                  <div className="pmv-audio-region" style={{ left: project.audio.start * zoom, width: (audioEnd(project.audio) - project.audio.start) * zoom }} />
                  <Waveform audio={project.audio} grid={project.beatGrid} analysis={analysis} zoom={zoom} left={vp.left} width={vp.width} height={AUDIO_H} />
                </>
              )}
            </div>
          </div>

          <div className="pmv-tl-row pmv-tl-lay-row" style={{ height: LAY_H }}>
            <div className="pmv-tl-head pmv-tl-head-lay">
              <span className="pmv-track-name" title={t("Split screens: in these ranges the picture shows several tracks at once – V1 (the bottom one) in the first field, V2 in the second …")}>
                ⊞ {t("Split screens")}
              </span>
              <button className="pmv-tbtn" title={t("Add a split screen at the playhead (2-way, two bars) – then pick its layout on the right")} onClick={addLayout}>
                +
              </button>
            </div>
            <div
              className="pmv-lane pmv-lane-lay"
              style={{ ...gridStyle, height: LAY_H }}
              onPointerDown={(e) => {
                if (e.target !== e.currentTarget) return;
                dispatch({ type: "ui", patch: { selectedLayoutId: null } });
                seekFromPointer(e);
              }}
            >
              {view.layouts.map((r) => (
                <LayoutBlock key={r.id} range={r} zoom={zoom} selected={ui.selectedLayoutId === r.id} onPointerDown={beginLayDrag} />
              ))}
            </div>
          </div>

          {(ui.advanced || view.pictures.length > 0) && <div className="pmv-tl-row pmv-pictures-row" style={{ height: LAY_H * 2 }}>
            <div className="pmv-tl-head pmv-tl-head-lay"><span className="pmv-track-name">▣ {t("Pictures")}</span>
              <button className="pmv-tbtn" disabled={pictureBusy} onClick={() => void addPicture()}>+ {t("Add")}</button></div>
            <div className="pmv-lane pmv-lane-lay" style={{ ...gridStyle, height: LAY_H * 2 }} onPointerDown={(e) => { if (e.target === e.currentTarget) { dispatch({ type: "ui", patch: { selectedPictureId: null } }); seekFromPointer(e); } }}>
              {view.pictures.map((r) => <div key={r.id} className={`pmv-picture-block is-${r.kind} ${ui.selectedPictureId === r.id ? "is-selected" : ""}`} style={{ left: r.start * zoom, width: Math.max(3, r.duration * zoom), top: r.kind === "flash" ? 1 : LAY_H + 1 }} onPointerDown={(e) => beginLayDrag(e, r, "move")} title={`${r.kind === "flash" ? t("Image flash") : t("Image overlay")} · ${r.images.length}`}>
                <span className="pmv-picture-edge is-start" onPointerDown={(e) => beginLayDrag(e, r, "trim-start")} />
                <span>{r.kind === "flash" ? t("Image flash") : t("Image overlay")}</span>
                <span className="pmv-picture-edge is-end" onPointerDown={(e) => beginLayDrag(e, r, "trim-end")} />
              </div>)}
              {pictureError && <div className="pmv-picture-error" role="alert">{pictureError}</div>}
            </div>
          </div>}

          {view.tracks.map((track, trackIdx) => (
            <div key={track.id} className={`pmv-tl-row ${track.muted ? "is-muted" : ""} ${track.locked ? "is-locked" : ""}`} style={{ height: laneH }}>
              <TrackHead track={track} canRemove={view.tracks.length > 1} />
              <div
                className="pmv-lane"
                data-track-id={track.id}
                style={{ ...gridStyle, height: laneH }}
                onPointerDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  dispatch({ type: "ui", patch: { selectedClipId: null, selectedLayoutId: null } });
                  seekFromPointer(e);
                }}
              >
                {layoutBands(view.layouts, view.tracks.length, trackIdx, zoom)}
                {track.clips.map((c) => (
                  <ClipBlock
                    key={c.id}
                    clip={c}
                    track={track}
                    zoom={zoom}
                    scene={scenes[c.sceneId]}
                    sourceTitle={view.sources[c.sceneId]?.title ?? null}
                    excluded={overlapsExclusion(view.exclusions, c.sceneId, c.sourceIn, clipSourceOut(c))}
                    selected={ui.selectedClipId === c.id}
                    sameScene={c.sceneId === selectedScene && ui.selectedClipId !== c.id}
                    ghost={pending !== null && "clipId" in pending && pending.clipId === c.id}
                    onPointerDown={stable.beginDrag}
                    onOpenSource={stable.openSource}
                  />
                ))}
                {ui.waveforms && <ClipWaves clips={track.clips} sources={view.sources} zoom={zoom} left={vp.left} width={vp.width} height={laneH} band={LANE_H_WAVES - LANE_H} />}
              </div>
            </div>
          ))}

          <div className="pmv-playhead" ref={playheadRef} style={{ left: HEAD_W }} />
        </div>
      </div>
    </div>
  );
}

/** On a track lane, where split screens are: a field shows this track there – or it is not seen there at all. */
function layoutBands(layouts: LayoutRange[], tracks: number, trackIdx: number, zoom: number): React.ReactNode {
  // the bottom track is group 0
  const group = tracks - 1 - trackIdx;
  return cleanLayouts(layouts).map((r) => {
    const field = group < LAYOUT_INFO[r.kind].groups;
    return (
      <div
        key={r.id}
        className={`pmv-lane-band ${field ? "is-field" : "is-hidden"}`}
        style={{ left: r.start * zoom, width: Math.max(1, r.duration * zoom) }}
        title={field ? t("Split screen: field {n} shows this track", { n: group + 1 }) : t("Split screen: this track is not seen here")}
      />
    );
  });
}

/** A split screen range on its lane: drag moves it, its edges change its length. */
function LayoutBlock({ range, zoom, selected, onPointerDown }: { range: LayoutRange; zoom: number; selected: boolean; onPointerDown: (e: React.PointerEvent, range: LayoutRange, kind: LayoutDragKind) => void }) {
  const width = Math.max(2, range.duration * zoom);
  const title = [
    layoutLabel(range.kind),
    `${formatTime(range.start)} → ${formatTime(range.start + range.duration)} (${range.duration.toFixed(3)} s)`,
    t("Drag: move · edges: change its length · Shift: no snapping · Del: back to full screen"),
  ].join("\n");
  return (
    <div className={`pmv-lay-block ${selected ? "is-selected" : ""}`} style={{ left: range.start * zoom, width }} title={title} onPointerDown={(e) => onPointerDown(e, range, "move")}>
      {width > 22 && <LayoutIcon kind={range.kind} dir={range.dir} />}
      {width > 80 && <span className="pmv-lay-name">{layoutLabel(range.kind)}</span>}
      <div className="pmv-clip-handle is-left" onPointerDown={(e) => onPointerDown(e, range, "trim-start")} />
      <div className="pmv-clip-handle is-right" onPointerDown={(e) => onPointerDown(e, range, "trim-end")} />
    </div>
  );
}

function TrackHead({ track, canRemove }: { track: Track; canRemove: boolean }) {
  const { dispatch } = useEditor();
  const [editing, setEditing] = useState(false);
  return (
    <div className="pmv-tl-head" data-track-id={track.id}>
      {editing ? (
        <input
          className="form-control form-control-sm"
          autoFocus
          defaultValue={track.name}
          onBlur={(e) => {
            setEditing(false);
            if (e.target.value.trim()) dispatch({ type: "track/update", trackId: track.id, patch: { name: e.target.value.trim() } });
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" || e.key === "Escape") (e.target as HTMLInputElement).blur();
          }}
        />
      ) : (
        <span className="pmv-track-name" onDoubleClick={() => setEditing(true)} title={t("Double-click: rename")}>
          {track.name}
        </span>
      )}
      <button className={`pmv-tbtn ${track.muted ? "is-on" : ""}`} title={t("Hide track")} onClick={() => dispatch({ type: "track/update", trackId: track.id, patch: { muted: !track.muted } })}>
        M
      </button>
      <button className={`pmv-tbtn ${track.locked ? "is-on" : ""}`} title={t("Lock track")} onClick={() => dispatch({ type: "track/update", trackId: track.id, patch: { locked: !track.locked } })}>
        L
      </button>
      {canRemove && (
        <button className="pmv-tbtn" title={t("Delete track")} onClick={() => (track.clips.length === 0 || window.confirm(t("Delete track {name} with {n} clips?", { name: track.name, n: track.clips.length }))) && dispatch({ type: "track/remove", trackId: track.id })}>
          ✕
        </button>
      )}
    </div>
  );
}

// a slider keeps the focus after a drag – hand it back so Space plays again
const blurAfterDrag = (e: React.PointerEvent<HTMLInputElement>) => e.currentTarget.blur();

/** 🔊 How loud the preview plays in this browser – the rendered PMV and a quick recording keep their level. */
function ListenVolume() {
  const { transport } = useEditor();
  const listen = useListen(transport);
  const off = listen.muted || listen.volume <= 0;
  return (
    <span className="pmv-vol">
      <button className="btn btn-sm btn-secondary" title={off ? t("Sound on") : t("Mute the preview")} onClick={() => transport.setListen(off ? { muted: false, volume: listen.volume || 1 } : { muted: true })}>
        {off ? "🔇" : "🔊"}
      </button>
      <input
        type="range"
        min={0}
        max={1}
        step={0.05}
        value={listen.muted ? 0 : listen.volume}
        title={t("Listening volume: how loud the preview plays in this browser – the PMV itself stays as it is")}
        onChange={(e) => transport.setListen({ volume: +e.target.value, muted: false })}
        onPointerUp={blurAfterDrag}
      />
    </span>
  );
}

/** ♪ Volume of the music in the PMV (the render's gain in dB, shown as %), right at the music lane. */
function MusicLevel({ gainDb }: { gainDb: number }) {
  const { dispatch } = useEditor();
  const amp = 10 ** (gainDb / 20);
  const set = (v: number) => dispatch({ type: "audio/update", patch: { gainDb: v > 0 ? clamp(Math.round(200 * Math.log10(v)) / 10, -60, 24) : -60 } });
  return (
    <span className="pmv-vol" title={t("Music volume in the PMV – above 100 % only the render gets louder · double-click: 100 %")}>
      <input type="range" min={0} max={2} step={0.05} value={Math.min(2, amp)} onChange={(e) => set(+e.target.value)} onDoubleClick={() => set(1)} onPointerUp={blurAfterDrag} />
      <span className="pmv-mono">{Math.round(amp * 100)}%</span>
    </span>
  );
}

interface ClipBlockProps {
  clip: Clip;
  track: Track;
  zoom: number;
  scene: StashScene | undefined;
  sourceTitle: string | null;
  excluded: boolean;
  selected: boolean;
  /** Same scene as the selected clip – shows which clips "all clips of that scene" would change. */
  sameScene: boolean;
  ghost: boolean;
  onPointerDown: (e: React.PointerEvent, clip: Clip, track: Track, kind: DragKind) => void;
  onOpenSource: (clip: Clip) => void;
}

const ClipBlock = memo(function ClipBlock({ clip, track, zoom, scene, sourceTitle, excluded, selected, sameScene, ghost, onPointerDown, onOpenSource }: ClipBlockProps) {
  const sprites = useSprites(scene?.paths.vtt);
  const width = Math.max(2, clip.duration * zoom);
  const missing = sourceTitle === null;
  const title = [
    clip.label || sourceTitle,
    `${formatTime(clip.start)} → ${formatTime(clipEnd(clip))} (${clip.duration.toFixed(3)} s)`,
    t("Source {from} – {to}", { from: formatTime(clip.sourceIn), to: formatTime(clipSourceOut(clip)) }),
    clip.speed !== 1 ? t("Speed {speed}×", { speed: clip.speed }) : "",
    clip.volume > 0 ? t("Clip audio {pct} %", { pct: Math.round(clip.volume * 100) }) : "",
    excluded ? t("⚠ overlaps an excluded range") : "",
    clip.pinned ? t("📌 kept when generating again") : "",
    t("Drag: move · edges: trim · Alt+drag: slip · Shift: no snapping · double-click: edit the source"),
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <div
      className={`pmv-clip ${selected ? "is-selected" : ""} ${sameScene ? "is-same-scene" : ""} ${ghost ? "is-ghost" : ""} ${excluded ? "is-excluded" : ""} ${missing ? "is-missing" : ""} ${clip.pinned ? "is-pinned" : ""}`}
      style={{ left: clip.start * zoom, width, ["--hue" as string]: sceneHue(clip.sceneId) }}
      title={title}
      onPointerDown={(e) => onPointerDown(e, clip, track, "move")}
      onDoubleClick={() => onOpenSource(clip)}
    >
      {width > 40 && (
        <div className="pmv-clip-thumb">
          <SpriteThumb sheet={sprites} t={clip.sourceIn} height={LANE_H - 18} fallback={scene?.paths.screenshot} />
        </div>
      )}
      <div className="pmv-clip-label">
        {clip.pinned && <span className="pmv-badge">📌</span>}
        {clip.volume > 0 && <span className="pmv-badge">🔊</span>}
        {clip.speed !== 1 && <span className="pmv-badge">{Number(clip.speed.toFixed(2))}×</span>}
        {clip.label || sourceTitle || clip.sceneId}
      </div>
      {clip.transitionIn && <div className="pmv-clip-trans" style={{ width: Math.min(width / 2, (clip.transitionIn.duration / 2) * zoom) }} title={transitionLabel(clip.transitionIn.type)} />}
      <div className="pmv-clip-handle is-left" onPointerDown={(e) => onPointerDown(e, clip, track, "trim-start")} />
      <div className="pmv-clip-handle is-right" onPointerDown={(e) => onPointerDown(e, clip, track, "trim-end")} />
    </div>
  );
});
