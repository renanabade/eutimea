// Saves a habit to the Weekly Rhythm, creating the Rhythm if the account does not have one yet. Used by the Rhythm
// screen and by the first habit in Today: the same write path in both places.
import { useTranslation } from "react-i18next";
import { useAddItem, useCreateSource, useSources } from "@/lib/sources";
import { useActiveScenario } from "@/lib/scenarios";
import type { ActivityDraft } from "./rhythmActivitySubmission";

export function useRhythmHabitSave() {
  const { t } = useTranslation();
  const sources = useSources();
  const scenario = useActiveScenario();
  const create = useCreateSource();
  const add = useAddItem("");
  const existing = sources.data?.find(
    (s) =>
      s.type === "rhythm" && !s.hidden && s.shared_role !== "member" && (s.scenario_id ?? null) === (scenario ?? null),
  );
  const save = async (draft: ActivityDraft) => {
    const source =
      existing ??
      (
        await create.mutateAsync({
          type: "rhythm",
          title: t("source.type.rhythm"),
          config: { occurrence_granularity: "week" },
          category_ids: [],
          request_id: draft.sourceRequest,
        })
      ).source;
    const receipt = await add.mutateAsync({
      targetSourceId: source.id,
      request_id: draft.itemRequest,
      kind: "slot",
      title: draft.title,
      payload: {
        dow: draft.days,
        ...(draft.moment ? { moment: draft.moment } : {}),
        ...(draft.time ? { time: draft.time } : {}),
      },
    });
    return { receipt, sourceId: source.id };
  };
  return { sources, scenario, existing, save };
}
