# PMV Creator – Konzept & Architektur

Ein Stash-Plugin, das als **deterministischer Editor** arbeitet: Szenen, Marker und frei geschnipselte Segmente werden gezielt vorausgewählt, auf ein Beat-Raster arrangiert, feinjustiert und anschließend frame-genau gerendert oder an ein NLE übergeben.

## 1. Abgrenzung

| Bestehende PMV-Plugins | PMV Creator |
|---|---|
| Zufällige Clips in festen Intervallen | Jeder Clip ist bewusst gewählt (Marker, Bereich, Szene) |
| Ergebnis ist ein fertiges Video, nicht editierbar | Projektdatei mit editierbarer Timeline (verschieben, trimmen, slippen, ersetzen, Undo) |
| Zufall bei jedem Lauf | Gleiches Projekt ⇒ gleiches Video, Frame für Frame. Auch „Mischen“ nutzt einen festen Seed |
| Nur Rendern | Rendern **oder** Export als EDL / OTIO / FFmpeg-Skript für DaVinci Resolve & Co. |

## 2. Architektur

```
 Browser (Stash-UI)                                          Stash-Server
┌────────────────────────────────────────────────┐        ┌─────────────────────────────────┐
│ PMV Creator  (React über window.PluginApi)      │        │ GraphQL                          │
│                                                │  GQL   │  findScenes / findSceneMarkers   │
│  Sidebar  ── Culling ──► Bin / Ausschlüsse     │◄──────►│  runPluginOperation ─┐           │
│  Timeline ── EditAction ─► Reducer ─► Projekt  │        │  runPluginTask ──────┼─► Job-Queue│
│  Preview  ◄─ flattenTimeline(Projekt)          │        │  /scene/{id}/stream, Sprites/VTT │
│  Export   ── buildRenderPlan / EDL / OTIO      │        │  /plugin/pmv-creator/assets/media│
└────────────────────────────────────────────────┘        └──────────────────────┬──────────┘
                                                                                 ▼
                                             plugin/backend/pmv_backend.py ──► FFmpeg
                                             (Projekte, Upload, Keyframes, Render)
```

* **Zwei Hosts, ein Editor.** Der Editor weiß über einen `Host` ([src/host.ts](../src/host.ts)) nur, wo er läuft: wer die Adresszeile besitzt (`?project=`, Deep-Links `?scenes=`/`?t=`), wo eine Szene aufgeht und wie viel Platz oben frei bleibt. *Klassisches Stash*: Route `/pmv-creator` + Navbar-Button über `PluginApi`. *Stash UI*: ein Erweiterungsmodul ([src/stashui.tsx](../src/stashui.tsx), Extension-API v2) registriert einen Menüeintrag unter „Watch“, den Editor als Overlay-Seite (`#/p/pmv-creator/editor`) und Slots in der Player-Infoleiste, im Zahnrad-Menü und in der Auswahlleiste der Szenenliste. Stash UI hat kein Bootstrap und kein `PluginApi`, deshalb bringt dieses Bundle sein eigenes React mit, und [styles.css](../src/styles.css) zeichnet unter `.pmv-root[data-host="stashui"]` die wenigen Bootstrap-Klassen mit Stash UIs Farbvariablen nach.
* **Frontend**: TypeScript und React, mit esbuild gebündelt: `pmv-creator.js` (IIFE für klassisches Stash, `react` auf `PluginApi.React` umgebogen über [src/shims/react.ts](../src/shims/react.ts), denn eine zweite React-Instanz würde Hooks im Stash-Baum zerstören) und `assets/stashui.js` (ESM mit eigenem React für Stash UI). Die Seite hängt als Route `/pmv-creator` in Stash (bewusst nicht unter `/plugin/…`: diesen Präfix beantwortet der Stash-Server selbst und liefert für alles außer Assets/JS/CSS ein 404, ein Reload der Seite würde sonst scheitern), dazu kommt ein Navbar-Button ([src/index.tsx](../src/index.tsx)).
* **Daten aus Stash**: ein schlanker `fetch`-GraphQL-Client (gleiche Origin, Session-Cookie). Szenen, Dateipfade, Marker inkl. Tags, Stream-URLs und Sprite-VTTs kommen aus [src/stash/queries.ts](../src/stash/queries.ts).
* **Backend**: ein Python-Skript ohne Abhängigkeiten, `interface: raw`. Kurze Aufgaben laufen synchron über `runPluginOperation`, der Render als Stash-Task über `runPluginTask`. Der Task hat Fortschrittsbalken und ist abbrechbar.
* **Reine Logik ohne React** (`model/`, `timeline/`, `culling/`, `export/`, `state/reducer.ts`): Sie ist vollständig unit-getestet und wird von UI, Preview und Export gemeinsam genutzt.

## 3. Ordnerstruktur & Manifest

```
pmv-creator/
├─ plugin/                         → Inhalt des Stash-Plugin-Ordners (vom Build kopiert)
│  ├─ pmv-creator.yml              Manifest: UI, Backend, Settings, Task
│  ├─ assets/                      icon.svg; zur Laufzeit stashui.js (Build) und media/ (Uploads)
│  └─ backend/pmv_backend.py       Projekte, Audio-Upload, Keyframes, Bewegungsanalyse, FFmpeg-Render, CLI
├─ schema/pmv-project.schema.json  JSON-Schema (Draft 2020-12) des Projektfiles
├─ src/
│  ├─ index.tsx                    klassisches Stash: Route + Navbar-Button
│  ├─ stashui.tsx                  Stash UI: Erweiterungsmodul (Menü, Overlay-Seite, Slots)
│  ├─ host.ts                      Host-Abstraktion (Adresszeile, Deep-Links, Szenen-Links)
│  ├─ shims/react.ts               "react" → PluginApi.React (nur im klassischen Bundle)
│  ├─ model/                       Projekt-Typen (= Schema), Defaults, Migration
│  ├─ timeline/                    Edit-Operationen, Flatten, Übergänge, Zeit/Raster
│  ├─ culling/                     Marker/Bereiche → Snippets/Ausschlüsse
│  ├─ generator/                   PMV-Generator: Material, Rhythmus/Drops, Auswahl, Bewegungsanalyse
│  ├─ state/                       Reducer (Actions, Undo/Redo), Store/Autosave, Transport
│  ├─ stash/                       GraphQL, Queries, Backend-Calls, Streams, Sprites, Cache
│  ├─ audio/                       Waveform-Peaks, BPM- und Phasenerkennung
│  ├─ export/                      Render-Plan, EDL (CMX3600), OpenTimelineIO
│  └─ ui/                          Sidebar, Timeline, Preview, Inspector, Toolbar
├─ tests/                          Vitest (Logik + UI-Smoke) · Python-E2E mit echtem FFmpeg
├─ build.mjs                       esbuild → dist/pmv-creator/
└─ dist/pmv-creator/               installierbares Plugin
     pmv-creator.yml · pmv-creator.js · pmv-creator.css · backend/ · schema/ · data/ (Laufzeit)
```

[plugin/pmv-creator.yml](../plugin/pmv-creator.yml), das Wichtigste:

| Schlüssel | Zweck |
|---|---|
| `ui.javascript` / `ui.css` | Bundle aus `build.mjs` |
| `ui.assets: {/: assets}` | `/plugin/pmv-creator/assets/…`: `stashui.js` (Erweiterungsmodul für Stash UI, das Stash UI genau dort erwartet), `icon.svg`, `media/` (hochgeladene Musik für Waveform und Vorschau) |
| `exec: [python, {pluginDir}/backend/pmv_backend.py]`, `interface: raw` | Backend. Stash ersetzt `python` durch den konfigurierten Interpreter |
| `settings` | FFmpeg-/FFprobe-Pfad, Ausgabe- und Projektordner, parallele Jobs, Scan nach Render, Cache leeren |
| `tasks: Render PMV` | Render-Job in der Stash-Queue (Fortschritt, Abbrechen) |

