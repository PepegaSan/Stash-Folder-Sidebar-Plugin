// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.hoisted(() => vi.fn());
vi.mock("../src/stash/graphql", () => ({ gql: query }));

beforeEach(() => { localStorage.clear(); query.mockReset(); vi.resetModules(); });

describe("hidden folders", () => {
  it("resolves local paths with EQUALS and wraps search/marker filters while leaving explicit IDs alone", async () => {
    localStorage.setItem("stashui.hiddenFolders", JSON.stringify({ items: [{ path: "/hidden" }], names: false }));
    query.mockImplementation(async (q: string) => {
      if (q.includes("PmvHiddenFolders")) return { configuration: { plugins: {} } };
      if (q.includes("findFolders")) return { findFolders: { folders: [{ id: "7" }] } };
      if (q.includes("findSceneMarkers")) return { findSceneMarkers: { count: 0, scene_markers: [] } };
      return { findScenes: { count: 0, scenes: [] } };
    });
    const { queryScenes, queryMarkers, fetchScenes } = await import("../src/stash/queries");
    const filter = { OR: { tags: { value: ["9"], modifier: "INCLUDES" } } };
    await queryScenes(filter, {});
    await queryMarkers({ scene_filter: filter, tags: { value: ["1"] } }, {});
    await fetchScenes(["4"]);
    const folders = query.mock.calls.find(([q]) => q.includes("findFolders"))!;
    expect(folders[1].folder_filter).toEqual({ path: { value: "/hidden", modifier: "EQUALS" } });
    const scene = query.mock.calls.find(([q]) => q.includes("PmvFindScenes"))![1].scene_filter;
    expect(scene).toEqual({ files_filter: { parent_folder: { value: ["7"], modifier: "EXCLUDES", depth: -1 } }, AND: filter });
    expect(query.mock.calls.find(([q]) => q.includes("PmvFindMarkers"))![1].mf.scene_filter).toEqual(scene);
    expect(query.mock.calls.find(([q]) => q.includes("PmvScenesById"))![1]).toEqual({ ids: ["4"], filter: { per_page: -1 } });
  });
  it("reads remote config on a new device, and adds no filter when the list is empty", async () => {
    query.mockResolvedValueOnce({ configuration: { plugins: { stashui: { hiddenFolders: JSON.stringify({ items: [] }) } } } });
    const { hiddenFolderIds, withoutHidden } = await import("../src/stash/hidden");
    expect(await hiddenFolderIds()).toEqual([]);
    const f = { tags: { value: ["1"] } };
    expect(withoutHidden(f, [])).toBe(f);
    expect(query).toHaveBeenCalledTimes(1);
  });
  it("resolves remote hidden folders when local storage is absent", async () => {
    query.mockResolvedValueOnce({ configuration: { plugins: { stashui: { hiddenFolders: JSON.stringify({ items: [{ path: "/nas/hidden" }] }) } } } })
      .mockResolvedValueOnce({ findFolders: { folders: [{ id: "8" }] } });
    const { hiddenFolderIds } = await import("../src/stash/hidden");
    expect(await hiddenFolderIds()).toEqual(["8"]);
  });
  it("uses the server's current list instead of a stale browser copy", async () => {
    localStorage.setItem("stashui.hiddenFolders", JSON.stringify({ items: [{ path: "/old" }] }));
    query.mockResolvedValueOnce({ configuration: { plugins: { stashui: { hiddenFolders: JSON.stringify({ items: [] }) } } } });
    const { hiddenFolderIds } = await import("../src/stash/hidden");
    expect(await hiddenFolderIds()).toEqual([]);
    expect(query).toHaveBeenCalledTimes(1);
  });
  it("honors local changes before Stash UI's asynchronous server save completes", async () => {
    const empty = JSON.stringify({ items: [] });
    localStorage.setItem("stashui.hiddenFolders", empty);
    query.mockResolvedValueOnce({ configuration: { plugins: { stashui: { hiddenFolders: empty } } } })
      .mockResolvedValueOnce({ findFolders: { folders: [{ id: "9" }] } });
    const { hiddenFolderIds } = await import("../src/stash/hidden");
    expect(await hiddenFolderIds()).toEqual([]);
    localStorage.setItem("stashui.hiddenFolders", JSON.stringify({ items: [{ path: "/new" }] }));
    window.dispatchEvent(new Event("stash:hidden-changed"));
    expect(await hiddenFolderIds()).toEqual(["9"]);
    expect(query).toHaveBeenCalledTimes(2);
    localStorage.setItem("stashui.hiddenFolders", empty);
    expect(await hiddenFolderIds()).toEqual([]);
  });
});
