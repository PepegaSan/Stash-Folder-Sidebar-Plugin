import type { PictureClip, PictureFit } from "../model/pictures";
import type { StashRef } from "../stash/types";
import type { Shape } from "./material";
import type { BeatInfo } from "./rhythm";
import { mulberry32 } from "./random";

export interface PictureSettings {
  picTags: StashRef[]; picXtags: StashRef[]; picPerfs: StashRef[];
  picSame: boolean; picShape: Shape; picShapeSame: boolean; picFit: PictureFit; picFitSame: boolean;
  picFlash: boolean; picFlashRate: "auto" | "1" | "2" | "4" | "8"; picRateMin: number; picRateMax: number;
  picFlashMode: "single" | "burst" | "both"; picFlashLen: number; picFlashPct: number;
  picFlashLoud: boolean; picFlashLenMax: number; picFlashPctMax: number;
  picOverlay: boolean; picOverlayAmt: number; picOverlayLen: number; picOverlayPct: number;
  picOverSame: boolean; picOverTags: StashRef[]; picOverXtags: StashRef[]; picOverPerfs: StashRef[];
}

export const DEFAULT_PICTURES: PictureSettings = {
  picTags: [], picXtags: [], picPerfs: [], picSame: false, picShape: "all", picShapeSame: false, picFit: "auto", picFitSame: false,
  picFlash: false, picFlashRate: "auto", picRateMin: 1, picRateMax: 4, picFlashMode: "both", picFlashLen: 2, picFlashPct: 20,
  picFlashLoud: false, picFlashLenMax: 6, picFlashPctMax: 60, picOverlay: false, picOverlayAmt: 35, picOverlayLen: 4, picOverlayPct: 30,
  picOverSame: true, picOverTags: [], picOverXtags: [], picOverPerfs: [],
};

export function pictureSettings(value?: Partial<PictureSettings>): PictureSettings {
  const s = { ...DEFAULT_PICTURES, ...value };
  for (const key of ["picTags", "picXtags", "picPerfs", "picOverTags", "picOverXtags", "picOverPerfs"] as const)
    s[key] = Array.isArray(s[key]) ? s[key].filter((r) => r && typeof r.id === "string") : [];
  const bound = (v: number, min: number, max: number, fallback: number) => Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
  for (const key of ["picFlashPct", "picFlashPctMax", "picOverlayPct"] as const) s[key] = bound(s[key], 0, 100, DEFAULT_PICTURES[key]);
  for (const key of ["picFlashLen", "picFlashLenMax", "picOverlayLen"] as const) s[key] = bound(s[key], 1, 16, DEFAULT_PICTURES[key]);
  for (const key of ["picRateMin", "picRateMax"] as const) s[key] = Math.round(bound(s[key], 1, 8, DEFAULT_PICTURES[key]));
  s.picOverlayAmt = bound(s.picOverlayAmt, 10, 90, 35);
  if (!["auto", "1", "2", "4", "8"].includes(String(s.picFlashRate))) s.picFlashRate = "auto";
  if (!["single", "burst", "both"].includes(s.picFlashMode)) s.picFlashMode = "both";
  if (!["auto", "contain", "cover"].includes(s.picFit)) s.picFit = "auto";
  if (!["all", "portrait", "landscape"].includes(s.picShape)) s.picShape = "all";
  return s;
}

/** Independent random stream: adding pictures never changes clip selection, cuts or other effects. */
export function planPictures(beats: BeatInfo[], settings: PictureSettings, seed: number, pools: { main: string[]; overlay: string[] }, to: number, beatLength: number, fit: PictureFit = settings.picFit): PictureClip[] {
  const s = pictureSettings(settings);
  const rnd = mulberry32(seed ^ 0x70696373);
  const out: PictureClip[] = [];
  let flashUntil = -Infinity, overUntil = -Infinity;
  const pick = (pool: string[]) => pool[Math.floor(rnd() * pool.length)];
  const put = (kind: PictureClip["kind"], start: number, duration: number, images: string[], step: number) => {
    duration = Math.min(duration, to - start);
    if (duration <= 0) return;
    out.push({ id: `pic_${seed >>> 0}_${Math.round(start * 1e6)}_${kind}`, kind, start, duration, images, step, opacity: s.picOverlayAmt / 100, fit, auto: true });
  };
  beats.forEach((b, k) => {
    const len = beats[k + 1] ? beats[k + 1].t - b.t : beatLength;
    const loud = s.picFlashLoud ? Math.max(0, Math.min(1, (b.e - 0.25) / 0.5)) : 0;
    const toward = (calm: number, top: number) => calm + (Math.max(calm, top) - calm) * loud;
    if (s.picFlash && pools.main.length && b.t >= flashUntil - 1e-6 && rnd() * 100 < toward(s.picFlashPct, s.picFlashPctMax)) {
      const lo = s.picRateMin, hi = Math.max(lo, s.picRateMax);
      const rate = s.picFlashRate === "auto" ? b.e > 0.72 ? hi : b.e > 0.4 ? Math.round(Math.sqrt(lo * hi)) : lo : +s.picFlashRate;
      const step = len / rate;
      const burst = s.picFlashMode === "burst" || (s.picFlashMode === "both" && rnd() < 0.5);
      const n = burst ? Math.max(1, Math.min(128, Math.round(toward(s.picFlashLen, s.picFlashLenMax) * rate))) : 1;
      put("flash", b.t, n * step, Array.from({ length: n }, () => pick(pools.main)), step);
      flashUntil = b.t + n * step;
    }
    if (s.picOverlay && pools.overlay.length && b.downbeat && b.t >= overUntil - 1e-6 && rnd() * 100 < s.picOverlayPct) {
      const n = Math.round(s.picOverlayLen);
      const duration = (beats[k + n]?.t ?? b.t + n * len) - b.t;
      put("overlay", b.t, duration, [pick(pools.overlay)], duration);
      overUntil = b.t + duration;
    }
  });
  return out;
}