## 4. UI & Workflow

```
┌ Toolbar: Projekt · Undo/Redo · Modus (Einrasten/Ripple/Überschreiben) · Snap+Raster · Export · Rendern ┐
├──────────────────────┬───────────────────────────────────────────────┬──────────────────────────────┤
│ Sidebar              │ Preview (4 Player, Musik als Master-Clock)     │ Inspector                    │
│ [Szenen|Marker|Ausw.]│                                               │ Clip: Start, Dauer (s/Beats),│
│ Suche → Szene →      │                                               │ In/Out, Speed, Übergang, Ton │
│ Drill-Down:          │                                               │ sonst: Musik, Raster, Ausgabe│
│  Player, Filmstreifen│                                               │                              │
│  Scrub-Bar: Marker,  ├───────────────────────────────────────────────┴──────────────────────────────┤
│  Ausschlüsse, Snippets│ Lineal (Zeit + Takte) · Musik (Waveform, Beat-Raster) · V2 · V1 · Playhead   │
│  Keyframes, I/O       │ Clips: ziehen = verschieben · Ränder = trimmen · Alt = slippen · Drop aus Bin │
└──────────────────────┴──────────────────────────────────────────────────────────────────────────────┘
```

**Culling (Seitenleiste)**
* *Szenen*: Suche nach Text, Tags und Performern, oder direkt per Szenen-ID bzw. Stash-Link (mehrere auf einmal, unbekannte IDs werden gemeldet). Treffer werden zum Projekt-Pool hinzugefügt. Der Drill-Down zeigt Metadaten, Player, einen Filmstreifen aus Stash-Sprites und eine Scrub-Bar mit Markern, Ausschlüssen, Snippets und **I-Frame-Keyframes** (über `ffprobe` im Backend, optional mit Einrasten von I/O).
* *Auswählen*: Ein Marker oder ein I/O-Bereich wird zum **Snippet** in der Bin.
* *Ausschließen*: Ein Marker oder Bereich wird zur **Exclusion**. Auto-Arrange überspringt ihn, Clips darauf werden in der Timeline schraffiert.
* *Schnipseln*: I/O setzen bzw. Shift+Ziehen auf der Scrub-Bar ergibt ein Snippet. „→ Timeline“ fügt direkt am Playhead ein.
* *Marker*: bibliotheksweite Suche nach Marker-Tags, mit Mehrfachauswahl in die Bin.

