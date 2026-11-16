import React, { useRef, useState } from "react";
import { t } from "../i18n";
import { type PictureSettings, pictureSettings } from "../generator/pictures";
import { defaultSettings } from "../generator/generate";
import { type PictureClip, type PictureFit, MAX_IMAGES } from "../model/pictures";
import { findTags, findPerformers } from "../stash/queries";
import { useEditor } from "../state/store";
import { NumField, RefPicker, Seg } from "./common";
import { collectImages } from "./generator/run";

export function PictureFitFields({ value, onChange }: { value: PictureFit; onChange: (fit: PictureFit) => void }) {
  return <Seg<PictureFit> value={value} onChange={onChange} options={[["auto", t("Automatic")], ["contain", t("Whole picture")], ["cover", t("Fill (crop)")]]} />;
}

export function GeneratorPictures({ value, onChange, advanced }: { value: PictureSettings; onChange: (value: PictureSettings) => void; advanced: boolean }) {
  const s = pictureSettings(value);
  const put = (patch: Partial<PictureSettings>) => onChange({ ...s, ...patch });
  const check = (key: keyof PictureSettings, label: string) => <label className="pmv-check"><input type="checkbox" checked={!!s[key]} onChange={(e) => put({ [key]: e.target.checked })} /> {label}</label>;
  const number = (key: keyof PictureSettings, label: string, min: number, max: number, suffix = "") => <React.Fragment key={key}><label>{label}</label><NumField value={s[key] as number} min={min} max={max} step={1} suffix={suffix} onCommit={(v) => put({ [key]: v })} /></React.Fragment>;
  return <div className="pmv-picture-settings">
    <div className="pmv-row pmv-wrap">{check("picFlash", t("Image flash"))}{check("picOverlay", t("Image overlay"))}</div>
    {(s.picFlash || s.picOverlay) && <>
      {advanced && check("picSame", t("Same selection as clips"))}
      {!s.picSame && <div className="pmv-grid2">
        <label>{t("Picture tags")}</label><RefPicker placeholder={t("Tags (optional)")} value={s.picTags} onChange={(v) => put({ picTags: v })} search={findTags} />
        {advanced && <><label>{t("Exclude tags")}</label><RefPicker placeholder={t("Tags (optional)")} value={s.picXtags} onChange={(v) => put({ picXtags: v })} search={findTags} />
          <label>{t("Performers")}</label><RefPicker placeholder={t("Performers")} value={s.picPerfs} onChange={(v) => put({ picPerfs: v })} search={findPerformers} /></>}
      </div>}
      {advanced && <>
        {check("picShapeSame", t("Same shape as clips"))}
        {!s.picShapeSame && <Seg<PictureSettings["picShape"]> value={s.picShape} onChange={(v) => put({ picShape: v })} options={[["all", t("all")], ["portrait", t("portrait only")], ["landscape", t("landscape only")]]} />}
        {check("picFitSame", t("Same fit as clips"))}
        {!s.picFitSame && <PictureFitFields value={s.picFit} onChange={(v) => put({ picFit: v })} />}
        {s.picFlash && <>
          <div className="pmv-gen-label">{t("Image flash")}</div>
          <div className="pmv-grid2">
            <label>{t("Pictures per beat")}</label><Seg<PictureSettings["picFlashRate"]> value={s.picFlashRate} onChange={(v) => put({ picFlashRate: v })} options={[["auto", t("Automatic")], ["1", "1"], ["2", "2"], ["4", "4"], ["8", "8"]]} />
            {s.picFlashRate === "auto" && <>{number("picRateMin", t("Slowest picture rate"), 1, 8)}{number("picRateMax", t("Fastest picture rate"), 1, 8)}</>}
            <label>{t("Flash mode")}</label><Seg<PictureSettings["picFlashMode"]> value={s.picFlashMode} onChange={(v) => put({ picFlashMode: v })} options={[["single", t("Single picture")], ["burst", t("Picture burst")], ["both", t("Both")]]} />
            {number("picFlashLen", t("Burst length"), 1, 16, t("beats"))}{number("picFlashPct", t("Flash probability"), 0, 100, "%")}
          </div>
          {check("picFlashLoud", t("More in loud parts"))}
          {s.picFlashLoud && <div className="pmv-grid2">{number("picFlashLenMax", t("Loud burst length"), 1, 16, t("beats"))}{number("picFlashPctMax", t("Loud flash probability"), 0, 100, "%")}</div>}
        </>}
        {s.picOverlay && <>
          <div className="pmv-gen-label">{t("Image overlay")}</div>
          <div className="pmv-grid2">{number("picOverlayAmt", t("Opacity"), 10, 90, "%")}{number("picOverlayLen", t("Overlay length"), 1, 16, t("beats"))}{number("picOverlayPct", t("Overlay probability per bar"), 0, 100, "%")}</div>
          {check("picOverSame", t("Same pictures as flash"))}
          {!s.picOverSame && <div className="pmv-grid2">
            <label>{t("Overlay tags")}</label><RefPicker placeholder={t("Tags (optional)")} value={s.picOverTags} onChange={(v) => put({ picOverTags: v })} search={findTags} />
            <label>{t("Exclude tags")}</label><RefPicker placeholder={t("Tags (optional)")} value={s.picOverXtags} onChange={(v) => put({ picOverXtags: v })} search={findTags} />
            <label>{t("Performers")}</label><RefPicker placeholder={t("Performers")} value={s.picOverPerfs} onChange={(v) => put({ picOverPerfs: v })} search={findPerformers} />
          </div>}
        </>}
      </>}
    </>}
  </div>;
}

