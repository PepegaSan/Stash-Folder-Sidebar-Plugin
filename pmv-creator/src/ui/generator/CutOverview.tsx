import React, { useMemo } from "react";
import { type GeneratorSettings, planSequence } from "../../generator/generate";
import { peaksEnergy } from "../../generator/rhythm";
import { t, tn } from "../../i18n";
import type { PmvProject } from "../../model/project";
import { formatTime } from "../../timeline/time";
import { useAudioAnalysis } from "../hooks";

type Props = { project: PmvProject; settings: GeneratorSettings; range: { from: number; to: number } };
const width = 900;

/** One SVG path per layer, at most one point per horizontal unit even for long sets. */
export function CutOverview({ project, settings, range }: Props) {
  const { audio, beatGrid } = project;
  const { analysis, error } = useAudioAnalysis(audio?.url);
  const { cut, style, seed } = settings;
  const needsTemplate = cut.mode === "template" && !project.cutTemplate;
  const preview = useMemo(() => {
    if (needsTemplate || range.to <= range.from) return null;
    const energy = audio && analysis ? peaksEnergy(analysis.peaks, analysis.peaksPerSecond, audio) : undefined;
    const plan = planSequence(project, settings, range, energy);
    const duration = plan.range.to - plan.range.from;
    if (duration <= 0) return null;
    const at = (time: number) => Math.min(width - 1, Math.max(0, Math.round(width * (time - plan.range.from) / duration)));
    const main = plan.slots.filter((s) => !s.group);
    const cuts = new Set(main.slice(1).map((s) => at(s.start)));
    const drops = plan.beats.filter((b) => b.drop);
    const levels = new Map<number, number>();
    for (const beat of plan.beats) {
      const x = at(beat.t);
      levels.set(x, Math.max(levels.get(x) ?? 0, Math.round(beat.e * 28)));
    }
    const area = [...levels].map(([x, h]) => `H${x}V${32 - h}`).join("");
    return {
      count: main.length, average: duration / Math.max(1, main.length), drops, duration,
      area: energy && area ? `M0 34${area}H${width}V34Z` : "",
      cuts: [...cuts].map((x) => `M${x} 23V36`).join(""),
      accents: drops.map((d) => `M${at(d.t)} 1V36`).join(""),
    };
  }, [project, analysis, range.from, range.to, cut, style.layouts, style.layoutShape, style.split, seed, needsTemplate]);

  if (needsTemplate) return <div className="pmv-li-meta">{t("Pick the PMV whose cuts to take over first")}</div>;
  if (!preview) return <div className="pmv-error">{t("No time left in this range.")}</div>;
  const pending = !!audio?.url && !analysis && !error;
  const summary = t("{count} planned sections · Ø {avg} s", { count: preview.count, avg: preview.average.toFixed(2) });
  return (
    <div className="pmv-cut-overview" title={t("Planned cuts on the main track. Kept clips and available material can change the final count.")}>
      <div className="pmv-row pmv-wrap">
        <strong>{beatGrid.bpm} BPM</strong>
        <span>{formatTime(preview.duration)}</span>
        <span className="pmv-spacer" />
        {pending ? <span>{t("Analysing music…")}</span> : <>
          {analysis && <span className="pmv-cut-energy">{t("Energy")}</span>}
          <span className="pmv-cut-count">{summary}</span>
          {analysis && <span className="pmv-cut-drops" title={preview.drops.map((b) => formatTime(b.t)).join(" · ")}>{tn(preview.drops.length, "{n} drops", "1 drop")}</span>}
        </>}
      </div>
      {!pending && <svg viewBox="0 0 900 36" preserveAspectRatio="none" aria-hidden="true">
        {preview.area && <path d={preview.area} fill="var(--pmv-wave)" opacity=".55" />}
        <path d={preview.cuts} stroke="currentColor" strokeWidth="1.25" />
        <path d={preview.accents} stroke="var(--pmv-warn)" strokeWidth="3" />
      </svg>}
      {error && <span className="pmv-error">{t("The song could not be analysed. Check the audio file.")}</span>}
    </div>
  );
}