**Timeline**
* Spuren: `tracks[0]` ist oben. Bei Überlappung gewinnt die obere Spur, wie in jedem NLE.
* **Split-Screens** wie im PMV Generator ([layouts.ts](../src/model/layouts.ts)): Bereiche der Timeline (`project.layouts`, eigene Spur „⊞ Split-Screens“ über den Videospuren), in denen das Bild in Felder geteilt ist – 2er, 3er gespiegelt (außen derselbe Clip, rechts gespiegelt), 3er, 4er, Kaleidoskop (ein Clip, vierfach gespiegelt); 2er und 3er nebeneinander oder übereinander. Jedes Feld zeigt eine Spur: Gruppe 0 die unterste (V1), Gruppe 1 die darüber usw. Ein Feld-Clip läuft weiter, während die anderen Felder schneiden. Außerhalb der Bereiche gilt wie immer die oberste Spur. Felder in geraden Pixeln (Chroma), Trennlinien 2 px bei 1280 Breite; ein Clip, dessen Form bis 16 % an die des Felds herankommt, füllt es (Pepegas Regel), sonst gilt sein Bildausschnitt. Split-Screens schneiden hart (keine Übergänge hinein, darin, hinaus).
* Granulare Steuerung pro Clip: Start, Dauer (Sekunden oder Beats), Quell-In/-Out, Speed (wahlweise *Dauer halten* = beat-sicher oder *Bereich halten*), Clip-Ton, Übergang, Bildausschnitt. Clip-Ton steht offen im Inspector (nicht unter „Mehr…“); auf gesperrten Spuren ist der Regler deaktiviert und erklärt das Entsperren. `project.clipVolume` ist der Pegel, mit dem neue Clips starten (Hand, Bin, Generator, Stapel); eine Änderung lässt vorhandene Clips unverändert. „Auch für neue Clips verwenden“ übernimmt einen gewählten Clip-Pegel als Standard. „⇉ Auf vorhandene Clips anwenden (N)“ setzt denselben absoluten Pegel auf entsperrte Clips (`clips/volume`, ein Undo-Schritt). [ClipAudioApply](../src/ui/ClipAudioApply.tsx) zählt nur bearbeitbare Clips, nennt gesperrte separat und meldet tatsächlich geänderte Clips; ohne Änderung ist der Knopf deaktiviert.
* Ganze Szene auf die Timeline ([wholeSceneAction](../src/ui/editing.ts)): ein Clip über die volle Länge (ohne Beat-Quantisierung), die Szene kommt im selben Undo-Schritt in `sources`; der Playhead springt ans Clip-Ende, sodass die nächste Szene dahinter landet (Compilation). Buttons „→ Timeline“ in beiden Szenenlisten und in der Szenenansicht, außerdem Drag einer Zeile auf eine Spur.
* **↗ Stash** ([StashLink](../src/ui/sidebar/StashLink.tsx), Forum-Wunsch 0.9.9): die Szenenseite in Stash in einem neuen Tab (`host.sceneHref`), um dort z. B. einen beim Schneiden gefundenen Marker zu setzen. Beide Hosts nehmen `?t=<Sekunden>` (klassisch `/scenes/<id>?t=`, Stash UI `#/scene/<id>?t=` im Hash) und starten den Player dort statt an der gemerkten `resume_time` – ohne `t` dort, wo die Szene zuletzt gestoppt wurde (0.9.9 schickte in Stash UI keins, daher der Bericht „öffnet, wo die Szene früher beendet wurde“). Die Stelle: Szenenansicht = Player-Zeit; Zeile unter *Projekt-Szenen* und der Knopf neben „✎ Quelle bearbeiten“ = [sceneSpotInPlayer](../src/ui/monitor.tsx) (gewählter Clip dieser Szene, sonst oberster Clip unter dem Playhead; Quellzeit `sourceIn + (t − start) · speed`), beim Klick frisch berechnet (`at` als Funktion, href im onClick gesetzt). Kommt der Editor wieder nach vorn (`focus` / `visibilitychange`), holt [refreshScenes](../src/stash/sceneCache.ts) die geöffneten Szenen neu und tauscht sie im Cache aus, ohne sie vorher zu entfernen – neue Marker erscheinen, die Szenenansicht bleibt stehen. „↻ Neu laden“ nutzt denselben Weg.
* Nachträgliche Editierbarkeit ohne Kollateralschaden: Der Standardmodus **Einrasten** lässt Clips an Nachbarn stoppen, nichts anderes ändert sich. *Ripple* und *Überschreiben* sind bewusst wählbar. **Slip** (Alt+Ziehen) tauscht das Material bei unveränderter Position. **Ersetzen** (R) tauscht die Quelle, Slot, Speed und Übergang bleiben.
* **Material und Slot sind getrennt.** Ein anderer Quell-Bereich ändert nie Start oder Länge auf der Timeline (A → B bleibt). Alle Wege führen über `clip/slip` bzw. `clip/source` ([setClipSource](../src/timeline/ops.ts)): Inspector In/Out, Alt+Ziehen, ⇄, in der Szenen-Ansicht der verschiebbare orange Clip-Bereich, „Clip-In = Player“, „↦“ pro Marker und „Auswahl übernehmen/einpassen“, auch mit einer anderen Szene. *Einpassen* ist der einzige Fall, in dem sich etwas am Clip ändert: der Speed, damit genau der gewählte Bereich in den Slot passt. Position und Länge ändern nur Timeline-Gesten (Ziehen, Trimmen, „Dauer“).
* Snapping auf Beat-Raster (Takt … 1/16), Clip-Kanten, Marker, Playhead. Shift beim Ziehen schaltet es aus.
* Der **⚡ Generator** erzeugt einen kompletten Schnitt als Startpunkt, siehe [Generator](#generator).

**Audio**: Musik hochladen oder per Server-Pfad einbinden. Die Waveform wird aus dekodierten Peaks gezeichnet, nur der sichtbare Ausschnitt. **Clip-Wellenformen** (Op `audio_peaks`): FFmpeg dekodiert die Tonspur einer Szenendatei einmal zu 50 Spitzenwerten pro Sekunde (ein Byte je Wert; Cache `data/cache/peaks/` nach Pfad, Größe und mtime); der Editor fragt sie erst auf Wunsch an (Schalter 〰 über der Timeline, „Wellenform laden“ in der Szenenansicht), zwei Szenen parallel, sichtbare zuerst ([peaks.ts](../src/ui/peaks.ts)), und zeichnet pro Spur eine Canvas nur für den sichtbaren Ausschnitt ([ClipWaves.tsx](../src/ui/timeline/ClipWaves.tsx)); solange der Schalter an ist, sind die Videospuren 76 statt 52 px hoch, und die Wellenform liegt gespiegelt in den unteren 24 px jedes Clips unter Thumbnail und Label. Für BPM und Beat-Phase wählt `detectSongGrid` nach dem Audio-In-Punkt ein bis zu 120 Sekunden langes Fenster mit vielen hörbaren Pegelanstiegen. Tiefe und hohe Impulse werden separat korreliert. Eine Oktavprüfung reduziert Doppeltempo bei hellen Zwischenschlägen. Die Phasensuche rechnet das Messfenster wieder in die Projektzeit um. Die Erkennung liefert ein konstantes Tempo. Bei fehlenden Impulsen bleibt das Raster erhalten. Tap-Tempo und „Offset = Playhead“ sind weiterhin möglich.

**Preview**: Ein Pool aus acht `<video>`-Elementen ([engine.ts](../src/ui/preview/engine.ts)). Eines spielt den aktuellen Clip (in einem Split-Screen die Clips aller Felder), die anderen laden die nächsten Clips (bis 12 s voraus, höchstens zwei Dateien gleichzeitig, der nächste zuerst) und warten pausiert auf ihrem ersten Bild; ein Schnitt ist damit nur ein Sichtbarkeitswechsel. Der wartende Clip startet 0,1 s vor seinem Schnitt unsichtbar und stumm, damit er beim Schnitt schon läuft. Lange Dateien haben ihren `moov`-Index oft am Ende (mehrere MB), das Öffnen dauert über NAS/WLAN dann eine Sekunde und mehr – deshalb das Vorladen. Die Musik ist die Master-Clock: kleine Bild-Drift gleicht die Abspielrate aus (±8 %), ab 250 ms wird gesprungen, und zwar dorthin, wo die Uhr steht, wenn der Seek fertig ist (Seek- und Ladezeit misst jeder Player selbst). Ein laufender Seek wird nie vom nächsten abgebrochen – sonst kommt bei langsamen Seeks nie ein Bild an. Hat der aktuelle Clip noch kein Bild, bleibt das letzte stehen statt Schwarz. Direktstreams werden bevorzugt, sonst Stash-Transcodes mit `?start=` (davon höchstens einer im Voraus). Gezeichnet wird auf ein Canvas ([compositor.ts](../src/ui/preview/compositor.ts)), dasselbe wie bei der Schnellaufnahme: Die Engine beschreibt nur, welcher Player wie zu sehen ist (`view`), der Compositor zeichnet Übergänge (Deckkraft, Ausschnitt, Verschiebung, Zoom, Unschärfe, Farbblende), Bildausschnitt und Look. Die Player selbst liegen kaum sichtbar (Deckkraft 0,001) über dem Canvas: Ein Video, das Chrome gar nicht zeichnet, bekommt nur noch alle ~250 ms ein neues Bild. Beide Seiten eines Übergangs laufen.

**Clip-Audioausgabe** ([audio.ts](../src/ui/preview/audio.ts)): Der Clip-Pegel reicht von 0 bis 2. Bei Verstärkung führt ein `MediaElementAudioSourceNode` durch einen `GainNode`; das Media-Element selbst bleibt bei Lautstärke 1. Normale Vorschau bleibt bis dahin nativ. Eine gemeinsame AudioContext-/WeakMap-Verwaltung verhindert doppeltes Erfassen desselben Elements (auch bei Remounts). Die PreviewEngine multipliziert den vollen Clip-Pegel erst danach mit der Browser-Hörlautstärke; vorlaufende und abgelaufene Clips bleiben stumm. Die Schnellaufnahme verwendet dieselbe Ausgabe mit dem Aufnahme-Mix als Ziel, ohne Hörlautstärke und ohne zusätzliche Clip-Ausgabe auf die Lautsprecher. Beim Aufräumen werden die eigenen Verbindungen getrennt. Fehlt Web Audio, bleibt native Vorschau möglich und zeigt eine aktive Verstärkungsgrenze an. Dies beschreibt den Clip-Pegel; Frame-Timing und Musikvorschau behalten ihre bestehenden Näherungen.

## Generator

Der Dialog **⚡ Generator** macht, was ein PMV-Generator macht: Er wählt Clips nach Kriterien und schneidet sie auf die Musik. Das Ergebnis ist aber kein fertiges Video, sondern ein normaler, editierbarer Schnitt auf einer Spur. Er entsteht als **ein** Undo-Schritt, und die verwendeten Segmente landen in der Auswahl, damit jeder Clip per ⇄ tauschbar ist. Alle Zufälle laufen über einen sichtbaren Seed. Gleiche Einstellungen, gleicher Seed und gleiche Bibliothek ergeben dasselbe PMV.

Die Pipeline ist in [src/generator/](../src/generator/) in reine, getestete Stufen gegliedert:

**Verteilung langer Quellen ab 0.9.14:** [spread.ts](../src/generator/spread.ts) verteilt die bevorzugten Picks auf zwölf zeitliche Abschnitte je Szene und sucht, soweit freie Bereiche passen, mindestens 18 % der verfügbaren Quellspanne Abstand zum letzten Pick derselben Szene. Die Last pro Abschnitt zählt Quellsekunden und gilt über Tag-Stufen und Split-Screen-Felder hinweg. Auch frühe Picks aus einer langen Quelle sollen deshalb deutlich auseinanderliegen. Enge Marker-/Bin-Bereiche und „Dem Verlauf folgen“ bleiben Grenzen; existiert darin kein ferner freier Bereich, werden zuerst die übrigen freien Bereiche genutzt. Der Regler steuert weiterhin den Anteil der Picks, die diese Bevorzugung erhalten. Dies verteilt Quellzeiten und erkennt keine visuellen Motive oder Kameraschnitte.

**Reaktionsfähigkeit ab 0.9.13:** Die Oberfläche verwendet `buildGenerationAsync`. [cooperate.ts](../src/generator/cooperate.ts) führt dieselbe Berechnung wie die synchrone API in Zeitabschnitten von etwa 8 ms aus und gibt dazwischen per Timer Eingabe und Darstellung frei; der Status zeigt den Fortschritt. [usage.ts](../src/generator/usage.ts) führt zusammengefasste belegte Bereiche und einen gewichteten Intervall-Index. Auch nach Erschöpfung einer einzelnen Quelle prüft die Wiederverwendung ihre Grenzen in einem Durchlauf, statt jeden Startpunkt erneut mit allen alten Clips zu vergleichen. Die Laufzeitmessung umfasst ausdrücklich diesen Lastfall.

**Clip-Varianz:** `select.variance` (0–100, Standard für neue und alte Einstellungen: 100) steuert pro Slot mit einer eigenen Seed-Zufallsfolge die Bevorzugung freier Quellbereiche. [usage.ts](../src/generator/usage.ts) speichert vollständige Intervalle (`sourceIn` bis `sourceIn + duration × speed`) des gesamten Laufs, gemeinsam für alle Stufen und Felder; beibehaltene Clips sind vorab reserviert. Freie Startfenster werden nach Breite gewichtet gezogen. Sind sie erschöpft, gewinnt ein möglichst wenig wiederverwendeter Bereich. Tempokarten dürfen bei hoher Varianz nicht dieselben Vorschau-Stellen endlos wiederholen: verbrauchte Messpunkte weichen freien Bereichen aus. Marker bleiben im Markerbereich, ein zu kurzer Bereich wird für den Slot verlangsamt. Explizite Startpunkt-Modi Anfang/Fortsetzen bleiben erhalten; der Dialog bietet beim Modus Anfang den Wechsel zu zufälligen Startpunkten an. Szenen-/Performer-Abwechslung bleibt separat steuerbar. Der Wert geht in Browser-Einstellungen, Presets und gespeicherte Generator-Läufe ein.

| Stufe | Datei | Inhalt |
|---|---|---|
| Clips | [material.ts](../src/generator/material.ts), [run.ts](../src/ui/generator/run.ts) | Stash-Filter, Szenen/Marker → Kandidaten, Tag-Stufen, Ausschlüsse herausschneiden |
| Schnitt | [rhythm.ts](../src/generator/rhythm.ts) | Energie pro Beat (relativ zum Song), Drop-Erkennung, Schnittraster, Stufen-Zuordnung |
| Split-Screens | [layouts.ts](../src/generator/layouts.ts) | Welches Layout wo (Pepegas `levelFor`/`pickLayout` mit Seed), Feld-Schnitte reihum, Form der Felder |
| Auswahl | [assemble.ts](../src/generator/assemble.ts) | Welcher Clip und welche Stelle in welchen Slot (und welches Feld): Vielfalt, Zeitleiste, Tempo-Match, Form passend zum Feld, Speed-Rampen, Übergänge |
| Bewegung | [motion.ts](../src/generator/motion.ts) | Bewegungsmessung, Rhythmus, Beat-Fit, Tempokarten aus Scene-Previews |
| Ergebnis | [generate.ts](../src/generator/generate.ts) | Presets, Bereich, Beat-Sync-Nachlauf, Anwenden im Reducer (behaltene Clips bleiben, der Lauf wird im Projekt gemerkt) |
| Nachbessern | [reroll.ts](../src/generator/reroll.ts), [clipActions.ts](../src/ui/clipActions.ts) | 🎲 neues Material für einzelne Clips, ⊘ Szene raus |
| Schnitt-Vorlage | [template.ts](../src/generator/template.ts), [cutTemplate.ts](../src/ui/generator/cutTemplate.ts) | Schnitte und Blitze eines anderen PMV messen, als Slots verwenden |

**Nach dem Erzeugen.** Das Projekt merkt sich den letzten Lauf (`generator`: Einstellungen, Seed, Bereich). Darauf bauen drei Werkzeuge in der Leiste über der Timeline auf:
* **🎲 Anderer Clip** (N) holt die Kandidaten desselben Laufs (gleiche Filter und gleicher Seed, also dieselbe Auswahl aus der Bibliothek, pro Sitzung gecacht) und gibt dem Clip neues Material aus seiner Tag-Stufe. Platz, Länge, Speed und Übergang bleiben. Gewählt wird nach den Generator-Regeln: nicht die bisherige Szene, keine Szene der ±6 Nachbarn, wenige Clips pro Szene, eine noch freie Stelle. Wiederholtes Drücken meidet die gerade verworfenen Szenen. Projekte ohne gespeicherten Lauf ziehen aus den eigenen Szenen.
* **📌 Behalten** (P, `clip.pinned`): Erneutes Erzeugen lässt den Clip stehen. Slots, deren Mitte in einem behaltenen Clip liegt, bleiben leer, und der Clip zählt für die Vielfalt mit. Neue Clips weichen ihm aus, auch bei „Spur vorher leeren“.
* **⊘ Szene raus** legt einen Ausschluss über die ganze Szene und würfelt alle ihre Clips neu, beides in einem Undo-Schritt. *Nie wieder verwenden* setzt in Stash den Tag `PMV Creator: skip`, den jeder Generator-Lauf ausfiltert (als `excludes` im Stash-Filter und zusätzlich auf dem Client). In der Szenen-Ansicht nimmt *Wieder erlauben* ihn ab. Genauso fallen die hier gerenderten PMVs (Tag `PMV Creator` aus 🏷) heraus, außer die Tags des Generators verlangen ihn (`skipTags` in `ui/generator/run.ts`; die Quelle *Auswahl* ist davon ausgenommen).

**Abgleich mit dem Pepega PMV Generator** (`stash-pmv-plugins/plugins/pmvGenerator`, bis Commit `0a0541ff80207602e623b1470ef92d069ffeaeeb`, geprüft am 16.11.2026):

| Pepega | PMV Creator |
|---|---|
| Bilder: Blitz/Serie und transparentes Overlay, Filter, Bildrate, laute Teile | `model/pictures.ts` und `generator/pictures.ts`: eigener Seed-Zufallsstrom; Timeline-Blöcke in `project.pictures`, Datei-Snapshots in `project.images`. Gleichartige Blöcke überlappen sich nicht. Manuell bearbeitete Blöcke bleiben beim Generieren erhalten. `PictureIndex` und `pictureSpans` sind gemeinsame Zeitbasis für Vorschau, Schnellaufnahme und Render. |
| Stash UI: versteckte Ordner, gespeicherte Ordnerfilter, `player.controls` | Ordnerpfade aus Browser/Plugin-Konfiguration werden mit `findFolders` aufgelöst; Suchabfragen schließen sie über `files_filter.parent_folder` aus. ID-Abfragen bleiben unverändert. Der sichtbare Player-Button übernimmt Szene und aktuelle Zeit. |
| Clips aus: Filter, Playlist, Versus, Meistgesehen | Filter, Oft angesehen (30 Tage, sonst insgesamt), Projekt-Szenen, Auswahl. Playlists/Versus (Stash UI) fehlen noch |
| Szenen / Bilder / Marker; Tags alle/eines/ausschließen, Haupt-Tags, Performer, Favoriten, Bewertung, Mindestlänge, Auflösung, Format, Ordner | gleiche Filterlogik (`buildFilter` portiert, inkl. „Haupt-Tags + eines“ auf dem Client). Ordner als „Pfad enthält“ bzw. gespeicherter Ordnerfilter; Bilder als eigene Blitz-/Overlay-Spur mit `buildImageFilter`. |
| Tag-Stufen A → B → C, letzte auf Drops (2 Takte) und im Finale (letztes Zehntel) | gleich (`assignStages`). Eine leere Stufe leiht sich Clips von den anderen |
| Schnitt automatisch nach Energie, Pace 8·4·2 / 4·2·1 / 2·1·1, Schwellen 0,4/0,72; fest alle N Beats; auf dem Taktraster; kürzester/längster Clip | Die Automatik plant vom Ende her mit Blick auf die Energie des gesamten Abschnitts, das Taktmaß, anstehende Drops, Mindestdauer und erzwungene Layoutwechsel. Feste Längen, Muster und Vorlagen bleiben separat wählbar. |
| Übergänge beim Schnitt: Whip (Bewegungsunschärfe), Zoom-Einstieg, Flash | die 13 xfade-Übergänge der Timeline (Blitz, Überblenden, Schwarzblende, Auflösen, Wischen, Schieben, Kreis, Zoom, Unschärfe, Verpixeln, Uhr) oder *Mix* (jedes Mal ein anderer, nie zweimal derselbe, eigene Zufallsfolge – die Clips eines Seeds bleiben gleich); auf jedem Schnitt, jedem Takt oder pro Phrase. Längen: Blitz ≤ 0,12 s, Phrase 1 Beat, sonst ≤ 0,3 s bzw. ein Drittel des Clips |
| Drop: Energie +0,35 gegenüber einem Takt davor, > 0,6, höchstens alle 16 Beats | gleich. Am Drop wird immer geschnitten, optional mit Flash |
| Vielfalt: Szene nicht in den letzten 24 Clips, Performer möglichst nicht in den letzten 4 | gleich |
| Szenen-Zeitleiste folgen (±12 %) | gleich |
| Speed-Rampen (ruhig langsamer, laut schneller, Schub auf Drops) | als feste Clip-Geschwindigkeit pro Slot (0,75× / 1,15× / 1,4×) |
| Stimmungen Klassik / Maximal / Hypno / Clean | als Presets für Schnitt, Stil, Effekte und Split-Screens wie dort (Klassik: Zoom-Puls, Wackeln, Stottern, RGB-Split, Glitch, Blitz, leuchtende Trennlinien; Vollbild, 3er gespiegelt, 3er · Maximal: alle Effekte außer Stroboskop, alle Layouts · Hypno: Zoom-Puls, Tunnel, Echo, Farbrausch; Vollbild, Kaleidoskop, 3er gespiegelt · Clean: Zoom-Puls; Vollbild, 2er, 3er gespiegelt). Einstellungen und Presets von vor den Split-Screens bekommen die ihrer Stimmung |
| Clip-Tempo folgt der Musik | Gemeinsame Bewertung von Szene und Ausschnitt in [matching.ts](../src/generator/matching.ts). Optional kurze Originalproben bei fehlenden Vorschauen. |
| Bewegung auf den Beat | Optionaler Abgleich nach der Auswahl innerhalb der erlaubten Quellgrenzen. |
| PMV als Vorlage (Schnitte, Layouts, Blitze, Musik eines PMV) | Schnitte, Blitze und Musik (`template.ts`): Schnittregel gleich (größte Regionsdifferenz > max(0,09; 3,2 × Median der letzten 12), ≥ 0,15 s Abstand, auf Beats ±80 ms). Blitz anders: Pepega zählt einen Sprung auf ein helles Bild, was ein Schnitt auf einen hellen Clip auch ist; hier ist ein Blitz ein kurzes (≤ 0,5 s), fast einfarbig helles Bild (Helligkeit ≥ 0,45, Streuung ≤ 0,08). Gemessen wird jedes Frame (30 fps, 64 px) statt Stichproben beim schnellen Abspielen. Die Layouts des Originals nicht – gewählte Split-Screens wechseln auf seinen Schnitten (`snapLayouts`) |
| Farb-Looks (Warm, Pink, Kalt, Kräftig, S/W, Noir, eigene Farbe; Stärke; Helligkeit) | gleich ([look.ts](../src/model/look.ts)): dieselben CSS-Filter und Soft-Light-Tönungen; für FFmpeg zu einer Farbmatrix gefaltet (`colorchannelmixer`, Offset über die Alpha-Spalte), Tönung per `blend=softlight`, dunkle Ecken per `vignette` (cos⁴ auf Pepegas Verlauf abgestimmt). Gilt fürs ganze PMV (`output.look`). „Helligkeit angleichen“ fehlt noch |
| Live-Effekte im Beat (Zoom-Puls jeder Beat/2./Takt mit Stärke, Shake, Stutter, Strobe), auf Drops (RGB-Split, Glitch, Tunnel, Negativ, Echo, Text) und Farbrausch | gleich, aber **deterministisch** ([fx/timeline.ts](../src/fx/timeline.ts)): Pepegas `onBeat`-Regeln auf `analyzeBeats` (Energie pro Beat, Drops); was dort `Math.random()` ist (Wort und Takt des Texts, Shake, Glitch-Streifen), kommt aus Hashes von Beat- und Frame-Nummer. Farbrausch integriert die Drehgeschwindigkeit (keine Sprünge). Stutter ist ein Schnitt im Clip (`withStutters`: zweiter Teil beginnt früher in der Quelle) – die Vorschau lädt ihn in einem zweiten Player vor, der Render bekommt ein Teil mehr. `effectFrame()` sagt, was ein Frame zeigt: der Compositor zeichnet es, der Render-Plan schickt dieselben Werte pro Teil (siehe Render-Pipeline). Text in der Schrift Anton (OFL, im Plugin), Größe vom Editor gemessen. Echo ohne Rückkopplung: zwei vergrößerte Geister der Vorframes |
| Split-Screens: Layouts Vollbild, Kaleidoskop, 2er, 3er gespiegelt, 3er, 4er; nebeneinander/übereinander; Clip-Form pro Layout | gleich ([generator/layouts.ts](../src/generator/layouts.ts)): `levelFor` (ruhig 1 … Drop 4), `pickLayout` (nie dasselbe wieder, sonst das nächstbeste; ab und zu ein 4er), Wechsel auf Drops sofort, sonst am Phrasenanfang bei geänderter Stimmung bzw. in lauten Teilen zu 60 %, spätestens einen Takt nach 6 Takten; nach einem Drop nach einem Takt. Zufall aus dem Seed statt `Math.random()`. Ein Wechsel ist ein Schnitt für alle Felder (`planCuts` bekommt ihn als Pflichtschnitt, das Zählen beginnt dort neu); danach schneiden die Felder reihum (`layoutSlots`; kürzester Clip pro Feld wie dort, beim längsten wird das Feld mit dem ältesten Clip geschnitten statt des ersten). Clips, deren Form zum Feld passt, kommen zuerst (`|log(Clip-Form / Feld-Form)|` wie `takeMedia`), nie dieselbe Szene in zwei Feldern zugleich. Gesperrte oder ausgeblendete Spuren über V1 begrenzen die Felder (Layouts mit mehr Feldern fallen weg), ihre alten Split-Screens bleiben stehen. Das Ergebnis sind Spuren V1, V2 … plus Bereiche – jedes Feld bleibt einzeln editierbar. Effekte *Blitz* (Layout-Wechsel 0,35 weiß / Drop 0,9 rosa, Feld-Schnitt in lauten Teilen 0,15 + 0,3·Energie) und *leuchtende Trennlinien* (0,9·e^(−7 s) nach jedem Beat). Nicht übernommen: Enthüllungs-Intro und scrollende Seiten (live-Effekte) |
| Best Moments (Haut/Kontrast), Smart Crop, Match Cuts | **nicht übernommen** |

### Musik und Schnittplanung

`planSequence` liefert für die Diagrammvorschau und die Generierung dieselben Beat-, Schnitt- und Layoutdaten. Das Diagramm zählt Abschnitte der Hauptspur vor dem Einpassen von Material und behaltenen Clips. Die Wellenform markiert Drops des gesamten Songs. Für einen gewählten Teilbereich ermittelt der Generator die relative Energie dieses Bereichs neu.

Die Energie ergibt sich aus der quadratischen Mittelung der Pegelspitzen. Perzentile und eine Mindestspreizung dämpfen zufällige Schwankungen stark komprimierter Musik. Ein Drop erfordert einen deutlichen Anstieg gegenüber dem vorigen Takt und anhaltend hohe Energie. Die Sperrfrist beträgt vier Takte. Für die automatische Schnittlänge bewertet `autoStarts` mehrere mögliche Endpunkte pro Beat. Ein kurzer Rest am Ende und übersprungene Drops kosten Punkte. Layoutwechsel bilden feste Grenzen. Der letzte Tag-Abschnitt gilt nach einem Drop für zwei Takte des eingestellten Taktmaßes.

### Bewegungsanalyse

FFmpeg dekodiert mit `gray_frames` kleine Graustufenbilder mit 64 Pixeln an der langen Seite. [motionAnalysis.ts](../src/ui/generator/motionAnalysis.ts) speichert die Messwerte im Browser. Bei fehlenden oder beschädigten Vorschauen kann der Generator ohne Messwerte weiterarbeiten. Auf Wunsch prüft er bis zu vier Ausschnitte je Szene und 64 insgesamt. Die Proben dauern höchstens eine Sekunde, liegen in zulässigen Bereichen und verteilen sich zuerst auf verschiedene Szenen.

* **Bewegung passend zur Musik wählen** verwendet den kamerakompensierten Blockvergleich `actionMotion` und relative Geschwindigkeiten aus den erlaubten Bereichen. Der Vergleich bevorzugt gut erkennbare Bilder und berücksichtigt die beobachtete Bewegung im gesamten Ausschnitt. Bei Drops zählt der Einstieg stärker. Eine eigene Folge aus dem Seed entscheidet bei ähnlich guten Stellen. Die Varianz bezieht sich auf den tatsächlich genutzten Bereich.
* **Bewegung auf den Beat** untersucht bis zu zwei Sekunden ab dem gewählten Start bei 30 fps. `rhythmOf` bestimmt die Bewegungsperiode und eine Bewegungswende. `beatFit` erlaubt bei verlässlichem Rhythmus eine Tempoänderung um höchstens 12 %. Die Verschiebung auf eine Wende ist nur innerhalb der Quelle und des gewählten Bereichs zulässig. Explizite Anfangs- und Fortsetzungspositionen sowie Marker bleiben beim Abgleich stehen. `sourceWindows` gilt nur für die Generierung, auch wenn der Nutzer keine Schnipsel in „Meine Clips“ übernimmt.

### Effektakzente

Mit `effects.musical` priorisiert [timeline.ts](../src/fx/timeline.ts) Akzente an Drops, Phrasen, Energieanstiegen und Schnitten. Der Mindestabstand der Vordergrundeffekte beträgt 1,5 Beats und mindestens 0,3 Sekunden. Konkurrierende Effekte wechseln sich ab. Ein Bildblitz oder eine Weiß- bzw. Schwarzblende reserviert seine Zeit. Zoom, Farbverlauf und Trennlinien bleiben davon unabhängig. Vorschau, Schnellaufnahme, Batch und FFmpeg nutzen dieselbe Effektplanung. Ohne das Feld bleibt die frühere Pegel- und Drop-Berechnung für bestehende Projekte aktiv.

## 5. Datenmodell (`*.pmv.json`)

Schema: [schema/pmv-project.schema.json](../schema/pmv-project.schema.json) · Typen: [src/model/project.ts](../src/model/project.ts)

```jsonc
{
  "schemaVersion": 1,
  "id": "pmv_3f9c1a2b4d5e",
  "name": "Summer PMV",
  "output":   { "width": 1920, "height": 1080, "fps": 30, "fit": "cover",
                "videoCodec": "libx264", "crf": 18, "preset": "medium", "audioBitrate": "320k" },
  "audio":    { "name": "track.mp3", "path": "/music/track.mp3",            // Server-Pfad → Render
                "url": "/plugin/pmv-creator/assets/media/track.mp3",         // Browser → Waveform
                "duration": 213.4, "sourceIn": 0, "start": 0, "gainDb": 0, "fadeIn": 0, "fadeOut": 2 },
  "beatGrid": { "bpm": 128, "offset": 0.118, "beatsPerBar": 4 },
  "clipVolume": 0,                                                          // Clip-Ton neuer Clips (0 = nur Musik)
  "sources":  { "1234": { "sceneId": "1234", "fileId": "88", "path": "/media/a.mp4", "title": "…",
                          "duration": 1520.2, "fps": 29.97, "width": 1920, "height": 1080,
                          "hasAudio": true, "videoCodec": "h264" } },
  "bin":        [ { "id": "snip_…", "sceneId": "1234", "markerId": "551", "in": 312.0, "out": 320.0,
                    "label": "Kiss", "tags": ["Kiss"] } ],
  "exclusions": [ { "id": "excl_…", "sceneId": "1234", "markerId": null, "in": 0, "out": 45 } ],
  "tracks": [
    { "id": "trk_…", "name": "V1", "muted": false, "locked": false, "clips": [
      { "id": "clip_…", "sceneId": "1234", "snippetId": "snip_…", "markerId": "551",
        "start": 15.0, "duration": 0.9375, "sourceIn": 312.0, "speed": 1.25, "volume": 0,
        "transitionIn": { "type": "fade", "duration": 0.2 }, "fit": null, "label": "Kiss",
        "pinned": true } ] }                                                   // optional: 📌 behalten
  ],
  "markers": [ { "id": "mrk_…", "time": 30.0, "label": "Drop" } ],
  "effects": { "zoom": true, "pulseOn": "beat", "pulseAmount": 1, "flash": true, "lines": true, "words": "", … },  // Beat-/Drop-Effekte
  "layouts": [ { "id": "lay_…", "start": 16.0, "duration": 8.0, "kind": "tri", "dir": "cols" } ],  // Split-Screens
  "pictures": [ { "id": "pic_…", "start": 4, "duration": 2, "kind": "overlay", "images": ["17"], "step": 2, "opacity": 0.35, "fit": "auto" } ],
  "images": { "17": { "imageId": "17", "path": "/media/image.png", "title": "Bild", "width": 1080, "height": 1920 } },
  "generator": { "settings": { "seed": 3, "clips": { … }, … }, "from": 0, "to": 213.4 },  // optional: letzter Lauf
  "cutTemplate": { "sceneId": "23", "title": "Other PMV", "duration": 90, "cuts": [0.53, 1.0, …],   // optional: Schnitte
                   "flashes": [14.97], "music": "Other PMV.m4a" }                                 // eines anderen PMV
}
```

Designentscheidungen:
* **Sekunden als Float, Quantisierung erst beim Export.** Gerundet werden absolute Positionen (`round(t·fps)`), nie Dauern. Dadurch akkumuliert kein Rundungsfehler über ein ganzes Lied.
* **Die Dauer auf der Timeline ist führend, der Out-Point wird abgeleitet** (`sourceIn + duration · speed`). Beat-Sync entsteht aus der Slot-Länge, Speed-Änderungen gefährden ihn nicht.
* `sources` ist ein Snapshot der Dateien (Pfad, Dauer, fps, Audio). Das Projekt bleibt damit ohne Stash renderbar, und es landen **keine Stream-URLs oder API-Keys** in der Datei.
* `transitionIn` gehört zum Clip und ist zentriert auf den Schnitt. Er nutzt Handles (Material vor bzw. nach dem sichtbaren Bereich) und wird automatisch gekürzt, wenn keine vorhanden sind.

## 6. Timeline-State-Verwaltung

[src/state/reducer.ts](../src/state/reducer.ts) · [src/timeline/ops.ts](../src/timeline/ops.ts)

* **Typisierte, serialisierbare `EditAction`s** (`clip/move`, `clip/trim`, `clip/slip`, `clip/speed`, `clip/replace`, `bin/add`, `arrange/auto`, …). Jede bildet 1:1 auf eine **reine Funktion** `(Projekt) → Projekt` ab. Ist eine Aktion nicht möglich (gesperrte Spur, kein Platz), kommt *dieselbe Referenz* zurück, und es entsteht kein History-Eintrag.
* **Undo/Redo** über Snapshots mit Structural Sharing (200 Schritte). Schnelle Feldeingaben (gleiche Aktion, gleicher Clip, < 1 s) werden zu einem Schritt zusammengefasst.
* **WYSIWYG-Drag**: Während des Ziehens entsteht nur eine *pending* Aktion. Die Timeline rendert `applyEdit(projekt, pending)`, Ripple- und Clamp-Effekte sind also exakt sichtbar. Beim Loslassen wird genau diese Aktion dispatcht, eine Geste ergibt einen Undo-Schritt.
* **Invarianten pro Spur**: sortiert, keine Überlappung, Dauer ≥ 1 Frame, Quell-Grenzen eingehalten.
* **Flatten** ([src/timeline/flatten.ts](../src/timeline/flatten.ts)): Mehrspur-Timeline → lückenlose, frame-genaue Segmentliste (die oberste Spur gewinnt, Lücken werden schwarz). In einem Split-Screen trägt ein Segment pro Feld-Gruppe den Clip, den sie gerade zeigt (dasselbe Objekt, solange er läuft); es endet, wo irgendein Feld schneidet. Preview, EDL und Render-Plan nutzen *dieselbe* Funktion und stimmen deshalb Frame für Frame überein (die EDL kennt keine Split-Screens: dort steht das erste Feld mit einem Kommentar).
* Transport/Playhead liegt außerhalb des React-States, das ergibt 60 fps ohne Re-Render. Autosave erfolgt gedrosselt über das Backend, mit `localStorage` als Fallback.

## 7. Übergabe an den Render-Prozess

### 7.1 Render-Plan (Frontend)
[src/export/renderPlan.ts](../src/export/renderPlan.ts) legt **alle** Timing-Entscheidungen fest und liefert eine flache Liste frame-genauer Teile:

```ts
type RenderPiece =
  | { kind: "clip";  frames; src: { path, in, speed, volume, hasAudio, fit } }
  | { kind: "black"; frames }
  | { kind: "xfade"; frames; transition; a: Src | null; b: Src | null }    // null = Schwarz
  | { kind: "layout"; frames; groups: Array<Src | null>;                     // Split-Screen: ein Clip pro Feld-Gruppe
      fields: { rect: [x, y, w, h], group, fx, fy, fit }[]; dividers: [x, y, w, h][] };
```
Die Summe aller `frames` ist exakt `totalFrames`, das ist getestet.

Jeder Teil kann zusätzlich `pics` tragen: Bildpfad und Stash-URL, Bild-ID, Art, Einpassung, Deckkraft und lokale Frame-Grenzen für Bild und Gesamtblock. Mehr als zwölf verschiedene Bildeingänge teilen ein Teil weiter; Übergänge bleiben zusammen. Overlay-Zeiten laufen über Teilgrenzen unverändert weiter. Fehlende Bildpfade erzeugen eine Warnung.

Die Zeichenreihenfolge lautet: Clips/Felder und deren Zoom/Farbrausch → Bild-Overlay → Bild-Blitz → Farb-Look → Trennlinien (außer während eines Bild-Blitzes) → übrige Effekte. Bilder pulsieren nicht und erhalten keinen Farbrausch. FFmpeg liest Einzelbilder ohne `-loop` und verlängert sie mit `tpad`; das funktioniert auch über HTTP beim PC-Helper. Die Overlay-Alphaformel wird framegenau mit `geq` berechnet, weil zwei `fade`-Filter 0,15 s bei 30 fps auf ganze Frames runden und damit vom Canvas abweichen würden. EDL und OTIO lassen Bild-Blöcke aus.

### 7.2 FFmpeg-Pipeline (Backend)
1. **Pro Teil ein FFmpeg-Aufruf mit eigenem Filtergraph** → einheitliche Zwischendatei (H.264 + PCM, MOV mit exakter Timescale):
   ```
   ffmpeg -ss 1.4 -t 1.97 -i /media/scene-12.mp4 -filter_complex
     "[0:v:0]setpts=(PTS-STARTPTS)/1.0,fps=30,scale=640:360:force_original_aspect_ratio=increase,crop=640:360,
      setsar=1,format=yuv420p,tpad=stop_mode=clone:stop_duration=0.97,trim=end_frame=29,setpts=PTS-STARTPTS[v];
      [0:a:0]asetpts=PTS-STARTPTS,aresample=48000,…,volume=0.7,apad,atrim=0:0.966667[a]"
     -map [v] -map [a] -c:v libx264 … -frames:v 29 -video_track_timescale 90000 -f mov pieces/0001.mov
   ```
   Übergänge sind ein Teil mit zwei Eingängen: `[va][vb]xfade=transition=fade:duration=D:offset=0`. Speed läuft über `setpts` bzw. eine `atempo`-Kette, `-frames:v` und `tpad` garantieren die exakte Frame-Zahl, auch wenn die Quelle zu früh endet. Ein Farb-Look (`plan.grade`, vom Editor als Zahlen berechnet) hängt an jedes Teil außer Schwarz `format=gbrap,colorchannelmixer=…,blend=softlight…,vignette…` an; er gehört zum Cache-Schlüssel des Teils (ohne Look bleibt der Schlüssel wie vorher). Effekte stehen im Teil selbst (`piece.fx`, vom Editor pro Frame berechnet): Zoom-Puls und Wackeln über `zoompan` (Zoom pro Frame als Baum aus Geradenstücken, Versatz aus dem Hash), Farbrausch über `hue` – beides vor dem Look; danach in RGB Echo (`split`/`tpad`/`mix`, Gewichte per `sendcmd`), Tunnel (drei skalierte Kopien mit Rand, `fade` auf Alpha), Glitch (`crop`/`overlay` mit Hash-Ausdrücken, `blend=screen`), RGB-Split (`rgbashift` per `sendcmd`), Negativ (`negate`), Stroboskop (`lutrgb`) und Text (eigene Ebene: `drawtext` → `zoompan`-Punch → `perspective`-Schräge → `rotate` → `fade`, `overlay`). Ein Teil mit Effekten ist höchstens 1800 Frames lang; längere Graphen gehen in eine Datei – ab FFmpeg 7 per `-/filter_complex <datei>`, davor per `-filter_complex_script` (FFmpeg 8 kennt die alte Option nicht mehr; `graph_file_option` fragt `ffmpeg -version` einmal ab, das exportierte Windows-Skript prüft `libavutil` per findstr). Ein Split-Screen-Teil liest jeden Gruppen-Clip einmal, teilt ihn auf seine Felder (`split`), passt ihn pro Feld ein (Bildausschnitt, `hflip`/`vflip` gespiegelt, Zoom-Puls und Wackeln pro Feld per `zoompan`) und setzt die Felder mit `xstack` zusammen; der Ton der Gruppen wird gemischt. Die Trennlinien sind Farbebenen (dunkel, im Beat rosa per `geq`-Alpha); ein Blitz mischt das Bild pro Frame mit seiner Farbe (`colorchannelmixer` über die Alpha-Spalte, Werte per `sendcmd`). Die unscharfe Kopie hinter eingepassten Clips: `boxblur` mit einem 24stel der kurzen Seite, zweimal, um 15 % abgedunkelt – die Vorschau zeichnet sie gleich.
2. **Concat-Demuxer** (`ffconcat` mit exakten `duration`-Angaben) + Musik-Mix, Video per Stream-Copy:
   ```
   ffmpeg -f concat -safe 0 -i pieces.ffconcat -ss 0.5 -i /music/track.mp3 -filter_complex
     "[1:a:0]…,volume=-2dB,afade=t=in…,adelay=…,apad,atrim=0:19.5,afade=t=out…[music];
      [0:a:0]…[clips];[clips][music]amix=inputs=2:duration=first:normalize=0[aout]"
     -map 0:v:0 -map [aout] -c:v copy -bsf:v "setts=ts=round(TS/3000)*3000" -video_track_timescale 90000
     -c:a aac -movflags +faststart out.mp4
   ```
   `setts` rastet jeden Zeitstempel exakt auf das Frame-Raster ein. Der Concat-Demuxer addiert Offsets in µs, und das würde bei hunderten Segmenten driften. Ergebnis: strikt konstante Framerate, auch bei 29,97 fps.

Eigenschaften:
* **Inhaltsadressierter Segment-Cache**: Der SHA-1 aus Teil und Ausgabeeinstellungen ist der Dateiname. Nach kleinen Edits werden nur geänderte Teile neu gerendert.
* **Parallel** (`parallelJobs`), mit Fortschritt an Stash (`\x01p\x02…`). Abbrechen beendet laufende FFmpeg-Prozesse.
* Danach optional ein Stash-Scan des Ausgabeordners, damit das PMV als Szene erscheint. Das Ergebnis meldet `scanned`; ein PC-Render in einen zugeordneten Ordner (`Y:\PMVs` = `/data/PMVs`) wird über die umgekehrte Zuordnung (`unmap_path`, Ergebnis `stashFile`) ebenfalls gescannt.
* **🏷 Beschriften** ([labels.ts](../src/ui/labels.ts)): Der Scan läuft erst nach dem Render-Task (Stashs Job-Warteschlange arbeitet nacheinander), deshalb beschriftet der Browser. Er sucht die Szene per exaktem Pfad (`EQUALS`; `INCLUDES` zerlegt den Wert in Wörter) und setzt Projektname als Titel, eine kurze Beschreibung, alle Performer der Quellszenen, die Tags, die mindestens ein Viertel davon teilen (mindestens zwei Szenen), und den Tag `PMV Creator`. Vorhandene Werte bleiben. Offene Aufträge liegen im `localStorage` und werden beim nächsten Editor-Start nachgeholt.
* Sicherheit: Projekt- und Upload-IDs werden per Regex geprüft (keine Pfad-Traversal). Übergangsnamen kommen aus einer Whitelist, Pfade werden nur als Argumente übergeben, nie über eine Shell oder den Filtergraph.

### 7.3 Alternative Übergaben
| Format | Inhalt | Zielgruppe |
|---|---|---|
| **OTIO** (`.otio`) | Echte Spurstruktur V1…Vn + Musik, Gaps, `LinearTimeWarp` für Speed, `SMPTE_Dissolve`, Timeline-Marker | DaVinci Resolve (Import Timeline), Premiere/Avid über OTIO-Adapter |
| **EDL** (CMX3600) | Geflachte Sequenz, `M2` für Speed, `D nnn` für Dissolves, `* SOURCE FILE` für das Relinking, Musik als `AA`-Event | Jedes NLE |
| **FFmpeg-Skript** (bash/cmd) | Exakt die Befehle des Renderers, eigenständig lauffähig | Rendern auf anderer Maschine |
| **Render-Plan** (JSON) | Plan für `python pmv_backend.py render plan.json` | CLI / Automatisierung |

## 8. Determinismus – was garantiert ist
* Gleiches Projekt und gleiche Quelldateien ergeben denselben Render-Plan und damit dieselben FFmpeg-Befehle.
* Absolute Positionen werden quantisiert, ohne Drift. Die Frame-Summe wird im Backend vor dem Render geprüft.
* Kein `Math.random()` in der Pipeline. Auto-Arrange „gemischt“ und Stashs `random_<seed>`-Sortierung nutzen Seeds. Einzige Ausnahme ist 🎲 *Anderer Clip* als bewusste Handaktion: Sein Ergebnis steht danach wie jede Bearbeitung im Projekt, der Render bleibt deterministisch.
* Preview, EDL, OTIO und Render teilen sich `flattenTimeline` und `resolveTransitions`.

## 9. Grenzen & Ausbaustufen
* **Preview** zeichnet Übergänge, Look und Effekte über den Canvas-Compositor wie die Schnellaufnahme. Das Timing bleibt eine Annäherung: Transcode-Streams (nicht browserfähige Codecs) können beim Spulen neu starten. Über eine langsame Verbindung (große `moov`-Indizes) kann bei sehr kurzen Clips das letzte Bild stehen bleiben, bis der nächste Clip geladen ist. 0.9.8 behebt die dokumentierten Stillstände durch belegte Browser-Verbindungen; das ist von verbleibender Ladezeit zu unterscheiden. Ein Proxy-Render (Backend-Op, niedrige Auflösung, All-Intra) bleibt eine mögliche Ausbaustufe.
* Keine Clip-Effekte (Reverse, Freeze, Ken-Burns) – Look und Beat-/Drop-Effekte gelten fürs ganze PMV –, keine Mehrfachauswahl, kein Ducking von Clip-Ton gegen Musik.
* EDL ist einspurig, nicht-dissolve-Übergänge stehen nur als Kommentar. Strikte CMX-Leser erlauben maximal 999 Events.
* Abbrechen eines Renders: Stash beendet den Python-Prozess. Bereits laufende Segment-FFmpegs laufen ggf. noch zu Ende (Sekunden).
* Ideen ohne Termin-/Releasezusage: „An PMV Creator senden“ aus der **klassischen** Stash-Szenenliste (Stash UI hat Szenenmenü und Mehrfachauswahl bereits), Beat-Erkennung im Web-Worker, Stream-Copy-Modus auf Keyframes (ohne Re-Encode), FCPXML-Export. Mehrfachauswahl/relative Lautstärke und automatisches Ducking sind mögliche Produktentscheidungen, keine unerledigten Zusagen aus 0.9.7. Hohe Summenpegel mehrerer Clips plus Musik können übersteuern; Pegelanzeige/Limiter wären eine gesonderte Erweiterung.
