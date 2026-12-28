// shared/limits.ts — limites sãos de criação (anti-estouro do banco / anti-loop-bug).
// Generosos para um organizador pessoal; baixos o bastante para impedir abuso ou bug em loop.
// Backlog do autor §1: "limites de criação de categoria, de itens dentro de algo etc."

export const LIMITS = {
  categories: 80, // áreas + subáreas por usuário
  sources: 200, // fontes por usuário
  itemsPerSource: 500, // itens dentro de uma fonte
  notePages: 500, // pastas + páginas do "Escrever" por usuário
  agendaEvents: 1000, // séries/eventos de calendário por usuário (recorrência não grava N linhas)
  calendarSubscriptionsFree: 3, // calendários assinados por link iCal sem premium (#75)
  calendarSubscriptionsPremium: 20, // com premium
  subscriptionEvents: 2000, // eventos por assinatura, fora dos agendaEvents próprios
  agendaExceptions: 4000, // exceções por usuário (~4 por evento no teto — "este dia" é raro)
  suggestionsPerDay: 30, // sugestões por usuário em 24h — teto anti-flood, generoso p/ uso real
  supportTicketsPerDay: 10, // chamados de suporte por conta em 24h
  supportRepliesPerDay: 30, // respostas em chamados por conta em 24h
  membersPerSource: 10, // convidados numa fonte compartilhada (casa/grupo/festa — não é rede social)
  liveInvitesPerUser: 50, // links de convite vivos que um usuário pode manter (anti-spam de link)
  scenarios: 12, // rotinas EXTRAS além da Rotina 1 (perfis de rotina — casa/viagem/etc.)
  financeSubscriptions: 200, // assinaturas recorrentes por conta — folgado pra uso real, teto anti-abuso
  financeBooks: 12, // "Financeiros" separados (Pessoal, Empresa, Viagem…) — mesmo espírito de `scenarios`
  financeAccounts: 40, // contas + cartões dentro de UM livro; ninguém tem 40, e 40 já é absurdo
  financeTransactions: 20000, // movimentações por conta — anos de uso real, teto anti-loop
} as const;

// Tamanho máximo do texto de uma sugestão (chars). Generoso pra um desabafo, curto o
// bastante pra barrar colar-um-livro / abuso do campo.
export const SUGGESTION_MAX_LENGTH = 2000;

export const SUPPORT_SUBJECT_MIN = 3;
export const SUPPORT_SUBJECT_MAX = 140;
export const SUPPORT_MESSAGE_MIN = 10;
export const SUPPORT_MESSAGE_MAX = 4000;

// Lista de compras: tetos sãos de preço e quantidade por item (anti-estouro/abuso do campo).
// Generosos pra qualquer compra real de mercado; baixos o bastante pra barrar valor absurdo.
export const SHOPPING_MAX_PRICE = 1_000_000; // por unidade, na moeda do usuário (BRL por padrão)
export const SHOPPING_MAX_QTY = 9999; // unidades de um mesmo item

export type LimitKind =
  | "categories"
  | "sources"
  | "items"
  | "notePages"
  | "agendaEvents"
  | "agendaExceptions"
  | "suggestions"
  | "supportTickets"
  | "members"
  | "invites";
