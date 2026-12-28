// src/features/tasks/primary.ts: WHO is "the board" when nobody says which.
//
// The `tasks` source is PER ROUTINE: `GLOBAL_SCENARIO_TYPES` (shared/types.ts) has only calendar and note, and the
// creation singleton in the worker matches by scenario ("... AND scenario_id IS ?3", sources.ts). Whoever has two
// routines has two boards, on purpose.
//
// Today always respected this (TodayPage filters by `inScenario`), but three readers looked for the source only by
// `type === "tasks"` and got the FIRST in the list (which comes ORDER BY position, in practice Routine 1's board).
// Result: in a routine other than the base, the person created a task from Today, which writes to the active
// routine's board, and "See the board" opened another board, without the task. Nothing was lost; it vanished from
// view, silently (user report, 2026-08-05).
//
// The three were TasksPage (the /tasks tab), AreasPage (the "To do" portal) and SourceLinks (which creates the
// "tray" section when linking a source to Tasks; that one wrote to the wrong board). Now the rule lives here, once:
// the same predicate /tasks uses to find or create.

import { matchScenario } from "@/lib/scenarios";
import type { Source } from "@shared/types";

/**
 * The primary `tasks` source of the ACTIVE routine: mine (not shared), visible and of this routine. `null` when
 * this routine has no board yet: that is the signal for /tasks to create its own.
 */
export function primaryTaskSource<T extends Source>(
  sources: readonly T[] | undefined,
  activeScenario: string | null,
): T | null {
  return (
    (sources ?? []).find(
      (s) => s.type === "tasks" && !s.hidden && s.shared_role !== "member" && matchScenario(s, activeScenario),
    ) ?? null
  );
}
