# PMV Creator – Stash plugin

## Fehlerkorrekturen in 0.9.27

Der Generator füllt Lücken um angeheftete Clips und freie Felder im Split-Screen. „Anderer Clip“ respektiert die ausgewählten Quellbereiche. Die Tempoerkennung kommt mit langen Bassintros besser zurecht. [Alle Korrekturen im Änderungsprotokoll](CHANGELOG.md).

## Musik und Schnitt in 0.9.26

Der Generator zeigt schon vor dem Start, wie sich Schnittlängen und Drops über den Song verteilen. In **Erweitert → Clips & Auswahl** kann er die Bewegung der Szenenausschnitte an die Musik anpassen. Unter **Schnitt & Ziel** änderst du das Tempo und unter **Effekte & Bilder** verteilst du Akzente auf betonte Schläge. [Anleitung zu den neuen Optionen und zum Einsatz auf einem NAS](README.de.md#musik-und-szenenauswahl-in-0926).

## Bilder und Stash UI in 0.9.25

Bild-Blitz und transparente Bild-Overlays aus der Stash-Bibliothek, mit eigener Timeline-Spur und reproduzierbarer Planung aus dem Seed. Im Generator unter **Bilder** (einfache Ansicht: aufklappbar; **Advanced**: alle Optionen) aktivieren. Standardmäßig bleiben Bilder aus. Auf der Bildspur lassen sich Blöcke verschieben und an den Rändern trimmen; der Inspector ändert Art, Deckkraft, Einpassung und Bildserie. Manuell bearbeitete Blöcke bleiben bei erneutem Generieren erhalten. Vorschau, Schnellaufnahme und FFmpeg verwenden dieselben Bildspannen; für PC-Render mit Bildern ist Helper **0.9.25** erforderlich. **EDL/OTIO enthalten keine Bild-Blöcke.**

Versteckte Ordner aus Stash UI werden in Suche und Generatorquellen ausgeschlossen. Bereits im Projekt gespeicherte Szenen bleiben per ID erreichbar. Der beschriftete Button in der Stash-UI-Playersteuerung öffnet die Szene an der aktuellen Stelle im Editor.

Deterministic PMV (music video) editor inside [Stash](https://github.com/stashapp/stash): pick scenes and markers (culling), arrange them on a beat grid, fine-tune every clip and render frame-exactly with FFmpeg – or hand the cut to DaVinci Resolve & Co. as OTIO/EDL. Works in classic Stash and in [Stash UI](https://github.com/anonym88312/stash-pmv-plugins).

*Deutsch: [README.de.md](README.de.md)*

**My clips:** This is the open project's saved selection. Search by clip label,
video title, file path, scene ID, tags, performer or studio; all search words must
match, ignoring case. Saved source metadata remains searchable without live scene
data. The list shows its project and match count, and search resets on project
switches. Filtering does not change the collection or the generator's input.
Entries come from manually added markers/ranges and generator runs with **Used
segments into My clips** enabled (the default). Further runs keep the collection
and reuse matching markers/ranges. New projects start empty; duplicates and batch
projects using project scenes or My clips inherit the selection.

Architecture, data model and render pipeline: **[docs/KONZEPT.md](docs/KONZEPT.md)** (German) · project format: [schema/pmv-project.schema.json](schema/pmv-project.schema.json) · first-user test in a real Stash 0.31: [docs/TESTBERICHT.md](docs/TESTBERICHT.md) (German) · changes: [CHANGELOG.md](CHANGELOG.md)

**Generator clip variance:** The slider runs from 0 to 100% (default 100%). High values prefer unused, distant source ranges. The visible **Use material → Whole videos** choice is the default, including for older settings with marker flags. **Markers only**, or **Selected ranges only** under My clips, requires an explicit choice. In whole-video mode My clips chooses the source video IDs; its old snippets do not restrict source times. Intro/credits trimming is visible in both views and **Use full duration** disables it. The completed run reports its effective mode and available source time. The same seed and settings remain reproducible.

For long sources, high variance balances twelve temporal sections and prefers large jumps between picks. This distributes source times; it does not detect different visual motifs.

## Super simple

**View** in the toolbar switches directly between **Super simple**, **Simple** and
**Advanced**. The guide has three steps: **choose a song →
create a PMV suggestion → preview and finish**. It shows one current step, without
the sidebar, inspector or editing timeline. If a project already has music or
clips, step 1 offers **Start a new PMV** or **Continue existing project**.
Continuing opens material selection for a song or the preview for an existing cut.
Starting a new PMV keeps the previous project saved.

**Clear timeline** above the timeline (in the guide: preview → **I want to adjust
something**) removes the video clips, split screens and timeline markers while
keeping your song, project scenes and **My clips**. Use **↶** (Ctrl+Z) or
**Restore previous cut** in the guide to undo it.

Suggestions use project scenes when present, otherwise the library, full-video
material, the whole song, automatic cuts and a light zoom. Step 2 has two optional
questions. **Which videos should be considered?** lets you filter the library by tags
and performers, cap candidate videos (1–500) and adjust clip variance. Defaults:
up to 40 library videos or all project scenes, 100% variance. The song still determines
how many cuts you get. **How should the cut look?** offers full screen, two videos
side by side, or a mix. Between full-screen clips you can use hard cuts (default),
crossfades, fades through black or mixed transitions; split screens use hard cuts.
Answers are remembered per project in this browser. You can keep both questions closed.

Tags and performers each have their own **All / Any** choice. **All** requires every
selected value in that group; **Any** requires at least one. If you filter by both
tags and performers, both groups must match. Both default to **All**.

**Save & pause** checkpoints immediately and pauses playback. A pending suggestion
is discarded when its result arrives after pausing; existing project work remains.
Server failure falls back to a confirmed browser copy. If both fail, the project
stays open with a download option. Music upload/preparation finishes before the
pause button becomes available. Material choices are remembered per project in
this browser. The render dialog starts with prepared settings; **Adjust output**
reveals the existing options and retains the user's chosen PC helper.

## Installation

Requirements: Stash with the plugin UI API (`PluginApi.register.route`, `runPluginOperation`; current versions, tested with 0.31). On the Stash server Python ≥ 3.8 (*Settings → System → Python path*) and FFmpeg ≥ 4.4 – the FFmpeg Stash ships is found automatically. Marker end times are used when the server knows `end_seconds`, otherwise a configurable default length applies.

**From Stash (plugin source)** – under *Settings → Plugins → Available plugins → Sources* add

```
https://pepegasan.github.io/Stash-Folder-Sidebar-Plugin/main/index.yml
```

and install **PMV Creator** from the list (updates arrive the same way).

**Manual** – copy the folder [`plugins/pmv-creator/`](https://github.com/PepegaSan/Stash-Folder-Sidebar-Plugin/tree/main/plugins/pmv-creator) of the repository to `<stash-config>/plugins/pmv-creator/`.

**From source**

```bash
npm install
npm run build          # → dist/pmv-creator/
```

**Copy** `dist/pmv-creator/` to `<stash-config>/plugins/pmv-creator/` (no junction/symlink: Stash's plugin scanner does not follow them on Windows and the plugin simply does not appear). Then run *Settings → Plugins → Reload plugins* and reload the page. A button appears in the navbar; the page lives at `/pmv-creator`.

> Runtime data lives inside the installation: projects, segment cache and renders in `pmv-creator/data/`, uploaded music in `pmv-creator/assets/media/` (Stash serves it to the browser from there). To update, copy the folder again and leave both in place; `tests/e2e-stash/sync-plugin.ps1 -PluginsDir <stash>/plugins` does build, copy and "Reload plugins" in one step.

### Stash UI

If [Stash UI](https://github.com/anonym88312/stash-pmv-plugins) is installed, PMV Creator brings an extension module (`assets/stashui.js`, Stash UI Extension API v2) and shows up there without further setup:

- in the menu under **Watch → PMV Creator**: the editor opens as a full-screen page in Stash UI's look (colours, font); × at the top right closes it;
- in the **player's info bar** (key I): "Open in PMV Creator" takes the scene along at the current time;
- in the **selection bar of the scene list**: "PMV Creator" puts all selected scenes into the project;
- in the **header of performer and tag pages**: "PMV with this performer/tag" starts a new project, and the generator picks clips with exactly that performer or tag.

In classic Stash the performer page has the same as **⚡ PMV: <name>**.

Projects are the same as in the classic interface (same backend, same browser storage). The classic way (`/pmv-creator`, navbar button) stays available next to it, also with Stash UI's theme for classic Stash. Tested with Stash UI 3.95.1.

### Settings

*Settings → Plugins → PMV Creator*: FFmpeg/FFprobe path, output folder (if it lies inside a library, enable "Scan after render"), project folder, parallel jobs, clear cache.

### Language

The interface is English. It switches to German when Stash's interface language is German (*Settings → Interface → Language*) or, inside Stash UI, when Stash UI's own language is set to German; the browser language decides when neither says anything. Translations live in `src/locales/` – `npm run i18n:check` lists missing keys, and a new language is one more file.

## Workflow

The editor starts in **simple mode**: while the timeline is empty, the preview shows the three steps (upload the song → Generate PMV → fine-tune & render), and the panels show only what a PMV needs. **Advanced** (toolbar, top right) reveals everything else – edit modes, snapping, the marker search, every generator option, keyframes, exclusions and the "More…" blocks in the inspector. The choice is remembered per browser.

1. **Music**: in the inspector (nothing selected) upload the file or enter a path on the server – or **🎵 From the library…**: every song uploaded once stays on the server and can be picked again without a new upload. The BPM are detected automatically; if needed ×2/÷2 or *Tap*, *Offset = playhead*. The slider on the music lane (♪, left of the timeline) sets how loud the music is in the PMV; **🔊** above the timeline only sets how loud the preview plays in this browser.
2. **Culling** in the sidebar
   * *Scenes*: search; **+ Project** puts a scene into the project pool (the generator picks from it), **→ Timeline** puts the **whole scene** onto the timeline at the playhead – the playhead moves to its end, so pressing it on the next scene puts that one right behind: a compilation in a few clicks (dragging a row onto a track does the same, and the scene view has **→ Whole scene onto the timeline**). Or add scenes directly by **scene id / Stash link** (`123, 456` or `http://stash:9999/scenes/123`, button **+ ID**). Clicking a scene opens it in the **main player** (tabs *PMV preview* / *Scene* above it; **Esc** or **← Back to the PMV** in the middle of the bar above the timeline goes back); the sidebar keeps its facts and markers. **↗ Stash** (in every *Project scenes* row, in the scene view and next to *✎ Edit source* while a clip is selected) opens the scene's page in Stash in a new tab, at the spot the player shows – to add a marker you found while editing, say; when you come back the editor fetches the scene anew (**↻ Reload** does it by hand). A scene row takes the spot of that scene's clip in the PMV player (selected, or under the playhead); without one Stash starts where it stopped last. Markers: **+** (select), **⊘** (exclude), **✂** (take as a range). Ranges via **I/O** (buttons or keys) or Shift+drag on the scrub bar under the player. *Load keyframes* shows the I-frames. **〰 Load waveform** shows the scene's sound under the bar – worked out once on the server (it reads the whole file), then kept.
   * *Markers*: search marker tags across the library and take them in bulk.
   * *Selection*: the bin. Drag snippets onto a track, **→** inserts at the playhead, **⇄** replaces the selected clip, reorder.
3. **Arrange**: by hand or with the **⚡ Generator** (toolbar; in *Selection* with the snippets as its source). It works like a PMV generator, modelled on the Pepega PMV Generator: clips by tags (all/any/without, main tags), performers, rating, length, resolution, shape, path, favourites or "most watched", optionally as markers – or one of your **saved filters** from Stash's scene list (read fresh on every run; criteria it can't translate are named in the dialog). Plus tag stages over the song, variety, "follow the scenes' timeline", automatic cutting by the music's energy (pace slow/normal/fast) or a cut on every beat, every 2 or every 4 beats, transitions of your choice on every cut, bar or phrase (or a mix of them), drops with flash and speed ramps, the effects of the mood (see *Effects* below) and its **split screens** (see *Split screens* below: calm parts full screen, loud parts more fields, drops the fullest – the fields fill V1 and the tracks above it). [Bewegungsanalyse und Synchronisation](docs/KONZEPT.md#bewegungsanalyse) sind getrennt einstellbar. The result lands on the track as ordinary clips (one undo step). The same seed gives the same PMV, 🎲 rerolls.

   ![Generator](docs/screenshots/generator.png)

   **My presets**: **💾 Save as…** keeps the current generator settings (mood, clips with tags/performers, cutting, style) under a name, e.g. "Mia – Hypno". They live on the server, every browser of this Stash sees them; the list loads one again, ✕ deletes it.

   **📦 Several PMVs at once** (*Project* menu, or **Several songs…** in the generator): pick songs (from the song library or upload them), choose the settings (the generator's current ones or a preset) and where to render. Every song becomes its own project, generated one after another in the browser and saved, and its render goes into Stash's task queue. Stash renders them one by one – also when the tab is closed, e.g. overnight on the PC with the render helper. "Cuts like another PMV" only fits that PMV's song, so a batch cuts every song to its own music.

   **Cuts: Like another PMV** (like "PMV as template" in the PMV Generator): pick a PMV from the library (scenes tagged "PMV" or "PMV Creator" first, or search). The plugin measures its cuts and flashes – the backend delivers small gray frames, the detection follows Pepega's rules – and the generator changes clips exactly where the original cuts; flashes become white flashes. With **Take over its music too** (default) its sound becomes the project's song and the cuts sit exactly on the music; with a song of your own they start with the song. Moods then only change the style. Split screens of the original are not rebuilt, only its timing – split screens you choose change on its cuts.

   **Touching up** – in the bar above the timeline while a clip is selected:
   * **🎲 Another clip** (key **N**): the clip gets new material, picked like the generator picks (the same tags, performers and stages as the last run, no scene that plays right next to it). Place, length, speed and transition stay. Pressing again goes on to other scenes instead of back.
   * **📌 Keep** (key **P**): "Generate again" and "Another variant" leave the clip where it is and fill around it – hold on to the good ones, reroll the rest. The generator dialog shows how many clips are kept (*Let them go* releases them).
   * **⏮ ⏭ Review the cuts** (keys **[** / **]**, or **↑** / **↓**; next to the time above the timeline): the previous/next clip is selected and plays from a second before its cut – press again for the one after. On German keyboards [ and ] are AltGr+8/9; the arrows do the same.
   * **⊘ Scene out**: every clip of that scene gets another clip, and the generator skips the scene in this project (one undo step). The bar then offers **Never use it again**: the scene gets the Stash tag `PMV Creator: skip` and ends up in no PMV any more; *Allow it again* in the scene view takes it off.
4. **Fine-tune**: click a clip, then set start, duration (s/beats), source in/out, speed, transition, clip audio and framing in the inspector. **Clip audio** (the clips' own sound under the music) sits right there: 0–200 % per clip, disabled with an explanation on locked tracks. **⇉ Apply to existing clips (N)** sets the same absolute level on existing clips of unlocked tracks (one undo step); the count includes only those clips, skipped locked clips are listed, and the result reports how many actually changed. With nothing selected, *Clip audio* sets the **level for new clips** (by hand, from the generator, in a batch) without changing existing ones. **Use for new clips too** copies a selected clip's level to the project default. The generator has the same slider next to the look and explains its immediate effect, including when closed. 🔊 marks clips with sound. Preview and Quick record amplify clip audio up to 200 % like the render; this browser's listening volume does not affect the recording. If audio amplification is unavailable in the browser, the preview shows its limitation. **〰 Waveform** above the timeline draws the clips' sound in a band at the bottom of every clip (the tracks grow taller while it is on) – to put a sound on the beat; the sound of every scene in view is worked out once on the server (it reads the whole file, over a NAS a minute for a big one) and kept, two scenes at a time, and the switch is remembered per browser. **⇉ Transition for all clips** gives every clip the same transition (one undo step); the preview shows wipes, slides, circle and zoom like the render. Framing (per project under *Output*, per clip in the inspector): **Fit (blurred edges)** shows the whole picture over a blurred, filled copy of itself (default, like the PMV Generator – portrait clips stay complete in a 16:9 video), **Fill (crop)** fills the frame and cuts the edges, **Fit (bars)** adds black bars. **Look** (also under *Output* and in the generator): a colour mood for the whole PMV like in the PMV Generator – Warm, Pink, Cold, Vivid, Black & white, Noir or your own colour, with a strength and extra brightness; preview, Quick record and render look the same (a PC render needs the helper 0.9.5). **Effects** (under *Output* too, and in the generator, whose moods switch them like the PMV Generator's): on the beat **Zoom pulse** (every beat, beats 1 and 3 or every bar, with a strength), **Shake**, **Stutter** (in loud parts the clip jumps back on every other half beat) and **Strobe**; on drops **RGB split**, **Glitch**, **Tunnel**, **Negative**, **Echo** and **Text** (your words slam in); through the song **Colour rush**; with split screens **Flash** (where one begins or ends, pink on a drop, lighter when a field cuts in a loud part) and **Glowing dividers** (pink on every beat). When they fire comes from the beat grid and the music's loudness – the same song and cut always give the same effects, and preview, Quick record and render show the same (a PC render needs the helper 0.9.5). Drops need music.
   **Split screens** like in the PMV Generator: **2-way**, **3-way mirrored** (the same clip left and right, mirrored, another one in the middle), **3-way**, **4-way** and **Kaleidoscope** (one clip, mirrored four times); 2- and 3-way side by side or stacked. They live on the lane **⊞ Split screens** above the tracks: **+** adds one at the playhead (2-way, two bars), drag moves it, its edges change its length, **Del** takes it away – the clips stay. Selected, the inspector sets its layout, its fields, start and length. Each field shows a track: V1 (the bottom one) the first field, V2 the second, … – so a field's clip goes on while the others cut, and every field stays editable like any track. Pink bands on a track show where a field shows it, hatched ones where a split screen hides it. Outside the split screens the top track wins as before; split screens cut hard (no transitions). Preview, Quick record and render show the same (a PC render needs the helper 0.9.6).
   Ground rule: **another part of the scene never changes the clip's place on the timeline.** The clip still runs from A to B, only with other material. This holds for source in/out in the inspector, Alt+drag and ⇄ replace. It also holds in the scene view (double-click the clip or **✎ Edit source** above the timeline): the scene opens in the main player, the clip appears as an orange range on the bar and can be moved. There is also "Start clip here", per marker "↦" (put the clip on this marker) and, with an I/O selection, "Use range" (speed stays) or "Fit range" (exactly this range, speed adapts). **Other scene…** goes back to the scene list; in the scene opened next, "Use this scene here" puts its material into the same slot – or **⇄ Use it in all N clips of that scene** gives every clip of the old scene the new one at once (quicker: **⇄ Replace all N…** above the timeline, then click the new scene in the list on the left) (each at the same relative spot, places and lengths stay, one undo step; the other clips of a selected clip's scene are outlined on the timeline). Length and position are changed on the timeline only (drag edges, move, "Duration").

   ![Moving a clip inside its scene](docs/screenshots/clip-link.png)
5. **Render** (a Stash task with progress) or **Export** → OTIO / EDL / FFmpeg script / render plan / project file.
   **🏷 Label it in Stash** (checkbox in the render dialog, on): once Stash has scanned the finished video, its scene gets the project name as title, a short description (song, number of clips), all performers of the scenes used, the tags at least a quarter of them share and the tag `PMV Creator`. Needs *Scan after rendering* in the plugin settings and an output folder inside a library (rendering on a PC: a folder mapped to a Stash library, e.g. `Y:\PMVs` = `/data/PMVs`). If the editor is closed before that, it catches up the next time it opens. The generator leaves scenes with the tag `PMV Creator` out, so your own PMVs never become material for the next one – unless its tags ask for `PMV Creator`.
   **🔔 Tell me when it is done** (checkbox, on): renders run on without the dialog – close it and keep working, or switch tabs. **⏳** in the toolbar shows every render on its way (progress, waiting in Stash's queue, waiting for the PC) and lists finished ones with **↗ Open in Stash**, ✎ (open its project) and ■ (cancel). When a render is done you hear a chime and the tab title says so; a desktop notification comes on top where the browser allows one – browsers only do that on HTTPS or localhost, not for Stash on a LAN address like `http://192.168.1.10:9999`.
   The render dialog also offers **Quick record (browser)**: the sequence plays once in the browser and is recorded as WebM (MediaRecorder), then saved to the output folder and scanned. It takes exactly as long as the song and needs no FFmpeg on the server – handy on a weak NAS – but it is real time, not frame-exact: a stutter or a slow stream ends up in the video. The FFmpeg render is the exact one.

Edit modes (toolbar): **Snap to neighbours** (clips stop at their neighbours, default) · **Ripple** (later clips move along) · **Overwrite** (overlapped clips are trimmed/split).

### Mouse & keyboard

| Action | Input |
|---|---|
| Move / trim / slip a clip | drag · drag the edges · Alt+drag |
| Without snapping | Shift while dragging |
| Open a clip's source | double-click the clip |
| Play / pause | Space |
| Frame ± / beat ± | ← → / Shift+← → |
| Nudge the selected clip by a frame/beat | Alt+← → / Alt+Shift+← → |
| Split at the playhead · replace with the selected snippet | S · R |
| Another clip for the selected one · keep it when generating again | N · P |
| Previous / next cut (selects the clip, plays from a second before it) | [ ] or ↑ ↓ |
| Delete · ripple delete | Del · Shift+Del |
| Remove the selected split screen (back to full screen there) | Del |
| Timeline marker at the playhead – and away again | M, or **◆ Timeline marker** above the timeline (*Advanced*); on a marker both say **◆ Remove marker** (a double-click on the glyph in the ruler removes it too). A note for yourself that goes into the OTIO export, not a Stash marker |
| Undo / redo | Ctrl+Z / Ctrl+Y (Ctrl+Shift+Z) |
| Zoom | Ctrl+wheel, + / − · wheel = scroll horizontally |

Deep links: `/pmv-creator?scenes=12,34,56` puts scenes straight into the project pool, `?project=<id>` opens a project, `?performer=<id>` or `?tag=<id>` starts a new PMV with that performer/tag.

## Render on your PC (optional)

By default the render runs inside Stash. With the **render helper** it runs on a PC instead – much faster than on a NAS, and the video is saved on that PC, on any drive.

1. **Render** → *Render on*: **My PC** → **Download render helper**. It is a single Python file (`.pyw`: it runs without a window) with your Stash address already filled in. The PC needs Python 3 ([python.org](https://www.python.org/downloads/)) and FFmpeg (e.g. `winget install Gyan.FFmpeg`).
2. Start it once with a double-click. No window opens; the PC shows up in the render dialog within a few seconds (if not, `pmv-render-helper.log` next to the file says why). That first start registers `pmvhelper://` for your Windows user – from then on **▶ Start helper on this PC** in the render dialog starts it (the browser asks once whether it may), also after Windows restarted, and **⏹ Quit helper** stops it. A startup-folder entry (Win+R → `shell:startup`) still works but is not needed any more. *With a window (.py)* is the same helper with a console, for troubleshooting.
3. Enter **Save to** once (e.g. `I:\PMVs`), then **Render on <PC>**. Progress shows in the dialog and in Stash's task list; *Cancel* stops the PC as well.

The download button remains available while a helper is connected. **Download render helper again** fetches the current file; if no file arrives, click **Save helper file again** directly. “Download requested” only confirms that the browser was asked to save it. To switch to the new file, **Quit helper**, wait until it is offline, then start the new file.

The PC fetches the videos and the music over Stash, so nothing else has to be set up. If the videos are also on a drive of the PC (e.g. the NAS as `Y:`), *Read the videos from a drive* maps Stash's paths onto it (`/data/` → `Y:\`). For Stash with a login, enter an API key before downloading the helper.

**Preview from this PC.** While the helper (0.7 or newer) runs, the editor's preview plays the videos of the mapped folders from the PC instead of the NAS (**💻 from PC** next to the player; click it to switch to Stash and back). The helper streams them with the PC's FFmpeg as H.264 – also HEVC, MPEG-4 and other codecs the browser can't play, which the NAS would otherwise convert itself. Anything the helper can't serve still comes from Stash. If Windows asks whether Python may use private networks, allow it. After updating the plugin, reload the editor once with **Ctrl+F5**: Stash lets the browser cache `/pmv-creator`, including its old security settings (the ⚠ next to the player says so).

Command line: `python pmv_backend.py helper --stash http://nas:9999 [--api-key KEY] [--name PC] [--jobs N] [--stream-only] [--no-preview]`. Its segment cache is `%LOCALAPPDATA%\PMV Creator\cache`; pieces older than 14 days are removed when it starts.

## Rendering without Stash (CLI)

The *Render plan (.json)* export contains everything the renderer needs:

```bash
python plugin/backend/pmv_backend.py render my-pmv.render-plan.json -o my-pmv.mp4 --jobs 4
python plugin/backend/pmv_backend.py script my-pmv.render-plan.json --shell sh > render.sh
```

## Development

```bash
npm run watch          # rebuild the bundles on change (incl. manifest/backend)
npm run typecheck
npm test               # Vitest: timeline ops, flatten/transitions, render plan, EDL/OTIO,
                       #         generator, BPM detection, UI smoke test against a mocked Stash
npm run test:backend   # Python e2e with real FFmpeg: every segment type, 30/29.97 fps (CFR),
                       #         cache, generated script, plugin interface, TS-built plan
npm run i18n:check     # keys missing from a locale
npm run release        # build + release/pmv-creator-<version>.zip + index.yml (plugin source)
```

`tests/e2e-stash/` holds the scripts for an isolated Stash test instance (`start-stash.ps1`, `sync-plugin.ps1`).

## Troubleshooting

* **No navbar button**: reload the plugins *and* reload the browser page. On the first start Stash's "release notes" dialog covers the navbar. If the plugin folder is a junction/symlink, Stash does not load it – copy instead.
* **The PMV does not appear in Stash after rendering**: Stash only scans folders inside a library. The render dialog warns when the output folder lies outside; add the folder as a library or choose a folder inside one.
* **"Backend unreachable" / saving only locally**: Python is missing or not configured in Stash (*Settings → System → Python path*). Details are in the Stash log.
* **Render fails with `Unrecognized option 'filter_complex_script'`**: FFmpeg 8 dropped that option; PMV Creator 0.9.7 detects the FFmpeg version and uses `-/filter_complex` instead. On a PC that renders with the helper, download the helper again (*Render → My PC*).
* **The waveform does not load**: the music is served via `ui.assets`. Check whether `/plugin/pmv-creator/assets/media/<file>` is reachable in the browser.
* **Preview stutters / stays black**: codecs the browser cannot play (e.g. HEVC in Firefox, WMV) go through Stash transcodes, which restart on every seek. The render is not affected.

## License

[MIT + NO CLAUDE (MITNC-1.0)](LICENSE). The words of the text effect are drawn with [Anton](https://github.com/googlefonts/AntonFont) (SIL Open Font License 1.1, see `plugin/assets/fonts/OFL.txt`).
