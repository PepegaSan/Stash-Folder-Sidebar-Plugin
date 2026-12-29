const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createStore, defaultConfig, parsePresetsJson, presetsToJson } = require("../plugins/quickMarkers/guide.js");

test("duplicate and missing IDs stay distinct without taking a later explicit ID", () => {
  const config = parsePresetsJson(JSON.stringify([
    { id: " ", label: "No ID" },
    { id: "0", label: "Zero" },
    { id: "x", label: "First" },
    { id: " x ", label: "Second" },
    { id: "x-2", label: "Explicit suffix" },
  ]));
  assert.deepEqual(config.presets.map(p => p.id), ["0-2", "0", "x", "x-3", "x-2"]);
  const guide = createStore(null);
  guide.choose(config.presets[3]);
  guide.rememberInstant(config.presets[3]);
  const restored = parsePresetsJson(presetsToJson(config));
  assert.equal(guide.selected(restored), 3);
  assert.equal(guide.instantPreset(restored).label, "Second");
});

test("invalid slots and indices cannot hide the panel or shadow reserved hotkeys", () => {
  const config = parsePresetsJson(JSON.stringify({
    defaultPresetIndex: 0.5,
    presets: [
      { label: "A", selectSlot: 1.5, rangeOutKey: "shift+3" },
      { label: "B", selectSlot: "shift+3" },
      { label: "C", selectSlot: 3 },
      { label: "D", selectSlot: true },
      { label: "E", selectSlot: "4" },
    ],
  }));
  assert.equal(config.defaultPresetIndex, 0);
  assert.equal(config.presets[0].rangeOutKey, "shift+o");
  assert.deepEqual(config.presets.map(p => p.selectSlot), [null, 3, null, null, 4]);
});

test("both hosts preserve a blank title, extra tags, custom keys and classic settings", () => {
  const config = parsePresetsJson(JSON.stringify({
    panelPosition: "bottom-right", panelCollapsed: true, touchControls: "on",
    panelView: "instant", showHotkeys: false, showTransferTools: false,
    presets: [{ label: "Blue", title: "", tags: "Blue, Red, RED, Yellow", instantKey: "Shift+B", selectSlot: null }],
  }));
  assert.deepEqual(config.presets[0].tags, ["Red", "Yellow"]);
  assert.equal(config.presets[0].title, "");
  assert.equal(config.presets[0].instantKey, "shift+b");
  assert.deepEqual(parsePresetsJson(presetsToJson(config)), config);
  assert.deepEqual(parsePresetsJson(presetsToJson(defaultConfig())), defaultConfig());
});

test("corrupt draft tags cannot be interpreted as a list of individual characters", () => {
  const preset = { ...defaultConfig().presets[0], tags: "extra" };
  const guide = createStore({ getItem: () => JSON.stringify({ id: "old", start: 5, preset }) });
  assert.equal(guide.draft("scene-a"), null);
});
