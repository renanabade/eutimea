// src/lib/todayPins.ts — quais fontes a pessoa FIXOU no topo do SEU Hoje (N27).
//
// Irmã do "No Hoje" (0013): é PREFERÊNCIA DE INTERFACE por conta, não dado do usuário — decide só
// a ORDEM de espelho no Hoje, nunca conclusão nem placar. Fixar mantém as fontes importantes antes
// da ordem manual do masonry.
//
// Onde mora: o "No Hoje" grava em `user_source_prefs` no worker (sincroniza entre aparelhos). Este
// pacote (frente de design, sem worker) guarda o pin LOCAL por conta — `eut:today_pins:<uid>`. A
// máquina do armazenamento mora em ./accountIdSet.ts, dividida com os cards recolhidos do Hoje.
// PENDÊNCIA registrada: promover pra `user_source_prefs.pin_today` (aditivo, espelhando
// hide_today) quando a frente do worker abrir — aí sincroniza entre dispositivos como o No Hoje.

import { createAccountIdSet } from "./accountIdSet";

const store = createAccountIdSet("today_pins");

/** Pins do Hoje da conta atual (Set reativo) + gestos. */
export function useTodayPins() {
  const { pinnedIds, has, toggle } = store.useSet();
  return { pinnedIds, isPinned: has, toggle };
}
