// shared/types.ts — formas de dado compartilhadas entre worker e client.
// Espelham migrations/0001_init.sql. Nomes FUNCIONAIS e NEUTROS (sem tema Dark Souls).

import type { OccurrenceGranularity } from "./occurrence";
import type { DateFormat, HourCycle } from "./region";

export type Locale = "pt" | "en" | "es" | "fr" | "it" | "de";
export type ColorMode = "light" | "dark" | "auto";
export type Plan = "free" | "contributor" | "paid";

/** sources.type — cada um é um motor que preserva um comportamento provado (ARCHITECTURE §5). */
export type SourceType =
  | "list"
  | "tasks"
  | "rhythm"
  | "cycle"
  | "planner"
  | "timetable"
  | "reading_list"
  | "calendar"
  | "picker"
  | "note"
  | "workout"
  | "shopping";

export interface User {
  id: string;
  display_name: string | null;
  avatar?: string | null;
  /** e-mail da identity 'password' — identidade primária na UI (Ajustes → Conta).
   *  NUNCA exposto entre membros de fonte compartilhada (lá vale só display_name). */
  email: string | null;
  /** confirmação de e-mail (double opt-in). false = pendente — Ajustes oferece reenviar. */
  email_verified: boolean;
  /** false em conta criada só com Google; evita oferecer ações que pedem uma senha inexistente. */
  has_password: boolean;
  locale: Locale;
  region: string | null;
  /** País de preço do Premium (#67); null até o primeiro /me. */
  price_country?: string | null;
  time_zone?: string | null;
  week_start: number | null;
  hour_cycle: HourCycle;
  date_format: DateFormat;
  theme: string;
  color_mode: ColorMode;
  plan: Plan;
  /** Papel operacional; mod nunca aparece na navegação comum. */
  role: "user" | "mod";
  is_demo: boolean;
  /** Rotina ATIVA (perfis de rotina). null = "Rotina 1" implícita (vê o que é NULL + o global). */
  active_scenario_id: string | null;
  /** Moeda de EXIBIÇÃO dos preços (ISO-4217, AJ1). null = 'BRL' legado. Só a máscara; o dado é número puro. */
  currency: string | null;
  /** Temas DESTRAVADOS por esta conta (N23 · resgate de temas). O paywall futuro lê daqui pra saber
   *  o que a pessoa já pode usar — quem adotou um tema antes da cobrança fica com ele pra sempre. */
  theme_claims: string[];
  /** Quando a conta nasceu (ISO do servidor). Quem decide "esta pessoa é nova" pergunta AQUI, nunca
   *  infere de ter conteúdo — chegar com fontes (convite, rotina adotada) não é ter passado por aqui. */
  created_at: string;
  /** Quando a conta concluiu (ou pulou) o onboarding. null = conta nova, ainda sem ele. Mora na
   *  conta: um navegador novo nunca repete a introdução para quem já passou por ela. */
  onboarded_at: string | null;
  /** Dicas de primeira visita já dispensadas nesta conta (chaves estáveis, ex.: "today"). */
  hints_seen: string[];
  /** Métricas funcionais próprias, enumeradas e sem conteúdo pessoal. */
  product_metrics_enabled: boolean;
  rhythm_progress_hidden: boolean;
  rhythm_celebrations_hidden: boolean;
  /** Não mostrar sequência, nível nem o dia aos amigos. */
  friends_hidden: boolean;
  /** Não receber por web push o cutucão de um amigo. */
  nudge_push_off: boolean;
}

/** Uma ROTINA (perfil de rotina) — "Casa", "Viagem". Trocar a rotina ativa troca a lente do Hoje. */
export interface Scenario {
  id: string;
  user_id: string;
  name: string; // dado do usuário — nunca i18n
  position: number;
}

/** Tipos GLOBAIS às rotinas (nunca carimbados com scenario_id → aparecem em toda rotina):
 *  calendar/note por decisão (datas absolutas / escrever não é rotina). Fontes COMPARTILHADAS
 *  também são globais (regra à parte, por source_members). Os demais tipos trocam com a rotina. */
export const GLOBAL_SCENARIO_TYPES: SourceType[] = ["calendar", "note", "timetable"];

