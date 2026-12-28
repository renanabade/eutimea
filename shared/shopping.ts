// shared/shopping.ts — motor puro da LISTA DE COMPRAS (type `shopping`).
//
// Uma lista útil no mercado: cada item tem nome (title, DADO), preço e quantidade (payload).
// Decisões travadas com o autor (2026-07-06): a lista é PERSISTENTE (não reseta por data);
// marcar um item é "no carrinho" (peguei), estado que vive no completion_log com granularidade
// `identity` (CONTRACTS §3) — a chave é estável por item, então nunca vaza nem reseta de um dia
// pro outro. "Limpar" é ação explícita do usuário (você preenche e apaga no final).
//
// Aqui mora só a MATEMÁTICA (leitura segura do payload + somas), pura e testável. A formatação
// em dinheiro (Intl.NumberFormat, locale) é do cliente — src/lib/money.ts.

import type { SourceItem } from "./types";

/** Moeda padrão da soma. TROCA AQUI se um dia houver seleção de moeda (não há UI disso agora). */
export const SHOPPING_DEFAULT_CURRENCY = "BRL";

/** Preço unitário do item (payload.preco), com piso seguro — payload malformado nunca quebra a soma. */
export function shoppingPreco(item: SourceItem): number {
  const p = Number(item.payload?.preco);
  return Number.isFinite(p) && p >= 0 ? p : 0;
}

/** Quantidade do item (payload.qtde), inteiro ≥ 1 com piso seguro. */
export function shoppingQtde(item: SourceItem): number {
  const q = Math.floor(Number(item.payload?.qtde));
  return Number.isFinite(q) && q >= 1 ? q : 1;
}

/** Subtotal de UMA linha: preço × quantidade. */
export function shoppingLineTotal(item: SourceItem): number {
  return shoppingPreco(item) * shoppingQtde(item);
}

/** Soma de todos os itens dados (já filtrados de ocultos pelo chamador, se quiser). */
export function shoppingTotal(items: SourceItem[]): number {
  return items.reduce((acc, it) => acc + shoppingLineTotal(it), 0);
}

/** Soma só dos itens que satisfazem o predicado (ex.: os que já estão "no carrinho"). */
export function shoppingTotalWhere(items: SourceItem[], keep: (item: SourceItem) => boolean): number {
  return items.reduce((acc, it) => (keep(it) ? acc + shoppingLineTotal(it) : acc), 0);
}
