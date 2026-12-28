// src/features/workout/useConcludeSession.ts — CONCLUSÃO ÚNICA do treino. A página do treino e o
// card do Hoje concluem por aqui: a marca da sessão vai pela operação comum de conclusão e, na
// primeira conclusão do dia, a ficha executada é gravada (shared/workout.ts · SHEET_FLAG). Desmarcar
// não apaga a foto: o que foi feito naquele dia continua registrado se a pessoa concluir de novo.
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
