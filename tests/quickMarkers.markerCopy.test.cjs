const { test, before, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

let mc;
before(async () => { mc = await import("../plugins/quickMarkers/markerCopy.js"); });
beforeEach(() => {
  const data = new Map();
  globalThis.window = new EventTarget();
  globalThis.localStorage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  };
});

const marker = (id, seconds) => ({
  id, title: id, seconds, end_seconds: seconds + 2, primaryTag: { id: "5", name: "Blue" }, tags: [],
});
const scene = markers => ({ findScene: { id: "1", scene_markers: markers.map(m => ({ ...m, primary_tag: m.primaryTag })) } });
const job = (add, remove = []) => ({ sceneId: "1", plan: mc.planCopy(add, { markers: [] }, 0), remove });

test("small timing edits protect against deletion while near-duplicates still skip copying", () => {
  const before = [marker("a", 1), marker("b", 5), marker("c", 10)];
  const markers = [{ ...before[0], seconds: 1.01 }, { ...before[1], end_seconds: 7.01 }, before[2]];
  const checked = mc.recheckJob(job([before[0]], before), { markers });
  assert.deepEqual(checked.remove, [before[2]]);
  assert.equal(checked.plan[0].status, "exists");
});

test("an unconfirmed create stops replacement and preserves earlier successful creations", async () => {
  const old = marker("a", 1);
  const mutations = [];
  const gql = async query => {
    if (query.includes("findScene(")) return scene([old]);
    mutations.push(query);
  };
  const create = async (_, last) => last ? { data: { sceneMarkerCreate: {} } } : { sceneMarkerCreate: { id: 2 } };
  await assert.rejects(mc.syncScenes(gql, create, [job([marker("b", 5), marker("c", 8)], [old])]), /confirm/);
  assert.deepEqual(mutations, []);
  assert.deepEqual(mc.readUndo().ids, ["2"]);
  assert.deepEqual(mc.readUndo().restore, []);
});

test("edits made during copying survive replacement and undo lists only scenes actually changed", async () => {
  const old = marker("a", 1);
  let latest = old;
  const deleted = [];
  const gql = async (query, vars) => {
    if (query.includes("findScene(")) return scene([latest]);
    deleted.push(...vars.ids);
    return { sceneMarkersDestroy: true };
  };
  const create = async () => {
    latest = { ...old, title: "user edit" };
    return { sceneMarkerCreate: { id: "b" } };
  };
  const jobs = [job([marker("b", 5)], [old]), { ...job([old]), sceneId: "2" }];
  const result = await mc.syncScenes(gql, create, jobs);
  assert.equal(result.added, 1);
  assert.deepEqual(deleted, []);
  assert.deepEqual(mc.readUndo().sceneIds, ["1"]);
});

test("partial replacements only restore confirmed deletions, skipping markers already gone", async () => {
  const old = [marker("a", 1), marker("b", 5), marker("c", 10)];
  let batch = false;
  const deleted = [];
  const gql = async (query, { id }) => {
    if (query.includes("findScene(")) return scene(batch ? old.slice(1) : old);
    if (query.includes("sceneMarkersDestroy")) {
      batch = true;
      return { sceneMarkersDestroy: false };
    }
    deleted.push(id);
    return { sceneMarkerDestroy: id === "b" };
  };
  await assert.rejects(mc.syncScenes(gql, mc.createWithGql(gql), [job([], old)]), /delete/);
  assert.deepEqual(deleted, ["b", "c"]);
  assert.deepEqual(mc.readUndo().restore.map(m => m.title), ["b"]);
});

test("failed undo retries only the pending deletes before restoring replacements once", async () => {
  const at = mc.rememberTransfer(["a", "b"], ["1"], [{ title: "old" }]);
  const requests = [];
  const gql = async (query, vars) => {
    if (query.includes("sceneMarkersDestroy")) throw new Error("batch unavailable");
    if (query.includes("findScene(")) return scene([marker("a", 1), marker("b", 5)]);
    if (query.includes("sceneMarkerDestroy")) {
      requests.push(vars.id);
      if (requests.length === 2) throw new Error("offline");
      return { sceneMarkerDestroy: true };
    }
    requests.push(vars.input.title);
    return { sceneMarkerCreate: { id: "restored" } };
  };
  await assert.rejects(mc.undoLastTransfer(gql, at), /offline/);
  assert.deepEqual(requests, ["a", "b"]);
  assert.deepEqual(mc.readUndo().ids, ["b"]);
  await Promise.all([mc.undoLastTransfer(gql, at), mc.undoLastTransfer(gql, at)]);
  assert.deepEqual(requests, ["a", "b", "b", "old"]);
  assert.equal(mc.readUndo(), null);
});

test("unconfirmed restorations remain undoable", async () => {
  mc.rememberTransfer([], ["1"], [{ title: "a" }, { title: "b" }]);
  const gql = async (_, { input }) => ({ sceneMarkerCreate: input.title === "a" ? { id: 1 } : null });
  await assert.rejects(mc.undoLastTransfer(gql), /confirm/);
  assert.deepEqual(mc.readUndo().restore, [{ title: "b" }]);
});

test("a stale undo confirmation cannot remove a newer transfer", async () => {
  const first = mc.rememberTransfer(["a"], ["1"]);
  const second = mc.rememberTransfer(["b"], ["1"]);
  let calls = 0;
  await assert.rejects(mc.undoLastTransfer(async () => { calls++; }, first), /transfer changed/);
  assert.equal(calls, 0);
  assert.equal(mc.readUndo().at, second);
  assert.deepEqual(mc.readUndo().ids, ["b"]);
});

test("undo verifies the confirmed transfer after obtaining a browser lock", async () => {
  const at = mc.rememberTransfer(["a"], ["1"]);
  window.navigator = { locks: { request: async (name, action) => {
    assert.equal(name, mc.UNDO_KEY);
    mc.rememberTransfer(["b"], ["1"]);
    return action();
  } } };
  await assert.rejects(mc.undoLastTransfer(async () => assert.fail("stale mutation"), at), /transfer changed/);
  assert.deepEqual(mc.readUndo().ids, ["b"]);
});

test("overlapping transfers recheck after the previous commit, also without Web Locks", async () => {
  const copy = marker("m", 1);
  const markers = [];
  const transfer = () => mc.syncScenes(async () => scene(markers), async () => {
    markers.push(copy);
    return { data: { sceneMarkerCreate: { id: copy.id } } };
  }, [job([copy])]);
  const results = await Promise.all([transfer(), transfer()]);
  assert.deepEqual(results.map(r => r.added), [1, 0]);
  assert.deepEqual(mc.readUndo().ids, ["m"]);
});

test("a damaged clipboard never opens a partial or unusable preview", async () => {
  const first = marker("a", 3);
  const write = markers => localStorage.setItem(mc.CLIPBOARD_KEY, JSON.stringify({ sceneId: "1", markers }));
  for (const bad of [null, { ...first, seconds: null }, { ...first, tags: [null] }, { ...first, primaryTag: null }]) {
    write([first, bad]);
    assert.equal(mc.readClipboard(), null);
  }
  write([first]);
  await assert.rejects(mc.copySceneMarkers(async () => scene([{ ...first, primaryTag: null }]), "2"), /clipboard is unchanged/);
  assert.deepEqual(mc.readClipboard().markers, [first]);
});
