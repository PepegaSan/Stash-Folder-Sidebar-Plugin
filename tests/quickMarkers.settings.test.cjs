const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: flush } = require("node:timers/promises");
require("../plugins/quickMarkers/guide.js");

// Exercise the shared settings module through its event handlers, without a Stash server.
async function mount(t, options = {}) {
  const { mountSettings } = await import("../plugins/quickMarkers/settings.js");
  const handlers = {};
  const saved = [];
  const json = { value: "" };
  const el = {
    addEventListener(type, fn) { handlers[type] = fn; },
    contains: () => true,
    querySelector: (selector) => selector === "[data-json]" ? json : null,
  };
  const config = {
    defaultPresetIndex: 0,
    presets: [
      { id: "new", label: "New", title: "Custom title", primaryTag: "One" },
      { id: "second", label: "Two", title: "Two", primaryTag: "Two" },
    ],
  };
  global.document = { querySelector: () => ({}), activeElement: null };
  const handle = mountSettings(el, {
    theme: "classic",
    load: () => ({ config, source: "file" }),
    save: (next) => saved.push(next),
    parseJson: JSON.parse,
    toJson: JSON.stringify,
    toast() {},
    gql: (_, { tf }) => ({ findTags: { tags: [{ name: tf.name.value }] } }),
    ...options,
  });
  t.after(() => { handle.destroy(); delete global.document; });
  await flush();
  return {
    el, saved,
    click(dataset) {
      const target = { dataset, closest: (selector) => selector === "button" ? target : null };
      handlers.click({ target });
    },
    input(dataset, value) {
      if (dataset.json != null) json.value = value;
      handlers.input({ target: { dataset, value } });
    },
    change(set, value) {
      handlers.change({ target: { dataset: { set }, value } });
    },
  };
}

test('a saved preset named "new" is editable and separate from the add form', async (t) => {
  const { click, input, el, saved } = await mount(t);
  click({ edit: "new" });
  assert.equal(el.innerHTML.match(/data-editor/g).length, 1);
  input({ draft: "label" }, "Renamed");
  click({ act: "save" });
  await flush();
  assert.equal(saved[0].presets.length, 2);
  assert.equal(saved[0].presets[0].label, "Renamed");
  assert.equal(saved[0].presets[0].title, "Custom title");
  click({ act: "new" });
  input({ draft: "label" }, "New");
  click({ act: "save" });
  await flush();
  assert.equal(saved[1].presets[2].id, "new-2");
});

test("pending tag text is protected when changing editors and a normal title follows a rename", async (t) => {
  let confirmations = 0;
  const { click, input, saved } = await mount(t, { confirm() { confirmations++; return false; } });
  click({ edit: "second" });
  input({ chipinput: "tags" }, "Extra");
  click({ act: "new" });
  await flush();
  assert.equal(confirmations, 1);
  input({ draft: "label" }, "Updated");
  click({ act: "save" });
  await flush();
  assert.deepEqual(saved[0].presets[1].tags, ["Extra"]);
  assert.equal(saved[0].presets[1].title, "Updated");
});

test("two failed saves restore the last confirmed settings", async (t) => {
  const writes = [];
  const { change } = await mount(t, { save(next) {
    writes.push(next);
    if ([2, 3].includes(writes.length)) throw new Error("Offline");
  } });
  change("panelView", "classic");
  await flush();
  change("panelView", "instant");
  change("panelPosition", "hidden");
  await flush();
  change("touchControls", "on");
  await flush();
  assert.equal(writes[3].panelView, "classic");
  assert.equal(writes[3].panelPosition, undefined);
});

test("editing and duplicating a preset preserve an intentionally empty title", async (t) => {
  const { click, input, saved } = await mount(t, {
    load: () => ({ config: { defaultPresetIndex: 0, presets: [{ id: "p", label: "Tag", primaryTag: "One", title: "" }] } }),
  });
  click({ edit: "p" });
  input({ draft: "label" }, "Renamed");
  click({ act: "save" });
  await flush();
  click({ dup: "p" });
  await flush();
  assert.deepEqual(saved[1].presets.map((p) => p.title), ["", ""]);
});

test("a draft survives a failed save followed by another failed change", async (t) => {
  const { click, input, change, el } = await mount(t, { save() { throw new Error("Offline"); } });
  click({ edit: "second" });
  input({ draft: "label" }, "Keep this draft");
  click({ act: "save" });
  change("panelView", "classic");
  await flush();
  assert.equal(el.innerHTML.includes('value="Keep this draft"'), true);
});

test("a later successful save includes earlier changes and clears draft recovery", async (t) => {
  const writes = [];
  const { click, input, change, el } = await mount(t, { save(next) {
    writes.push(next);
    if (writes.length !== 2) throw new Error("Offline");
  } });
  click({ edit: "second" });
  input({ draft: "label" }, "Saved later");
  click({ act: "save" });
  change("panelView", "classic");
  await flush();
  change("panelView", "instant");
  await flush();
  assert.equal(writes[1].presets[1].label, "Saved later");
  assert.equal(el.innerHTML.includes('data-editor'), false);
  assert.equal(el.innerHTML.includes('<b>Saved later</b>'), true);
});

test("a failed JSON save keeps the user's input for a retry", async (t) => {
  const { click, input, el } = await mount(t, { save() { throw new Error("Offline"); } });
  input({ json: "" }, '{ "presets": [{ "id":"retry", "label":"Retry", "primaryTag":"One" }] }');
  click({ act: "savejson" });
  await flush();
  assert.match(el.innerHTML, /<textarea[^>]*>[^<]*retry/);
  assert.match(el.innerHTML, /data-row="second"/);
  assert.match(el.innerHTML, /Loaded from presets.json/);
});

test("tag lookup ignores partial matches and resolves exact aliases", async (t) => {
  const { click, input, saved } = await mount(t, { gql(_, { tf }) {
    const tags = [{ name: "Longer text", aliases: ["prefix-short"] }];
    if (tf.name && tf.name.value !== "Short") tags.push({ name: tf.name.value });
    if (tf.aliases) tags.push({ name: "Resolved", aliases: ["short"] });
    return { findTags: { tags } };
  } });
  click({ edit: "second" });
  input({ chipinput: "tags" }, "Short,");
  await flush();
  click({ act: "save" });
  await flush();
  assert.deepEqual(saved[0].presets[1].tags, ["Resolved"]);
});