export interface Category {
  id: string;
  user_id: string;
  parent_id: string | null; // null = topo; preenchido = "pasta"
  name: string; // dado do usuário — nunca i18n
  icon: string | null;
  color: string | null;
  position: number;
  hidden: boolean;
}

/** "Escrever": nó da árvore pasta→página (migrations/0004). folder agrupa; page tem `body`. */
export interface NotePage {
  id: string;
  user_id: string; // p/ um galho COMPARTILHADO comigo, é o DONO (não eu)
  parent_id: string | null; // null = raiz do workspace
  kind: "folder" | "page";
  title: string; // dado do usuário — nunca i18n
  body: string; // texto da página; vazio em folder
  position: number;
  updated_at: string;
  /** presente só em nó COMPARTILHADO (migrations/0012): 'owner' = meu, com convidados;
   *  'member' = de outra conta, sou convidado (edito conteúdo, não a estrutura do dono). */
  shared_role?: "owner" | "member";
  /** true no NÓ que foi diretamente compartilhado comigo (a raiz do galho que enxergo) —
   *  o cliente o mostra em "Compartilhado"; descendentes vêm juntos, sem a flag. */
  shared_root?: boolean;
  /** true na página que EU criei dentro de um galho de outra conta (migrations/0042). A linha é
   *  do dono (user_id é dele), mas quem escreveu fui eu — e é isso que me deixa apagá-la.
   *  Só aparece junto de shared_role='member'. */
  shared_mine?: boolean;
  /** Cifra em repouso (migrations/0019, CHECKLIST_CIFRA): campos PARALELOS ao claro — o worker só
   *  guarda e devolve, nunca decifra. `enc` é o flag que manda no leitor (nunca adivinhar pelo
   *  conteúdo): true → decifrar title_enc/body_enc; false → usar title/body direto. Opcionais
   *  porque o worker sempre manda os três juntos, mas nada no client deveria QUEBRAR se faltarem
   *  (ex.: um fixture de teste que não os conhece). */
  title_enc?: string | null;
  body_enc?: string | null;
  enc?: boolean;
}

/** Membro de um nó compartilhado do Caderno (rota GET /writing/:id/members). */
export interface NotePageMember {
  user_id: string;
  name: string | null; // display_name — NUNCA e-mail (privacidade entre membros)
  role: "owner" | "editor";
  me: boolean;
}

/** config_json desserializado. occurrence_granularity é o campo carga-pesada (CONTRACTS §3). */
export interface SourceConfig {
  occurrence_granularity?: OccurrenceGranularity;
  slots_per_day?: number;
  [k: string]: unknown;
}

/** Tipos que podem ser compartilhados entre contas. A camada de acesso é genérica
 *  (sourceAccess/source_members, §9-testada): o membro vê e marca (completion) e edita itens; as
 *  flags (reading "relendo", carga do treino) também são estado comum via sourceAccess (0010). Só o
 *  dono reconfigura a fonte. Os tipos POR-ITEM entram todos; falta calendar (agenda tem tabela
 *  própria, escopo a reescrever) e note (Caderno, precisa de source_id) — ondas seguintes. */
export const SHAREABLE_TYPES: SourceType[] = [
  "list",
  "shopping",
  "cycle",
  "planner",
  "timetable",
  "reading_list",
  "workout",
  "calendar",
  "tasks",
  "note",
];
// `note` (a fonte Caderno-de-uma-página) guarda o corpo em source_items → já passa por sourceAccess.
// (O /writing, tabela note_pages, é OUTRO recurso — nem é fonte, não entra aqui.)
// FORA por decisão de produto: `rhythm` e `picker` são singletons PESSOAIS tecidos no Hoje (o ritmo
// é o esqueleto do dia; o picker é o pool do Agora) — compartilhá-los poria dois ritmos/pools no Hoje.

