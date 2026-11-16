import { gql } from "./graphql";

const KEY = "stashui.hiddenFolders";
type HiddenState = { items: Array<{ path: string }>; names?: boolean };
function parse(value: unknown): HiddenState | null {
  try {
    const s = typeof value === "string" ? JSON.parse(value) : value;
    return s && Array.isArray(s.items) ? { ...s, items: s.items.filter((x: { path?: unknown }) => typeof x?.path === "string" && x.path) } : null;
  } catch { return null; }
}
let remote: Promise<HiddenState | null> | null = null;
let remoteAt = 0;
let remoteLocal: string | null = null;
let seenLocal: string | null | undefined;
const resolved = new Map<string, Promise<string[]>>();
const readLocal = () => { try { return localStorage.getItem(KEY); } catch { return null; } };

/** Read only: the editor never changes Stash UI's hidden folders. Local changes take effect on the next query. */
export async function hiddenFolderIds(): Promise<string[]> {
  const raw = readLocal();
  // The server wins over an old browser copy on first use. Later local edits take effect immediately, including
  // Stash UI's change event before its asynchronous save reaches the server. Refresh again after that save settles.
  if (seenLocal !== undefined && raw !== seenLocal && parse(raw)) remoteAt = Date.now();
  seenLocal = raw;
  if (!remote || Date.now() - remoteAt > 60000) {
    remoteAt = Date.now();
    remoteLocal = raw;
    remote = gql<{ configuration: { plugins: Record<string, { hiddenFolders?: string }> } }>("query PmvHiddenFolders { configuration { plugins } }")
      .then((r) => parse(r.configuration?.plugins?.stashui?.hiddenFolders)).catch(() => null);
  }
  const server = await remote;
  const latest = readLocal(), local = parse(latest);
  const state = latest !== remoteLocal && local ? local : server ?? local;
  const paths = [...new Set((state?.items ?? []).map((x) => x.path))].sort();
  if (!paths.length) return [];
  const key = JSON.stringify(paths);
  let pending = resolved.get(key);
  if (!pending) {
    pending = Promise.all(paths.map(async (path) => {
      const r = await gql<{ findFolders: { folders: Array<{ id: string }> } }>(
        "query PmvHiddenFolderIds($folder_filter: FolderFilterType) { findFolders(filter: { per_page: -1 }, folder_filter: $folder_filter) { folders { id } } }",
        { folder_filter: { path: { value: path, modifier: "EQUALS" } } });
      return r.findFolders.folders.map((f) => f.id);
    })).then((ids) => [...new Set(ids.flat())]);
    resolved.set(key, pending);
    pending.catch(() => resolved.delete(key));
  }
  return pending;
}

export function withoutHidden(filter: Record<string, unknown>, ids: string[]): Record<string, unknown> {
  if (!ids.length) return filter;
  return { files_filter: { parent_folder: { value: ids, modifier: "EXCLUDES", depth: -1 } }, ...(Object.keys(filter).length ? { AND: filter } : {}) };
}

if (typeof window !== "undefined") {
  const invalidate = () => { resolved.clear(); };
  window.addEventListener("stash:hidden-changed", invalidate);
  window.addEventListener("storage", (e) => { if (e.key === KEY) invalidate(); });
}
