// Shared by classic Stash and Stash UI. Drafts stay in this browser, per scene.
(function (root) {
  "use strict";

  // Both hosts edit the same JSON. In particular, selection, saved drafts and
  // instant repeat need the same unambiguous preset IDs after every reload.
  const slotKey = /^shift\+([1-9])$/;
  function hotkey(value, fallback) {
    const key = String(value ?? "").trim().toLowerCase();
    return key && !slotKey.test(key) ? key : fallback;
  }

  function selectSlot(value, index) {
    if (value === undefined) return index < 9 ? index + 1 : null;
    if (typeof value === "string") {
      const key = value.trim().toLowerCase();
      value = Number(key.match(slotKey)?.[1] || key);
    }
    return Number.isInteger(value) && value >= 1 && value <= 9 ? value : null;
  }

  function presetTags(tags, primaryTag) {
    if (typeof tags === "string") tags = tags.split(",");
    if (!Array.isArray(tags)) return [];
    const seen = new Set([primaryTag.toLowerCase()]);
    return tags.map(tag => String(tag ?? "").trim()).filter(tag => {
      const key = tag.toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function parsePresetsJson(text) {
    if (!text || !String(text).trim()) return null;
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed) ? parsed : parsed?.presets;
    if (!Array.isArray(list) || !list.length) throw new Error("presets must be a non-empty array");
    const ids = list.map(p => String(p?.id ?? "").trim());
    const reserved = new Set(ids);
    const used = new Set();
    const slots = new Set();
    const presets = list.map((p, index) => {
      if (!p || typeof p !== "object" || Array.isArray(p)) throw new Error("Invalid preset " + (index + 1));
      const label = String(p.label ?? "").trim() || ids[index] || "Preset " + (index + 1);
      const primaryTag = (p.primaryTag || p.tag || label).trim();
      if (!primaryTag) throw new Error("preset " + label + ": primaryTag required");
      // Keep the first explicit ID. Generated IDs may not shadow a later explicit one.
      const base = ids[index] || String(index);
      let id = base;
      let suffix = 2;
      if (!ids[index] || used.has(id)) {
        while (used.has(id) || reserved.has(id)) id = base + "-" + suffix++;
      }
      used.add(id);
      let slot = selectSlot(p.selectSlot, index);
      if (slots.has(slot)) slot = null;
      if (slot) slots.add(slot);
      return {
        id, label, primaryTag, tags: presetTags(p.tags, primaryTag),
        title: (p.title ?? label).trim(),
        rangeInKey: hotkey(p.rangeInKey, "shift+i"),
        rangeOutKey: hotkey(p.rangeOutKey, "shift+o"),
        instantKey: hotkey(p.instantKey, "shift+m"),
        selectSlot: slot,
      };
    });
    const index = parsed.defaultPresetIndex;
    const position = String(parsed.panelPosition || "").trim().toLowerCase();
    const touch = String(parsed.touchControls || "").trim().toLowerCase();
    return {
      presets,
      defaultPresetIndex: Number.isInteger(index) && index >= 0 && index < presets.length ? index : 0,
      panelView: ["guided", "classic", "instant"].includes(parsed.panelView) ? parsed.panelView : "guided",
      showTransferTools: parsed.showTransferTools !== false,
      showHotkeys: parsed.showHotkeys !== false,
      panelPosition: ["top-left", "top-right", "bottom-left", "bottom-right", "hidden"].includes(position) ? position : "top-left",
      panelCollapsed: parsed.panelCollapsed === true,
      touchControls: ["on", "off"].includes(touch) ? touch : "auto",
    };
  }

  function defaultConfig() {
    return parsePresetsJson('[{"id":"compilation","label":"Compilation"}]');
  }

  function presetsToJson(config) {
    const data = {
      defaultPresetIndex: config.defaultPresetIndex,
      panelView: config.panelView || "guided",
      showTransferTools: config.showTransferTools !== false,
      showHotkeys: config.showHotkeys !== false,
      presets: config.presets.map(p => ({
        id: p.id, label: p.label, primaryTag: p.primaryTag, title: p.title,
        rangeInKey: p.rangeInKey, rangeOutKey: p.rangeOutKey, instantKey: p.instantKey,
        selectSlot: p.selectSlot ?? null, tags: p.tags?.length ? p.tags : undefined,
      })),
    };
    if (config.panelPosition && config.panelPosition !== "top-left") data.panelPosition = config.panelPosition;
    if (typeof config.panelCollapsed === "boolean") data.panelCollapsed = config.panelCollapsed;
    if (config.touchControls && config.touchControls !== "auto") data.touchControls = config.touchControls;
    return JSON.stringify(data, null, 2);
  }

  // Ask for aliases explicitly and verify the actual field. Some Stash queries
  // can return partial matches before the requested tag.
  async function findExactTag(gql, name) {
    const query = "query($f: FindFilterType, $tf: TagFilterType) { findTags(filter: $f, tag_filter: $tf) { tags { id name aliases } } }";
    const key = name.toLowerCase();
    for (const field of ["name", "aliases"]) {
      const result = await gql(query, {
        f: { per_page: 25 }, tf: { [field]: { value: name, modifier: "EQUALS" } },
      });
      const tag = result?.findTags?.tags?.find(t => field === "name"
        ? t.name.toLowerCase() === key
        : t.aliases?.some(alias => alias.toLowerCase() === key));
      if (tag) return tag;
    }
    return null;
  }

  function createStore(storage, previousStore) {
    const prefix = "quickMarkers.guide.";
    const memory = new Map();
    const unsaved = new Set();
    const saving = new Set();
    const listeners = new Set();
    const notify = (sceneId, external = false) => listeners.forEach((fn) => fn(sceneId == null ? null : String(sceneId), external));
    function read(key) {
      if (unsaved.has(key)) return memory.get(key);
      try {
        const value = storage && storage.getItem(prefix + key);
        const parsed = value == null ? null : JSON.parse(value);
        memory.set(key, parsed);
        return parsed;
      } catch (_) { /* Local storage may be unavailable. Keep the current draft in memory. */ }
      return memory.get(key) || null;
    }
    function write(key, value) {
      memory.set(key, value);
      if (value && typeof value === "object") value.persisted = true;
      try {
        if (!storage) throw new Error("No storage");
        if (value === null && storage.removeItem) storage.removeItem(prefix + key);
        else storage.setItem(prefix + key, JSON.stringify(value));
        unsaved.delete(key);
        return true;
      } catch (_) {
        unsaved.add(key);
        if (value && typeof value === "object") value.persisted = false;
        return false;
      }
    }
    function draft(sceneId) {
      const value = read("draft." + sceneId);
      return value && Number.isFinite(value.start) && value.start >= 0 && value.preset &&
        typeof value.preset.primaryTag === "string" && value.preset.primaryTag.trim() &&
        typeof value.preset.label === "string" && typeof value.preset.id === "string" &&
        (value.preset.tags == null || (Array.isArray(value.preset.tags) && value.preset.tags.every(t => typeof t === "string"))) &&
        typeof value.id === "string" && value.id ? value : null;
    }
    function begin(sceneId, preset, seconds) {
      if (!preset || !Number.isFinite(seconds) || seconds < 0) return null;
      const value = { id: Date.now() + ":" + Math.random().toString(36).slice(2),
        start: seconds, preset: JSON.parse(JSON.stringify(preset)) };
      write("draft." + sceneId, value);
      notify(sceneId);
      return value;
    }
    function clear(sceneId, expectedId) {
      if (expectedId && draft(sceneId)?.id !== expectedId) return false;
      write("draft." + sceneId, null);
      notify(sceneId);
      return true;
    }
    function choose(preset, sceneId) {
      if (!preset) return;
      write("preset", preset.id);
      const pending = sceneId != null && draft(sceneId);
      if (pending) { begin(sceneId, preset, pending.start); return; }
      if (sceneId != null) notify(sceneId);
    }
    function selected(config, sceneId) {
      const pending = sceneId != null && draft(sceneId);
      const id = pending ? pending.preset.id : read("preset");
      const index = config.presets.findIndex((p) => p.id === id);
      return index >= 0 ? index : Math.min(config.defaultPresetIndex || 0, config.presets.length - 1);
    }
    // Keep instant history separate from the selection and any pending range.
    // Resolve the ID against current settings so edits/deletions cannot replay stale tags.
    function rememberInstant(preset) {
      if (preset) write("instantPreset", preset.id);
    }
    function instantPreset(config) {
      const id = read("instantPreset");
      const fallback = previousStore ? previousStore.selected(config) : selected(config);
      return config.presets.find((p) => p.id === id) || config.presets[fallback] || null;
    }
    function storageChanged(event) {
      if (event.storageArea !== storage || (event.key !== null && !event.key.startsWith(prefix))) return;
      const key = event.key?.slice(prefix.length);
      if (key == null) { memory.clear(); unsaved.clear(); }
      else { memory.delete(key); unsaved.delete(key); }
      notify(key?.startsWith("draft.") ? key.slice(6) : null, true);
    }
    function withDraft(sceneId, id, action) {
      if (!id) return false;
      const saveCurrent = () => draft(sceneId)?.id === id && action();
      // Only one tab may submit this draft. Drop extra clicks while the first save is pending.
      return root.navigator?.locks
        ? root.navigator.locks.request(prefix + "save." + sceneId, { ifAvailable: true }, (lock) => lock && saveCurrent())
        : saveCurrent();
    }
    return { draft, begin, clear, choose, selected, rememberInstant, instantPreset, storageChanged, withDraft,
      subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      canFinish: (start, end) => Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start + .05,
      lock: (sceneId) => { if (saving.has(String(sceneId))) return false; saving.add(String(sceneId)); notify(sceneId); return true; },
      unlock: (sceneId) => { saving.delete(String(sceneId)); notify(sceneId); },
      busy: (sceneId) => saving.has(String(sceneId)) };
  }
  let storage;
  try { storage = root.localStorage; } catch (_) { /* Browser policy */ }
  if (!root.QuickMarkersGuide) {
    root.QuickMarkersGuide = createStore(storage);
    root.addEventListener?.("storage", root.QuickMarkersGuide.storageChanged);
  } else if (typeof root.QuickMarkersGuide.rememberInstant !== "function" ||
             typeof root.QuickMarkersGuide.instantPreset !== "function") {
    // Classic Stash may have initialized an older, cached guide before Stash UI's
    // versioned import. Extend that same object: replacing it would split existing
    // subscribers, in-memory drafts and save locks between the two interfaces.
    const existing = root.QuickMarkersGuide;
    const history = createStore(storage, existing);
    existing.rememberInstant = history.rememberInstant;
    existing.instantPreset = history.instantPreset;
  }
  Object.assign(root.QuickMarkersGuide, { parsePresetsJson, presetsToJson, defaultConfig, findExactTag });
  if (typeof module !== "undefined" && module.exports) module.exports = { createStore, parsePresetsJson, presetsToJson, defaultConfig };
})(typeof window !== "undefined" ? window : globalThis);
