// Minimal Stash UI host. Load the real extension, guide and transfer module without a browser or server.
const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const tick = () => new Promise(resolve => setImmediate(resolve));
let setup, mc;

const data = new Map();
before(async () => {
  globalThis.localStorage = { getItem: key => data.get(key), setItem: (key, v) => data.set(key, v), removeItem: key => data.delete(key) };
  ({ default: setup } = await import("../plugins/quickMarkers/stashui.js"));
  mc = await import("../plugins/quickMarkers/markerCopy.js");
});

async function player(t, tags = () => []) {
  data.clear();
  const controller = new AbortController();
  t.after(() => controller.abort());
  const errors = [], writes = [], sidebarTime = {}, videoTime = {};
  const video = Object.assign(new EventTarget(), { currentTime: 12 });
  const panel = Object.assign(new EventTarget(), {
    style: { removeProperty() {} }, remove() {},
    querySelector: s => s === "[data-qm-elapsed]" ? videoTime : new EventTarget(),
  });
  globalThis.document = { querySelector: s => s.startsWith("link") ? {} : null, createElement: () => panel };
  globalThis.window = new EventTarget();
  const playerNode = { querySelector: s => s === ".kb-screen" ? { append() {} } : null };
  const root = Object.assign(new EventTarget(), {
    contains: () => true,
    closest: s => s === ".kb-player" ? playerNode : null,
    querySelector: s => s === "[data-qm-elapsed]" ? sidebarTime : null,
  });
  const click = action => {
    const event = new Event("click");
    const button = { dataset: { qm: action }, closest: () => button };
    Object.defineProperty(event, "target", { value: button });
    root.dispatchEvent(event);
    return tick();
  };
  const offset = new EventTarget(), go = {}, pull = {}, pick = {};
  const body = Object.assign(new EventTarget(), {
    querySelector: s => s === "[data-offset]" ? offset : {},
    querySelectorAll: s => s === "input, button" ? [offset, pull, pick] : [],
  });
  const drawer = { close() {}, el: { querySelector: s => s === ".kb-drawer-body" ? body : s === "[data-go]" ? go : new EventTarget() } };
  const scene = id => ({ id, files: [{ duration: 100, fingerprints: [{ type: "phash", value: "123" }] }],
    scene_markers: [{ id, title: id, seconds: id === "1" ? 5 : 10, primary_tag: { id, name: id } }] });
  const config = { panelView: "classic", presets: [{ id: "p", label: "Blue" }] };
  const ui = { esc: String, icon: () => "", toast() {}, errorToast: e => errors.push(e), openDrawer: () => drawer };
  let slot;
  setup({
    has: name => name === "slot:scene.info", addSlot: (_, value) => { slot = value; },
    t: text => text, addStrings() {}, on() {}, ui,
    async gql(q, vars) {
      if (q.includes("configuration")) return { configuration: { plugins: { quickMarkers: { presetsJson: JSON.stringify(config) } } } };
      if (q.includes("findTags")) return { findTags: { tags: tags(vars.tf) } };
      if (q.includes("findScenes")) return { findScenes: { scenes: [scene("2")] } };
      if (q.includes("findScene(")) return { findScene: scene(vars.id) };
      writes.push(vars.input);
      return { sceneMarkerCreate: { id: "created" } };
    },
  });
  slot.mount(root, { id: "1", video, signal: controller.signal });
  await tick();
  return { click, root, ui, writes, errors, video, videoTime, sidebarTime, offset, go, pull, pick };
}

test("the overlay and sidebar both update the live range", async t => {
  const p = await player(t);
  await p.click("in");
  p.video.currentTime = 31;
  p.video.dispatchEvent(new Event("timeupdate"));
  assert.equal(p.sidebarTime.textContent, "0:12 → 0:31");
  assert.equal(p.videoTime.textContent, p.sidebarTime.textContent);
});

test("other tabs only redraw the player when the clipboard or undo entry changes", async t => {
  const p = await player(t);
  let paints = 0;
  Object.defineProperty(p.root, "innerHTML", { set() { paints++; } });
  const storage = key => window.dispatchEvent(Object.assign(new Event("storage"), { key }));
  storage("otherPlugin.lastPlayed");
  await tick();
  assert.equal(paints, 0);
  storage(mc.CLIPBOARD_KEY);
  storage(mc.UNDO_KEY);
  await tick();
  assert.equal(paints, 2);
});

test("an exact alias wins over a partial name and alias", async t => {
  const partial = { id: "wrong", name: "Blueish", aliases: ["Bluer"] };
  const p = await player(t, f => f.name ? [partial] : [partial, { id: "right", name: "Azure", aliases: ["BLUE"] }]);
  await p.click("instant");
  assert.deepEqual(p.errors, []);
  assert.equal(p.writes[0].primary_tag_id, "right");
});

test("partial matches never create a marker", async t => {
  const p = await player(t, () => [{ id: "wrong", name: "Blueish", aliases: ["Bluer"] }]);
  await p.click("instant");
  assert.deepEqual(p.writes, []);
});

test("invalid player positions block instant and range markers and keep the draft", async t => {
  const p = await player(t, () => [{ id: "right", name: "Blue" }]);
  await p.click("in");
  for (const pos of [NaN, Infinity, -1]) {
    p.video.currentTime = pos;
    await p.click("instant");
    await p.click("out");
    assert.match(p.root.innerHTML, /No video player active/);
  }
  assert.deepEqual(p.writes, []);
  assert.equal(QuickMarkersGuide.draft("1").start, 12);
});

test("editing the paste offset cannot reactivate a running transfer", async t => {
  const p = await player(t);
  localStorage.setItem(mc.CLIPBOARD_KEY, JSON.stringify({ sceneId: "2", markers: [
    { title: "Test", primaryTag: { id: "2", name: "Test" }, tags: [], seconds: 7 },
  ] }));
  await p.click("paste");
  const transfer = p.go.onclick();
  p.offset.value = "1";
  p.offset.dispatchEvent(new Event("input"));
  assert.equal(p.go.disabled, true);
  assert.equal(p.offset.disabled, true);
  await transfer;
  assert.equal(p.writes.length, 1);
  assert.equal(p.writes[0].seconds, 7);
});

test("copy to same videos locks both source and target controls", async t => {
  const p = await player(t);
  await p.click("same");
  const transfer = p.go.onclick();
  assert.equal(p.pull.disabled, true);
  assert.equal(p.pick.disabled, true);
  await transfer;
  assert.equal(p.writes.length, 1);
  assert.equal(p.writes[0].scene_id, "2");
});

test("confirming a stale undo cannot affect another transfer", async t => {
  const p = await player(t);
  mc.rememberTransfer(["a"], ["1"]);
  p.ui.confirmDialog = async () => {
    mc.rememberTransfer(["b"], ["2"]);
    return { ok: true };
  };
  await p.click("undo");
  assert.deepEqual(p.writes, []);
  assert.deepEqual(mc.readUndo().ids, ["b"]);
  assert.equal(p.errors.length, 1);
});
