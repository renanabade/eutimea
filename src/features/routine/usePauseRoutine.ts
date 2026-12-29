// Pausing and resuming a routine. Studies only accepts narrow config mutations; Home and Workout save their config.
import type { RoutinePause } from "@shared/routinePause";
import { withoutPause } from "@shared/routinePause";
import { useMutatePlannerConfig, useUpdateSource, type SourceWithItems } from "@/lib/sources";

export function usePauseRoutine(source: SourceWithItems) {
  const planner = useMutatePlannerConfig(source.id);
  const update = useUpdateSource();
  const setPause = async (pause: RoutinePause | null) => {
    if (source.type === "planner") await planner.mutateAsync({ op: "set_pause", pause });
    else {
      const config = withoutPause(source).config;
      await update.mutateAsync({ id: source.id, config: pause ? { ...config, pause } : config });
    }
  };
  return {
    setPause,
    pending: planner.isPending || update.isPending,
    failed: planner.isError || update.isError,
  };
}
