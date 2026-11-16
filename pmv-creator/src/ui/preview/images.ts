import { stashUrl } from "../../stash/graphql";

/** Each preview/recording owns its bitmaps and releases them on unmount. */
export class ImageCache {
  private ready = new Map<string, ImageBitmap>();
  private pending = new Map<string, Promise<ImageBitmap>>();
  private failed = new Set<string>();
  private controller = new AbortController();
  constructor(private onPicture: () => void = () => undefined) {}

  get(id: string): ImageBitmap | undefined {
    if (!this.ready.has(id) && !this.failed.has(id)) void this.load(id).catch(() => this.failed.add(id));
    return this.ready.get(id);
  }

  load(id: string): Promise<ImageBitmap> {
    const known = this.pending.get(id);
    if (known) return known;
    const promise = (async () => {
      const response = await fetch(stashUrl(`/image/${encodeURIComponent(id)}/image`), { credentials: "same-origin", signal: this.controller.signal });
      if (!response.ok) throw new Error(`Image ${id}: HTTP ${response.status}`);
      let bitmap = await createImageBitmap(await response.blob());
      const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
      if (scale < 1) {
        const small = await createImageBitmap(bitmap, { resizeWidth: Math.max(1, Math.round(bitmap.width * scale)), resizeHeight: Math.max(1, Math.round(bitmap.height * scale)), resizeQuality: "high" });
        bitmap.close();
        bitmap = small;
      }
      if (this.controller.signal.aborted) { bitmap.close(); throw new Error("Image loading cancelled"); }
      this.ready.set(id, bitmap);
      this.onPicture();
      return bitmap;
    })();
    this.pending.set(id, promise);
    return promise;
  }

  async preload(ids: string[], signal?: AbortSignal): Promise<void> {
    const abort = () => this.dispose();
    if (signal?.aborted) throw new Error("Image loading cancelled");
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const queue = [...new Set(ids)];
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
        while (queue.length) await this.load(queue.shift()!);
      }));
    } finally { signal?.removeEventListener("abort", abort); }
  }

  dispose(): void {
    this.controller.abort();
    this.ready.forEach((image) => image.close());
    this.ready.clear();
    this.pending.clear();
  }
}
