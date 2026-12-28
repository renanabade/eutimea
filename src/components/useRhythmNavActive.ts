// O Ritmo semanal é a âncora do produto e tem lugar fixo nas duas navegações. /rhythm abre a fonte
// do cenário atual (ou o primeiro cadastro); o item fica ativo também na página dessa fonte.
import { useLocation } from "@tanstack/react-router";
import { useSources } from "@/lib/sources";
import { useActiveScenario } from "@/lib/scenarios";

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
  return pathname === "/rhythm" || (!!rhythmId && pathname === `/source/${rhythmId}`);
}
