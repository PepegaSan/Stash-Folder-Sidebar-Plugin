/**
 * Pictures like the PMV Generator's: still images from the Stash library on top of the clips. An image flash covers
 * the picture for a moment – one image, or a burst of them, each for `step` seconds – an image overlay lies over the
 * playing clips, see-through, fading in and out. Here they are ranges of the timeline on a lane of their own, so each
 * one can be moved, trimmed, changed or taken away; what a frame shows is worked out in one place (pictureSpans) for the
 * preview and the render plan alike.
 */
import { uid } from "./ids";
import type { Seconds } from "./project";

export const PICTURE_KINDS = ["flash", "overlay"] as const;
export type PictureKind = (typeof PICTURE_KINDS)[number];

/** auto = fills the frame when its shape is close to it, else the whole picture; contain = whole picture; cover = fill. */
export const PICTURE_FITS = ["auto", "contain", "cover"] as const;
export type PictureFit = (typeof PICTURE_FITS)[number];

/** An overlay fades in and out this long (seconds) – the PMV Generator's. */
export const PICTURE_FADE = 0.15;
/** An overlay is at least this see-through and at most this solid. */
export const OPACITY_MIN = 0.1;
export const OPACITY_MAX = 0.9;
/** "auto": an image whose shape is within this ratio of the frame's fills it (the PMV Generator's SNAP). */
const SNAP = 1.16;
/** Images of one block at most (a burst of 16 beats at 8 per beat). */
export const MAX_IMAGES = 128;

export interface PictureClip {
  id: string;
  /** In-point on the timeline. */
  start: Seconds;
  duration: Seconds;
  kind: PictureKind;
  /** Image ids (project.images); several = a burst: one after the other, each for `step` seconds, then from the first again. */
  images: string[];
  /** How long each image of a burst stays; one image stays for the whole duration. */
  step: Seconds;
  /** Overlay: how solid it is (0.1 … 0.9). */
  opacity: number;
  fit: PictureFit;
  /** Placed by the generator: its next run in this range replaces it. A block changed by hand loses the mark and stays. */
  auto?: boolean;
}

/** Snapshot of the Stash file behind an image: what the renderer needs, no URLs or API keys. */
export interface ImageMedia {
  imageId: string;
  path: string;
  title: string;
  width: number;
  height: number;
}

export const pictureEnd = (c: PictureClip): Seconds => c.start + c.duration;

