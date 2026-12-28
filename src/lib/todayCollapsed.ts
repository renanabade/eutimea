// src/lib/todayCollapsed.ts — quais cards do Hoje a pessoa RECOLHEU.
//
// Pedido de usuário (2026-08-05): "seria bom ter um dropdown opcional em HOJE nos cards, pra caso
// o usuário queira, só clicar pra ocultar um card concluído e liberar espaço, mas opcional, não
// automático". O "não automático" é a parte que manda:
//
//   • recolher é SEMPRE um gesto de quem usa. Nada some sozinho por estar feito — card que
//     evapora ao completar transforma "terminei" em recompensa
//     e tira da vista o que a pessoa ainda quer ver;
//   • o card recolhido continua ali, com o nome à vista e o gesto de reabrir do lado. Recolher
//     libera espaço; não esconde nem apaga;
//   • a oferta só aparece quando TUDO naquele card está feito. Recolher um card com coisa aberta
//     seria esconder o que ainda espera por você.
//
// Preferência de interface por conta, no localStorage (`eut:today_collapsed:<uid>`) — mesma
// máquina dos pins (./accountIdSet.ts), mesmo pacto de chave.

import { createAccountIdSet } from "./accountIdSet";

const store = createAccountIdSet("today_collapsed");

/** Cards recolhidos da conta atual (Set reativo) + o gesto de recolher/reabrir. */
export function useTodayCollapsed() {
  const { pinnedIds, has, toggle } = store.useSet();
  return { collapsedIds: pinnedIds, isCollapsed: has, toggle };
}
