// src/features/workout/useConcludeSession.ts: SINGLE workout CONCLUSION. The workout page and the Today card
// conclude through here: the session check goes through the common completion operation and, on the first
// conclusion of the day, the executed plan is saved (shared/workout.ts · SHEET_FLAG). Unchecking does not delete
// the snapshot: what was done that day stays recorded if the person concludes again.
import { sourceKey } from "@shared/keys";
import { encodeExecutedEntry, executedSheet, loadKey, SHEET_FLAG, type WorkoutEntry } from "@shared/workout";
import { useItemFlags, useSetFlag, useToggleCompletion } from "@/lib/completion";

export function useConcludeSession(sourceId: string) {
  const toggle = useToggleCompletion("");
  const flags = useItemFlags(sourceId);
  const setFlag = useSetFlag(sourceId);
  const conclude = (sessionId: string, entries: WorkoutEntry[], occ: string, done: boolean) => {
    toggle.mutate({ source_key: sourceKey(sourceId, occ, sessionId), done });
    if (!done || executedSheet(sourceId, occ, sessionId, flags.data)) return;
    entries.forEach((entry, order) => {
      setFlag.mutate({
        source_key: loadKey(sourceId, occ, sessionId, entry.id),
        flag: SHEET_FLAG,
        value: encodeExecutedEntry(entry, order),
      });
    });
  };
  return { conclude, pending: toggle.isPending };
}
