// shared/retiredTools.ts — ferramentas que saíram da interface na reforma de 2026-11.
//
// O produto ficou com Hoje, Ritmo, Tarefas, Calendário, progressão, Áreas, Listas, Compras e Agora.
// Listas ficam porque as avulsas do dia vivem numa fonte `list`. A Grade (`timetable`) voltou em
// 2026-11-11, como camada do Calendário: repete toda semana sem depender de evento. A Nota
// (`note`) voltou no mesmo dia como cartão do Hoje: um lembrete fixo, não o Caderno. Estudos
// (`planner`) voltou em 2026-12-27, para organizar a faculdade no Hoje. Os tipos abaixo
// continuam no banco, no sync e nas migrations (schema aditivo, clientes offline antigos), mas
// nenhuma tela, widget ou notificação os mostra. Esta lista é a única fonte dessa regra.

import type { SourceType } from "./types";

export const RETIRED_SOURCE_TYPES: ReadonlySet<SourceType> = new Set<SourceType>(["cycle", "reading_list", "workout"]);

export function isRetiredSource(source: { type: SourceType | string }): boolean {
  return RETIRED_SOURCE_TYPES.has(source.type as SourceType);
}

/** Último dia para baixar o que ficou guardado no Assistente, no Financeiro e na Leitura. Treino, Casa
 *  e Caderno vão voltar (decisão de 2026-12-27): os dados deles não têm prazo e não se apagam. O aviso da reforma
 *  mostra esta data; apagar os dados depois dela é um passo separado, que só o dono decide rodar. */
export const RETIRED_DATA_EXPORT_UNTIL = "2027-02-28";
