// Routine tab: the Weekly Rhythm on top, the other routines below. The Weekly Rhythm is the anchor of the product and has a fixed place in both navigations. /rhythm opens the
// source of the current scenario (or the first one, at sign-up); the item is also active on that source's page.
import { useLocation } from "@tanstack/react-router";
import { useSources } from "@/lib/sources";
import { useActiveScenario } from "@/lib/scenarios";
import { ROUTINE_TYPES } from "@shared/routinePause";

export function useRhythmNavActive(): boolean {
  const pathname = useLocation({ select: (location) => location.pathname });
  const scenario = useActiveScenario();
  const sources = useSources().data;
  const rhythmId = sources?.find(
    (source) =>
      source.type === "rhythm" &&
      !source.hidden &&
      source.shared_role !== "member" &&
      (source.scenario_id ?? null) === (scenario ?? null),
  )?.id;
  const openId = pathname.startsWith("/source/") ? pathname.slice("/source/".length) : null;
  const open = openId ? sources?.find((source) => source.id === openId) : undefined;
  if (open && ROUTINE_TYPES.includes(open.type)) return true;
  return pathname === "/rhythm" || (!!rhythmId && pathname === `/source/${rhythmId}`);
}
