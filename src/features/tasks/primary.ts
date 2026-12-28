// src/features/tasks/primary.ts — QUEM É "o quadro" quando ninguém diz qual.
//
// A fonte `tasks` é POR ROTINA: `GLOBAL_SCENARIO_TYPES` (shared/types.ts) tem só calendar e note,
// e o singleton de criação no worker casa por cenário ("... AND scenario_id IS ?3", sources.ts).
// Quem tem duas rotinas tem dois quadros — de propósito.
//
// O Hoje sempre respeitou isso (TodayPage filtra por `inScenario`), mas três leitores procuravam
// a fonte só por `type === "tasks"` e ficavam com a PRIMEIRA da lista (que vem ORDER BY position,
// na prática o quadro da Rotina 1). Resultado: numa rotina que não fosse a base, a pessoa criava
// tarefa pelo Hoje — que grava no quadro da rotina ativa — e o "Ver o quadro" abria outro quadro,
// sem a tarefa. Nada se perdia; sumia da vista, calado (relato de usuário, 2026-08-05).
//
// Os três eram TasksPage (a aba /tasks), AreasPage (o portal "A fazer") e SourceLinks (que cria a
// seção "de bandeja" ao vincular uma fonte às Tarefas — esse escrevia no quadro errado). Agora a
// regra mora aqui, uma vez: o mesmo predicado que o /tasks usa pra achar-ou-criar.

import { matchScenario } from "@/lib/scenarios";
import type { Source } from "@shared/types";

/** A fonte `tasks` primária da rotina ATIVA: minha (não compartilhada), visível e desta rotina.
 *  `null` quando esta rotina ainda não tem quadro — é o sinal pro /tasks criar o dela. */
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
