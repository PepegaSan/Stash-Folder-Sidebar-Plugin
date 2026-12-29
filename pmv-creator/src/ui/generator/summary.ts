import { t, tn } from "../../i18n";
import type { RunOutcome } from "./run";

export function clipSummary({ clips, scenes }: RunOutcome["stats"]) {
  if (scenes === 1) return t("{clips} from one scene", { clips: tn(clips, "{n} clips", "1 clip") });
  return t("{clips} clips from {scenes} scenes", { clips, scenes });
}

export function motionSummary({ mapped, measuredScenes }: RunOutcome) {
  if (!measuredScenes) return "";
  if (!mapped) return t("No usable motion data. Selection used timing and variety.");
  if (measuredScenes === 1) return t("Motion data for 1 scene");
  return t("Motion data for {mapped} of {total} scenes", { mapped, total: measuredScenes });
}
