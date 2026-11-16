import { describe, expect, it } from "vitest";
import { cleanPictures, carvePictures, createPicture, PictureIndex, overlayAlpha, pictureSpans, resolvePictureFit } from "../src/model/pictures";
import { createProject, migrateProject } from "../src/model/project";
import { applyEdit, editorReducer, initialEditorState } from "../src/state/reducer";
import { buildRenderPlan, MAX_PICTURE_INPUTS } from "../src/export/renderPlan";
import { clip, project } from "./helpers";
import { pictureSettings, planPictures } from "../src/generator/pictures";
import { analyzeBeats } from "../src/generator/rhythm";
import { applyGeneration, buildGeneration, defaultSettings } from "../src/generator/generate";
import { buildImageFilter } from "../src/generator/material";
import { buildEdl } from "../src/export/edl";
import { buildOtio } from "../src/export/otio";

describe("pictures", () => {
  it("plans identical pictures with a seed and only starts overlays on downbeats", () => {
    const beats = analyzeBeats({ bpm: 120, offset: 0, beatsPerBar: 4 }, 0, 30);
    const s = pictureSettings({ picFlash: true, picFlashPct: 100, picFlashMode: "both", picOverlay: true, picOverlayPct: 100, picOverlayLen: 6 });
    const pool = { main: ["1", "2", "3"], overlay: ["4", "5"] };
    const a = planPictures(beats, s, 123, pool, 30, 0.5);
    expect(a).toEqual(planPictures(beats, s, 123, pool, 30, 0.5));
    expect(a).not.toEqual(planPictures(beats, s, 456, pool, 30, 0.5));
    expect(a.filter((x) => x.kind === "overlay").every((x) => x.start % 2 === 0)).toBe(true);
    for (const kind of ["flash", "overlay"]) {
      const list = a.filter((x) => x.kind === kind);
      expect(list.every((x, i) => !i || x.start >= list[i - 1].start + list[i - 1].duration - 1e-6)).toBe(true);
    }
    expect(planPictures(beats, pictureSettings(), 123, pool, 30, 0.5)).toEqual([]);
  });
  it("follows energy for automatic rates and loud burst lengths, and keeps probabilities of zero", () => {
    const beats = analyzeBeats({ bpm: 120, offset: 0, beatsPerBar: 4 }, 0, 2).slice(0, 1);
    const s = pictureSettings({ picFlash: true, picFlashPct: 100, picFlashMode: "burst", picFlashLoud: true, picFlashLen: 2, picFlashLenMax: 6, picRateMin: 1, picRateMax: 8 });
    const plan = (e: number) => planPictures([{ ...beats[0], e }], s, 1, { main: ["1"], overlay: [] }, 20, 0.5)[0];
    expect(plan(0.1).images).toHaveLength(2);
    expect(plan(0.8).images).toHaveLength(48);
    expect(plan(0.8).step).toBe(0.5 / 8);
    expect(planPictures(beats, { ...s, picFlashPct: 0, picFlashPctMax: 0 }, 1, { main: ["1"], overlay: [] }, 2, 0.5)).toEqual([]);
  });
  it("replaces automatic blocks in range but protects manually edited blocks", () => {
    const p = project([clip("1", 0, 10)]);
    const manual = createPicture("flash", 1, 2, ["1"]);
    p.pictures = [manual, createPicture("overlay", 0, 3, ["1"], { auto: true }), createPicture("flash", 8, 1, ["1"], { auto: true })];
    const s = defaultSettings(p.tracks[0].id);
    const { result } = buildGeneration(p, s, { from: 0, to: 4 }, { pools: [], sources: [], context: { speedMaps: {}, speedPct: () => null } });
    result.clips = [clip("1", 0, 4)];
    result.pictures = [createPicture("flash", 2, 1, ["2"], { auto: true }), createPicture("overlay", 0, 4, ["2"], { auto: true })];
    const q = applyGeneration(p, result);
    expect(q.pictures.find((x) => x.id === manual.id)).toEqual(manual);
    expect(q.pictures.some((x) => x.start === 8)).toBe(true);
    expect(q.pictures.filter((x) => x.kind === "overlay").map((x) => x.images)).toEqual([["2"]]);
    expect(q.pictures.filter((x) => x.kind === "flash")).toHaveLength(2);
  });
  it("builds image filters with clip modes, separate overlay selection and hidden folders", () => {
    const clips = defaultSettings("t").clips;
    clips.tags = [{ id: "1", name: "A" }]; clips.xtags = [{ id: "9", name: "X" }];
    const s = pictureSettings({ picSame: true, picOverSame: false, picOverTags: [{ id: "2", name: "B" }], picShape: "portrait" });
    const f = buildImageFilter(s, clips, false, ["7"]);
    expect(f).toMatchObject({ files_filter: { parent_folder: { value: ["7"], modifier: "EXCLUDES", depth: -1 } }, AND: { tags: { value: ["1"], excludes: ["9"], modifier: "INCLUDES_ALL" }, orientation: { value: ["PORTRAIT"] } } });
    expect(buildImageFilter(s, clips, true).tags).toEqual({ value: ["2"], modifier: "INCLUDES", depth: 0 });
  });
  it("migrates older projects and sanitizes invalid blocks without mutating them", () => {
    const p = createProject();
    const { pictures: _, images: __, ...old } = p;
    expect(migrateProject(old).pictures).toEqual([]);
    expect(migrateProject(old).images).toEqual({});
    const a = createPicture("flash", -1, 3, ["1"], { opacity: 4, step: -1 });
    const b = createPicture("flash", 1, 2, ["2"]);
    const over = createPicture("overlay", 0, 3, ["3"]);
    const clean = cleanPictures([b, a, over, { ...b, duration: NaN }]);
    expect(clean.map((x) => [x.start, x.duration, x.kind])).toEqual([[0, 1, "flash"], [0, 3, "overlay"], [1, 2, "flash"]]);
    expect(clean[0].opacity).toBe(0.9);
    expect(a.start).toBe(-1);
    expect(a.duration).toBe(3);
  });
  it("carves only the chosen kind", () => {
    const a = createPicture("flash", 0, 5, ["1"]);
    const b = createPicture("overlay", 0, 5, ["2"]);
    const result = carvePictures([a, b], "flash", 1, 3);
    expect(result.map((x) => [x.start, x.duration])).toEqual([[0, 1], [3, 2], [0, 5]]);
    expect(new Set(result.map((x) => x.id)).size).toBe(3);
  });
  it("quantizes absolute burst boundaries without gaps or drift", () => {
    const a = createPicture("flash", 0.1, 1, ["1", "2", "3"], { step: 1 / 7 });
    const spans = pictureSpans([a], 30);
    expect(spans[0].from).toBe(3);
    expect(spans[spans.length - 1]?.to).toBe(33);
    expect(spans.every((s, i) => !i || s.from === spans[i - 1].to)).toBe(true);
    const index = new PictureIndex([a], 30);
    for (const s of spans) expect(index.flashAt(s.from)?.imageId).toBe(s.imageId);
    expect(index.flashAt(33)).toBeNull();
  });
  it("resolves auto fit and multiplies both overlay ramps", () => {
    expect(resolvePictureFit("auto", { width: 1800, height: 1080 }, 16 / 9)).toBe("cover");
    expect(resolvePictureFit("auto", { width: 900, height: 1600 }, 16 / 9)).toBe("contain");
    const s = pictureSpans([createPicture("overlay", 1, 0.2, ["1"], { opacity: 0.6 })], 30)[0];
    expect(overlayAlpha(s, 30, 30)).toBe(0);
    expect(overlayAlpha(s, 33, 30)).toBeCloseTo(0.6 * (2 / 3) ** 2);
  });
  it("keeps edits undoable, coalesces by block and clears exclusive selection", () => {
    let state = initialEditorState(project([clip("1", 0, 10)]));
    const picture = createPicture("flash", 1, 2, ["1"], { auto: true });
    state = editorReducer(state, { type: "picture/put", picture }, 100);
    state = editorReducer(state, { type: "picture/put", picture: { ...picture, opacity: 0.5 } }, 200);
    expect(state.past).toHaveLength(1);
    expect(state.present.pictures[0].auto).toBe(false);
    state = editorReducer(state, { type: "ui", patch: { selectedClipId: state.present.tracks[0].clips[0].id } });
    state = editorReducer(state, { type: "ui", patch: { selectedPictureId: picture.id } });
    expect(state.ui.selectedClipId).toBeNull();
    state = editorReducer(state, { type: "picture/remove", pictureId: picture.id });
    expect(state.ui.selectedPictureId).toBeNull();
    state = editorReducer(state, { type: "undo" });
    expect(state.present.pictures).toHaveLength(1);
    expect(applyEdit(state.present, { type: "timeline/clear" }).pictures).toEqual([]);
  });
  it("splits many image inputs, keeps source time and local block clocks, and warns on missing files", () => {
    const p = project([clip("1", 0, 20)]);
    const ids = Array.from({ length: 30 }, (_, i) => String(i + 1));
    p.images = Object.fromEntries(ids.map((id) => [id, { imageId: id, path: `/images/${id}.png`, title: id, width: 100, height: 100 }]));
    p.pictures = [createPicture("flash", 0, 15, ids, { step: 0.5 }), createPicture("overlay", 2, 16, ["1"]), createPicture("flash", 19, 1, ["404"])];
    const { plan, warnings } = buildRenderPlan(p);
    expect(plan.pieces.length).toBeGreaterThan(1);
    expect(plan.pieces.reduce((n, x) => n + x.frames, 0)).toBe(600);
    let at = 0;
    for (const piece of plan.pieces) {
      expect(new Set(piece.pics?.map((x) => `${x.imageId}:${x.kind}`)).size).toBeLessThanOrEqual(MAX_PICTURE_INPUTS);
      if (piece.kind === "clip") expect(piece.src.in).toBeCloseTo(10 + at / 30);
      for (const pic of piece.pics ?? []) {
        expect(pic.from).toBeGreaterThanOrEqual(0);
        expect(pic.to).toBeLessThanOrEqual(piece.frames);
        if (pic.kind === "overlay") expect(pic.blockFrom + at).toBe(60);
      }
      at += piece.frames;
    }
    expect(warnings.join(" ")).toContain("404");
  });
  it("keeps transitions whole even with many images", () => {
    const p = project([clip("1", 0, 5), clip("2", 5, 5, { transitionIn: { type: "fade", duration: 2 } })]);
    const before = buildRenderPlan(p).plan.pieces.find((piece) => piece.kind === "xfade")!;
    const ids = Array.from({ length: 30 }, (_, i) => String(i + 1));
    p.images = Object.fromEntries(ids.map((imageId) => [imageId, { imageId, path: `/${imageId}.png`, title: "", width: 100, height: 100 }]));
    p.pictures = [createPicture("flash", 4, 2, ids, { step: 1 / 30 })];
    const fades = buildRenderPlan(p).plan.pieces.filter((piece) => piece.kind === "xfade");
    expect(fades).toHaveLength(1);
    expect(fades[0].frames).toBe(before.frames);
    expect(new Set(fades[0].pics?.map((pic) => pic.imageId)).size).toBeGreaterThan(MAX_PICTURE_INPUTS);
  });
  it("separates picture-only frames from empty gaps and omits pictures from exchange exports", () => {
    const p = project([clip("1", 0, 1)]);
    const edl = buildEdl(p), otio = buildOtio(p);
    p.images["1"] = { imageId: "1", path: "/1.png", title: "Still", width: 100, height: 100 };
    p.pictures = [createPicture("flash", 2, 1, ["1"]), createPicture("overlay", 4, 1, ["1"])];
    const { plan } = buildRenderPlan(p);
    expect(plan.totalFrames).toBe(150);
    expect(plan.pieces.map((piece) => [piece.frames, !!piece.pics?.length])).toEqual([[30, false], [30, false], [30, true], [30, false], [30, true]]);
    expect(buildEdl(p)).toEqual(edl);
    expect(buildOtio(p)).toEqual(otio);
  });
});