export interface Source {
  archived_at?: string | null;
  id: string;
  user_id: string;
  type: SourceType;
  title: string; // dado do usuário — nunca i18n
  icon: string | null;
  color: string | null;
  config: SourceConfig;
  position: number;
  hidden: boolean;
  category_ids: string[]; // via source_categories (M:N)
  /** A Rotina a que a fonte pertence (perfis de rotina). null = "Rotina 1" implícita (a base). */
  scenario_id: string | null;
  /** presente só quando a fonte tem compartilhamento: 'owner' = minha e compartilhada;
   *  'member' = de outra conta, sou convidado (category_ids vem vazio pra mim). */
  shared_role?: "owner" | "member";
  /** quem compartilhou comigo (display_name, nunca e-mail) — só em shared_role='member'. */
  owner_name?: string | null;
  /** preferência MINHA (0013): true = esta fonte NÃO espelha no meu Hoje. Ausente = espelha. */
  hide_today?: boolean;
}

/** Membro de uma fonte compartilhada (rota GET /sources/:id/members). */
export interface SourceMember {
  user_id: string;
  name: string | null; // display_name — NUNCA e-mail (privacidade entre membros)
  role: "owner" | "editor";
  me: boolean;
}

export interface SourceItem {
  id: string;
  source_id: string;
  user_id: string; // o DONO da fonte (denormalizado p/ escopo/limites)
  kind: string | null;
  title: string; // dado do usuário — nunca i18n
  payload: Record<string, unknown>;
  position: number;
  hidden: boolean;
  /** quem criou o item; null = o dono. Numa fonte compartilhada, um item feito por membro
   *  grava o id do membro aqui (autoria) — user_id continua o dono. */
  created_by?: string | null;
  /** Responsável opcional numa fonte compartilhada. Ausência não implica o dono. */
  assignee_id?: string | null;
}

/** Sugestão do beta-tester (migrations/0006). `text` é DADO do usuário — verbatim, nunca i18n. */
export interface Suggestion {
  id: string;
  user_id: string;
  text: string;
  created_at: string;
}

/** Uma fatia riscável que o Today/NOW renderizam. A chave é a verdade; não há "done" local. */
export interface CompletionItem {
  source_key: string; // shared/keys.ts
  source_id: string;
  title: string;
  done: boolean;
}

/** Evento mestre da agenda (linha em agenda_events). Recorrência mora em recurrence (JSON). */
export interface AgendaEvent {
  id: string;
  user_id: string;
  source_id: string;
  series_id: string;
  title: string; // dado do usuário — verbatim
  location: string | null; // dado do usuário — verbatim, cifrado no servidor quando disponível
  task_source_id: string | null; // lista de tarefas ligada ao evento; estrutural, nunca conclusão paralela
  event_kind?: "event" | "birthday";
  birth_year?: number | null;
  assignee_id?: string | null;
  date: string; // 'YYYY-MM-DD' (início da série / data única)
  start_time: string | null; // 'HH:MM'
  end_time: string | null;
  /** Ausente = tempo de parede legado. Presente = hora ancorada neste fuso IANA. */
  time_zone?: string | null;
  all_day: boolean;
  tone: string | null;
  recurrence: Record<string, unknown> | null;
  /** Lembrete por e-mail: antecedência em dias (0 = no dia). null = sem lembrete, o normal.
   *  UM por evento, de propósito — ver shared/reminder.ts. */
  remind_days: 0 | 1 | 2 | null;
}

/** Uma ocorrência expandida em memória (CONTRACTS §7) — o que o calendário/Today renderizam. */
export interface AgendaOccurrence {
  event_id: string;
  series_id: string;
  source_id: string;
  date: string; // 'YYYY-MM-DD'
  /** Dia que a regra gerou, quando a ocorrência foi movida para `date`. A exceção mora nele. */
  original_date?: string;
  title: string;
  location: string | null;
  task_source_id: string | null;
  event_kind?: "event" | "birthday";
  birth_year?: number | null;
  assignee_id?: string | null;
  start_time: string | null;
  end_time: string | null;
  time_zone: string | null;
  /** Projeção no fuso de quem lê; chaves e edição continuam nos campos originais. */
  viewer_date?: string;
  viewer_start_time?: string | null;
  viewer_end_time?: string | null;
  all_day: boolean;
  tone: string | null;
  modified: boolean; // true se uma exceção 'modify' incide neste dia
  source_key: string; // chave de conclusão da ocorrência
  recurrence: Record<string, unknown> | null; // regra do mestre (p/ o dialog editar a série)
  /** lembrete do MESTRE (p/ o dialog): é propriedade da série, igual à recorrência. */
  remind_days: 0 | 1 | 2 | null;
}