export function PictureInspector({ picture }: { picture: PictureClip }) {
  const { state, getState, dispatch } = useEditor();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const count = useRef(0);
  const p = state.present;
  const put = (patch: Partial<PictureClip>) => dispatch({ type: "picture/put", picture: { ...picture, ...patch } });
  const reroll = async () => {
    setBusy(true); setError("");
    try {
      const s = p.generator?.settings ?? defaultSettings(p.tracks[0].id);
      const media = await collectImages(pictureSettings(s.style.pictures), s.clips, s.seed + ++count.current, picture.kind === "overlay");
      if (!media.length) throw new Error(t("No images found for the pictures – loosen their filters."));
      if (getState().present.id !== p.id || !getState().present.pictures.some((x) => x.id === picture.id)) return;
      dispatch({ type: "picture/images", pictureId: picture.id, images: Array.from({ length: picture.images.length }, (_, i) => media[i % media.length].imageId), media });
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  return <div className="pmv-panel">
    <div className="pmv-section-head is-static">▣ {t("Pictures")}</div>
    <Seg<PictureClip["kind"]> value={picture.kind} onChange={(kind) => put({ kind })} options={[["flash", t("Image flash")], ["overlay", t("Image overlay")]]} />
    <div className="pmv-grid2">
      <label>{t("Start")}</label><NumField value={picture.start} min={0} suffix="s" onCommit={(start) => put({ start })} />
      <label>{t("Duration")}</label><NumField value={picture.duration} min={1 / p.output.fps} suffix="s" onCommit={(duration) => put({ duration })} />
      <label>{t("Opacity")}</label><NumField value={picture.opacity * 100} min={10} max={90} suffix="%" disabled={picture.kind === "flash"} onCommit={(v) => put({ opacity: v / 100 })} />
      <label>{t("Picture duration")}</label><NumField value={picture.step} min={1 / p.output.fps} suffix="s" onCommit={(step) => put({ step })} />
      <label>{t("Picture count")}</label><NumField value={picture.images.length} min={1} max={MAX_IMAGES} step={1} digits={0} onCommit={(n) => put({ images: Array.from({ length: Math.round(n) }, (_, i) => picture.images[i % picture.images.length]) })} />
      <label>{t("Framing")}</label><PictureFitFields value={picture.fit} onChange={(fit) => put({ fit })} />
    </div>
    <div className="pmv-row pmv-wrap"><button className="btn btn-sm btn-secondary" disabled={busy} onClick={() => void reroll()}>🎲 {t("Other pictures")}</button>
      <button className="btn btn-sm btn-danger" onClick={() => dispatch({ type: "picture/remove", pictureId: picture.id })}>{t("Remove")}</button></div>
    {error && <div role="alert">{error}</div>}
  </div>;
}