export function createPicture(kind: PictureKind, start: Seconds, duration: Seconds, images: string[], patch: Partial<PictureClip> = {}): PictureClip {
  return { id: uid("pic"), start, duration, kind, images, step: duration, opacity: 0.35, fit: "auto", ...patch };
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * Pictures sorted, without broken ones (a project file can hold anything) and without overlaps within a kind: a flash
 * never lies on a flash, an overlay never on an overlay (a later one cuts the earlier one short) – a flash over an
 * overlay is fine, it covers it.
 */
export function cleanPictures(list: PictureClip[]): PictureClip[] {
  const valid = list
    .filter((x) => !!x && typeof x === "object" && (PICTURE_KINDS as readonly string[]).includes(x.kind) && finite(x.start) && finite(x.duration) && Array.isArray(x.images))
    .map((x): PictureClip => {
      const start = Math.max(0, x.start);
      const duration = x.duration - (start - x.start);
      const images = x.images.filter((id) => typeof id === "string" && id).slice(0, MAX_IMAGES);
      return {
        ...x,
        id: typeof x.id === "string" && x.id ? x.id : uid("pic"),
        start,
        duration,
        images,
        step: finite(x.step) && x.step > 1e-3 ? x.step : duration,
        opacity: finite(x.opacity) ? Math.min(OPACITY_MAX, Math.max(OPACITY_MIN, x.opacity)) : 0.35,
        fit: (PICTURE_FITS as readonly string[]).includes(x.fit) ? x.fit : "auto",
      };
    })
    .filter((x) => x.duration > 1e-6 && x.images.length > 0)
    .sort((a, b) => a.start - b.start);
  const out: PictureClip[] = [];
  const last: Partial<Record<PictureKind, PictureClip>> = {};
  for (const r of valid) {
    const prev = last[r.kind];
    if (prev && pictureEnd(prev) > r.start + 1e-6) prev.duration = Math.max(0, r.start - prev.start);
    const copy = { ...r };
    last[r.kind] = copy;
    out.push(copy);
  }
  return out.filter((x) => x.duration > 1e-6);
}

/** The pictures of one kind with [from, to) left free (a block across it is cut there). */
export function carvePictures(list: PictureClip[], kind: PictureKind, from: Seconds, to: Seconds): PictureClip[] {
  return list.flatMap((r) => {
    const end = pictureEnd(r);
    if (r.kind !== kind || end <= from + 1e-6 || r.start >= to - 1e-6) return [r];
    const parts: PictureClip[] = [];
    if (r.start < from - 1e-6) parts.push({ ...r, duration: from - r.start });
    if (end > to + 1e-6) parts.push({ ...r, id: parts.length ? uid("pic") : r.id, start: to, duration: end - to });
    return parts;
  });
}

/** How an image fills the frame: "auto" fills it when the shapes are close, else the whole image shows. */
export function resolvePictureFit(fit: PictureFit, image: Pick<ImageMedia, "width" | "height"> | undefined, frameAspect: number): "cover" | "contain" {
  if (fit === "cover" || fit === "contain") return fit;
  if (!image || !(image.width > 0) || !(image.height > 0) || !(frameAspect > 0)) return "contain";
  const r = image.width / image.height / frameAspect;
  return Math.max(r, 1 / r) <= SNAP ? "cover" : "contain";
}

/** One image on screen: frames [from, to) of the timeline; its block lasts [clipFrom, clipTo) (an overlay fades by that). */
export interface PictureSpan {
  clip: PictureClip;
  imageId: string;
  from: number;
  to: number;
  clipFrom: number;
  clipTo: number;
}

/**
 * Which image shows in which frames – absolute positions are quantised like the clips', so nothing drifts over a burst.
 * `total`: the sequence's length in frames (what lies behind it is not shown).
 */
export function pictureSpans(pictures: PictureClip[], fps: number, total = Infinity): PictureSpan[] {
  const out: PictureSpan[] = [];
  for (const clip of cleanPictures(pictures)) {
    const clipFrom = Math.round(clip.start * fps);
    const clipTo = Math.min(total, Math.round(pictureEnd(clip) * fps));
    if (clipTo <= clipFrom) continue;
    const n = clip.images.length;
    const step = n > 1 ? Math.max(clip.step, 1 / fps) : Infinity;
    if (!Number.isFinite(step)) {
      out.push({ clip, imageId: clip.images[0], from: clipFrom, to: clipTo, clipFrom, clipTo });
      continue;
    }
    for (let i = 0; ; i++) {
      const from = Math.round((clip.start + i * step) * fps);
      if (from >= clipTo) break;
      const to = Math.min(clipTo, Math.round((clip.start + (i + 1) * step) * fps));
      if (to > from) out.push({ clip, imageId: clip.images[i % n], from, to, clipFrom, clipTo });
    }
  }
  return out;
}

/** How solid an overlay is in a frame of its block: its opacity, fading in after the start and out before the end. */
export function overlayAlpha(span: Pick<PictureSpan, "clip" | "clipFrom" | "clipTo">, frame: number, fps: number): number {
  const since = (frame - span.clipFrom) / fps;
  const left = (span.clipTo - frame) / fps;
  const ramp = (s: number) => Math.min(1, Math.max(0, s / PICTURE_FADE));
  // (the product, like two fade filters in a row: the same as the smaller one unless the block is shorter than both fades)
  return span.clip.opacity * ramp(since) * ramp(left);
}

/** The spans of a kind, sorted by their first frame, with a lookup of the one that covers a frame. */
export class PictureIndex {
  readonly flash: PictureSpan[];
  readonly overlay: PictureSpan[];

  constructor(pictures: PictureClip[], readonly fps: number, total = Infinity) {
    const spans = pictureSpans(pictures, fps, total);
    this.flash = spans.filter((s) => s.clip.kind === "flash").sort((a, b) => a.from - b.from);
    this.overlay = spans.filter((s) => s.clip.kind === "overlay").sort((a, b) => a.from - b.from);
  }

  get empty(): boolean {
    return !this.flash.length && !this.overlay.length;
  }

  private static at(list: PictureSpan[], frame: number): PictureSpan | null {
    let lo = 0;
    let hi = list.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (frame < list[mid].from) hi = mid - 1;
      else if (frame >= list[mid].to) lo = mid + 1;
      else return list[mid];
    }
    return null;
  }

  flashAt(frame: number): PictureSpan | null {
    return PictureIndex.at(this.flash, frame);
  }

  overlayAt(frame: number): PictureSpan | null {
    return PictureIndex.at(this.overlay, frame);
  }

  /** Every span that shows in frames [from, to), flashes and overlays, by their first frame. */
  within(from: number, to: number): PictureSpan[] {
    return [...this.overlay, ...this.flash].filter((s) => s.from < to && s.to > from).sort((a, b) => a.from - b.from || (a.clip.kind === b.clip.kind ? 0 : a.clip.kind === "overlay" ? -1 : 1));
  }
}
