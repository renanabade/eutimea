// shared/schemas.ts — Zod para TODO body de API (ARCHITECTURE §3).
// Mutações são ESTREITAS (CONTRACTS §10): nada de "gravar o estado inteiro".

import { z } from "zod";
import { isoDateStr } from "./dateSchema";
import { patchSchema } from "./patchSchema";
import { currencySchema } from "./currency";
import { SUGGESTION_MAX_LENGTH, SHOPPING_MAX_PRICE, SHOPPING_MAX_QTY, LIMITS } from "./limits";
import { DATE_FORMATS, HOUR_CYCLES, isValidTimeZone, normalizeRegion } from "./region";
import { AVATAR_IDS } from "./avatars";
import { isEmptyRange } from "./eventTime";
import { STUDY_PERIOD_MODES, STUDY_UNIT_MODES } from "./study";

export const sourceTypeSchema = z.enum([
  "list",
  "tasks",
  "rhythm",
  "cycle",
  "planner",
  "timetable",
  "reading_list",
  "calendar",
  "picker",
  "note",
  "workout",
  "shopping",
]);

// --- lista de compras (payload do item) ----------------------------------------------
// Item da lista: `title` é o nome do produto (DADO do usuário, CONTRACTS §8). O payload guarda
// preço e quantidade — também DADO, nunca i18n. Regras (travadas com o autor 2026-07-06):
// preço ≥ 0 (aceita centavos) e quantidade INTEIRA ≥ 1. Tetos em shared/limits.ts barram
// estouro/abuso do campo. O worker valida isto quando a fonte é `shopping`.
export const shoppingItemPayloadSchema = z.object({
  preco: z.number().min(0).max(SHOPPING_MAX_PRICE),
  qtde: z.number().int().min(1).max(SHOPPING_MAX_QTY),
});
export type ShoppingItemPayload = z.infer<typeof shoppingItemPayloadSchema>;

export const occurrenceGranularitySchema = z.enum(["date", "week", "identity"]);

// --- conclusão (o coração) -----------------------------------------------------------
// Marcar a partir do Today, calendário ou página-fonte escreve a MESMA source_key.
export const toggleCompletionSchema = z.object({
  source_key: z.string().min(1).max(512),
  done: z.boolean(),
});
export type ToggleCompletion = z.infer<typeof toggleCompletionSchema>;

// --- segunda flag, ortogonal (reading_list highlight etc.) ---------------------------
export const setFlagSchema = z.object({
  source_key: z.string().min(1).max(512),
  flag: z.string().min(1).max(64),
  value: z.string().max(256).nullable().optional(),
});
export type SetFlag = z.infer<typeof setFlagSchema>;

// --- categorias / pastas -------------------------------------------------------------
export const createCategorySchema = z.object({
  name: z.string().min(1).max(120),
  parent_id: z.string().nullable().optional(),
  icon: z.string().max(64).nullable().optional(),
  color: z.string().max(32).nullable().optional(),
});
export type CreateCategory = z.infer<typeof createCategorySchema>;

export const updateCategorySchema = patchSchema(createCategorySchema).extend({
  position: z.number().int().optional(),
  hidden: z.boolean().optional(),
});
export type UpdateCategory = z.infer<typeof updateCategorySchema>;

// Teto de tamanho dos campos JSON livres (config/payload): impede uma conta autenticada de inflar
// o D1 com blobs gigantes por linha (até 200 fontes × 500 itens). 16 KB serializado é folgado pra
// qualquer config real (moment do ritmo, freq, entries de treino…) e barra o abuso de armazenamento.
const boundedJson = z
  .record(z.string(), z.unknown())
  .refine((v) => JSON.stringify(v).length <= 16_384, { message: "payload_too_large" });

// --- fontes --------------------------------------------------------------------------
export const createSourceSchema = z.object({
  request_id: z.string().uuid().optional(),
  type: sourceTypeSchema,
  title: z.string().min(1).max(160),
  icon: z.string().max(64).nullable().optional(),
  color: z.string().max(32).nullable().optional(),
  config: boundedJson.optional(),
  category_ids: z.array(z.string().max(64)).max(LIMITS.categories).default([]),
});
export type CreateSource = z.infer<typeof createSourceSchema>;

export const updateSourceSchema = patchSchema(createSourceSchema).extend({
  archived: z.boolean().optional(),
  position: z.number().int().optional(),
  hidden: z.boolean().optional(),
  // mover a fonte entre ROTINAS (perfis): null = Rotina 1 (base); string = uma rotina do usuário.
  scenario_id: z.string().min(1).max(64).nullable().optional(),
});
export type UpdateSource = z.infer<typeof updateSourceSchema>;

const plannerDisciplineSchema = z.object({
  key: z.string().min(1).max(64),
  label: z.string().min(1).max(80),
  color: z.string().min(1).max(32),
  // Período (semestre) a que a disciplina pertence; ausente = vale em todos.
  period: z.string().min(1).max(64).optional(),
});
const plannerDaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const plannerPeriodSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(80),
  start: plannerDaySchema,
  end: plannerDaySchema,
});
const plannerClockSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const plannerClassSchema = z.object({
  id: z.string().min(1).max(64),
  discipline: z.string().min(1).max(64),
  weekday: z.number().int().min(0).max(6),
  start: plannerClockSchema,
  end: z.union([plannerClockSchema, z.literal("")]),
  room: z.string().max(80),
});

/** Operações estreitas do config do Estudos. O cliente nunca devolve o blob inteiro; o Worker
 * aplica a intenção sobre a versão mais nova e protege a gravação com config_version. */
export const plannerConfigMutationSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("set_study"),
    study_unit: z.enum(STUDY_UNIT_MODES),
    study_unit_custom: z.string().max(80),
    study_period: z.enum(STUDY_PERIOD_MODES),
    study_period_custom: z.string().max(80),
  }),
  z.object({ op: z.literal("add_discipline"), discipline: plannerDisciplineSchema }),
  z.object({
    op: z.literal("update_discipline"),
    key: z.string().min(1).max(64),
    label: z.string().min(1).max(80).optional(),
    color: z.string().min(1).max(32).optional(),
    period: z.string().min(1).max(64).nullable().optional(),
  }),
  z.object({ op: z.literal("delete_discipline"), key: z.string().min(1).max(64) }),
  // adopt_unassigned: as disciplinas ainda sem período entram neste (o primeiro período de quem já tinha Estudos).
  z.object({ op: z.literal("add_period"), period: plannerPeriodSchema, adopt_unassigned: z.boolean().optional() }),
  z.object({
    op: z.literal("update_period"),
    id: z.string().min(1).max(64),
    label: z.string().min(1).max(80).optional(),
    start: plannerDaySchema.optional(),
    end: plannerDaySchema.optional(),
  }),
  z.object({ op: z.literal("delete_period"), id: z.string().min(1).max(64) }),
  z.object({ op: z.literal("add_class"), slot: plannerClassSchema }),
  z.object({ op: z.literal("delete_class"), id: z.string().min(1).max(64) }),
  z.object({
    op: z.literal("add_discipline_class"),
    discipline: plannerDisciplineSchema,
    slot: plannerClassSchema,
  }),
]);
export type PlannerConfigMutation = z.infer<typeof plannerConfigMutationSchema>;

const timetableSlotSchema = z.object({
  id: z.string().min(1).max(64),
  weekday: z.number().int().min(0).max(6),
  cycle_day: z.number().int().min(0).max(27).optional(),
  start: plannerClockSchema,
  end: z.union([plannerClockSchema, z.literal("")]),
  label: z.string().min(1).max(120),
  detail: z.string().max(120),
});

const timetableCycleDaysSchema = z.union([z.literal(7), z.literal(14), z.literal(21), z.literal(28)]);
const timetableCycleAnchorSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Uma grade é capacidade da fonte. Estudos mantém suas operações próprias de matéria;
 * Rotina e a fonte Grade usam estas intenções estreitas sobre o mesmo config. */
export const timetableConfigMutationSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("set_cycle"), days: timetableCycleDaysSchema, anchor: timetableCycleAnchorSchema }),
  z.object({ op: z.literal("add_slot"), slot: timetableSlotSchema }),
  z.object({
    op: z.literal("update_slot"),
    id: z.string().min(1).max(64),
    patch: patchSchema(timetableSlotSchema.omit({ id: true })),
  }),
  z.object({ op: z.literal("delete_slot"), id: z.string().min(1).max(64) }),
]);
export type TimetableConfigMutation = z.infer<typeof timetableConfigMutationSchema>;

// Cria uma fonte a partir de um template (shared/templates.ts): nasce com estrutura + itens.
export const fromTemplateSchema = z.object({
  request_id: z.string().uuid().optional(),
  template_id: z.string().min(1).max(120),
  title: z.string().min(1).max(160).optional(),
  category_ids: z.array(z.string().max(64)).max(LIMITS.categories).default([]),
});
export type FromTemplate = z.infer<typeof fromTemplateSchema>;

export const updateItemSchema = z.object({
  title: z.string().min(1).max(280).optional(),
  kind: z.string().max(32).optional(),
  payload: boundedJson.optional(),
  position: z.number().int().optional(),
  hidden: z.boolean().optional(),
  assignee_id: z.string().min(1).max(64).nullable().optional(),
});
export type UpdateItem = z.infer<typeof updateItemSchema>;

// --- itens de fonte (quick-add do híbrido: append na fonte) --------------------------
export const addItemSchema = z.object({
  request_id: z.string().uuid().optional(),
  // título pode nascer VAZIO: o "mudar divisão" do treino (N28) cria a sessão NOVA sem nome —
  // quem treina nomeia depois (mesmo pacto do seed-workout, cujo session.title já é sem min).
  // Os quick-adds (ritmo/tarefas/compras) seguem barrando vazio no cliente, então nada regride.
  title: z.string().max(280),
  kind: z.string().max(32).optional(),
  payload: boundedJson.optional(), // ex: {"moment":"manha"} no ritmo
  assignee_id: z.string().min(1).max(64).nullable().optional(),
});
export type AddItem = z.infer<typeof addItemSchema>;

// Semeadura ATÔMICA + IDEMPOTENTE do treino recém-criado (setup guiado "como você treina?"):
// todas as sessões + a config final (modo + granularidade) numa transação só, no worker. Repetir
// a chamada (retry de rede, duplo-clique) NÃO duplica — a guarda é config.setup === "pending".
// (Antes o cliente fazia um POST por sessão + um PATCH de config: falha no meio + retry duplicava.)
export const seedWorkoutSchema = z.object({
  mode: z.enum(["fixed", "sequence"]),
  modality: z.string().max(24).optional(), // gym | running | swimming | cycling | team | other — decide o registro
  sessions: z
    .array(
      z.object({
        // título pode nascer VAZIO: o setup semeia só a estrutura (as letras), quem treina nomeia depois.
        title: z.string().max(280),
        focus: z.string().max(280).optional(),
        dow: z.array(z.number().int().min(0).max(6)).max(7).optional(),
      }),
    )
    .max(20),
});
export type SeedWorkout = z.infer<typeof seedWorkoutSchema>;

// --- calendário (agenda) -------------------------------------------------------------
// Recorrência espelha shared/recurrence.ts (RRULE-like materializada em memória, CONTRACTS §7).
//
// Validação REAL, não só de formato (auditoria de Agenda): o regex sozinho aceitava "2026-13-45"
// e "25:99" — datas/horas impossíveis que viravam eventos corrompidos. Aqui o mês/dia/hora têm
// que existir de fato; e `end > start` / `until >= início` são conferidos no superRefine.
function isRealTime(s: string): boolean {
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  if (!m) return false;
  const h = Number(m[1]),
    mi = Number(m[2]);
  return h >= 0 && h <= 23 && mi >= 0 && mi <= 59;
}
const hhmm = z
  .string()
  .regex(/^\d{2}:\d{2}$/)
  .refine(isRealTime, { message: "invalid_time" });

export const recurrenceSchema = z.object({
  freq: z.enum(["daily", "weekly", "monthly", "yearly"]),
  interval: z.number().int().min(1).max(365).optional(),
  byDays: z.array(z.number().int().min(0).max(6)).optional(),
  until: isoDateStr.optional(),
  count: z.number().int().min(1).max(1000).optional(),
  // Aditivos (#75): regras de .ics e do Google ("2ª terça do mês", "dia 15", "em março").
  byWeekdayNth: z
    .array(z.object({ day: z.number().int().min(0).max(6), nth: z.number().int().min(-5).max(5) }))
    .max(7)
    .optional(),
  byMonthDay: z
    .array(
      z
        .number()
        .int()
        .min(-31)
        .max(31)
        .refine((n) => n !== 0),
    )
    .max(31)
    .optional(),
  byMonth: z.array(z.number().int().min(1).max(12)).max(12).optional(),
});
export type RecurrenceInput = z.infer<typeof recurrenceSchema>;

export const createEventSchema = z
  .object({
    source_id: z.string().min(1),
    title: z.string().min(1).max(200),
    location: z.string().max(240).nullable().optional(),
    task_source_id: z.string().min(1).max(64).nullable().optional(),
    event_kind: z.enum(["event", "birthday"]).optional(),
    birth_year: z.number().int().min(1800).max(9999).nullable().optional(),
    assignee_id: z.string().min(1).max(64).nullable().optional(),
    date: isoDateStr,
    start_time: hhmm.nullable().optional(),
    end_time: hhmm.nullable().optional(),
    time_zone: z.string().max(64).refine(isValidTimeZone, { message: "invalid_time_zone" }).nullable().optional(),
    all_day: z.boolean().optional(),
    tone: z.string().max(40).nullable().optional(),
    recurrence: recurrenceSchema.nullable().optional(),
    // lembrete por e-mail: antecedência em dias (0/1/2). null = sem lembrete, que é o normal.
    remind_days: z
      .union([z.literal(0), z.literal(1), z.literal(2)])
      .nullable()
      .optional(),
  })
  .superRefine((v, ctx) => {
    // `end_time < start_time` NÃO é erro: é evento que atravessa a meia-noite (plantão, virada de
    // ano, show que acaba 00:30). A RFC 5545 §3.6.1 só exige fim posterior ao início no INSTANTE,
    // nunca na mesma data. O que continua inválido é duração zero — ver shared/eventTime.ts.
    if (!v.all_day && isEmptyRange(v.start_time, v.end_time))
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["end_time"], message: "empty_range" });
    if (v.recurrence?.until && v.recurrence.until < v.date)
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["recurrence", "until"], message: "until_before_start" });
  });
export type CreateEvent = z.infer<typeof createEventSchema>;

export const updateEventSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    location: z.string().max(240).nullable().optional(),
    task_source_id: z.string().min(1).max(64).nullable().optional(),
    event_kind: z.enum(["event", "birthday"]).optional(),
    birth_year: z.number().int().min(1800).max(9999).nullable().optional(),
    assignee_id: z.string().min(1).max(64).nullable().optional(),
    date: isoDateStr.optional(),
    start_time: hhmm.nullable().optional(),
    end_time: hhmm.nullable().optional(),
    time_zone: z.string().max(64).refine(isValidTimeZone, { message: "invalid_time_zone" }).nullable().optional(),
    all_day: z.boolean().optional(),
    tone: z.string().max(40).nullable().optional(),
    recurrence: recurrenceSchema.nullable().optional(),
    // lembrete por e-mail: antecedência em dias (0/1/2). null = sem lembrete, que é o normal.
    remind_days: z
      .union([z.literal(0), z.literal(1), z.literal(2)])
      .nullable()
      .optional(),
  })
  .superRefine((v, ctx) => {
    if (v.all_day !== true && isEmptyRange(v.start_time, v.end_time))
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["end_time"], message: "empty_range" });
    if (v.recurrence?.until && v.date && v.recurrence.until < v.date)
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["recurrence", "until"], message: "until_before_start" });
  });
export type UpdateEvent = z.infer<typeof updateEventSchema>;

// Exceção por ocorrência: "este dia" vs "a série". cancel some o dia; modify sobrescreve campos.
export const createExceptionSchema = z
  .object({
    series_id: z.string().min(1),
    original_date: isoDateStr,
    action: z.enum(["cancel", "modify"]),
    payload: boundedJson.optional(), // overrides p/ modify (title/time/tone/date)
  })
  .superRefine((v, ctx) => {
    // A data nova de "Este dia" é um dia válido; o resto do payload segue livre e limitado.
    const date = (v.payload as { date?: unknown } | undefined)?.date;
    if (date !== undefined && !isoDateStr.safeParse(date).success)
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["payload", "date"], message: "invalid_date" });
  });
export type CreateException = z.infer<typeof createExceptionSchema>;

// Importar/exportar Agenda: o arquivo sempre volta ao Worker no commit, em vez de confiar na
// prévia que veio do cliente. Assim seleção e conflitos são recalculados contra o estado atual.
export const agendaIcsPreviewSchema = z.object({
  source_id: z.string().min(1),
  content: z.string().min(1).max(2_000_000),
});
export type AgendaIcsPreviewInput = z.infer<typeof agendaIcsPreviewSchema>;

// O link público que a pessoa cola. O crivo de host/esquema mora em shared/calendarLink.ts —
// aqui só se garante que é texto de tamanho de endereço, e não um arquivo disfarçado de URL.
export const agendaIcsFetchSchema = z.object({
  source_id: z.string().min(1),
  url: z.string().min(1).max(2048),
});
export type AgendaIcsFetchInput = z.infer<typeof agendaIcsFetchSchema>;

export const agendaIcsImportSchema = agendaIcsPreviewSchema.extend({
  selected_ids: z.array(z.string().min(1).max(80)).max(1000),
  conflict_strategy: z.enum(["skip", "keep_both"]),
});
export type AgendaIcsImportInput = z.infer<typeof agendaIcsImportSchema>;

export const agendaIcsExportSchema = z
  .object({
    source_id: z.string().min(1),
    scope: z.enum(["all", "range", "selected"]),
    from: isoDateStr.optional(),
    to: isoDateStr.optional(),
    event_ids: z.array(z.string().min(1).max(100)).max(1000).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.scope === "range" && (!v.from || !v.to || v.from > v.to))
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["from"], message: "invalid_range" });
    if (v.scope === "selected" && !v.event_ids?.length)
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["event_ids"], message: "empty_selection" });
  });
export type AgendaIcsExportInput = z.infer<typeof agendaIcsExportSchema>;

// --- Assistente de Rotina -------------------------------------------------------------
// O histórico completo pertence à conversa persistida. O servidor ainda limita a oito mensagens
// o contexto de cada inferência; IDs de usuário não fazem parte do contrato recebido do cliente.
// Teto de uma mensagem: cabe uma lista longa colada de uma vez (uma biblioteca de ~300 livros),
// não um livro inteiro. O limite antigo (4 mil) cortava a colagem de 80 livros SEM AVISO — o
// navegador apenas descarta o excedente do `maxLength`, então a pessoa via a lista chegar pela
// metade e não tinha como saber por quê. O histórico acompanha: ele recebe de volta a mensagem
// que a pessoa acabou de mandar, e um teto menor lá derrubaria o turno seguinte com 400.
export const ASSISTANT_MESSAGE_MAX_LENGTH = 12_000;

export const assistantChatSchema = z.object({
  message: z.string().trim().min(1).max(ASSISTANT_MESSAGE_MAX_LENGTH),
  request_id: z.string().uuid(),
  conversation_id: z.string().uuid().optional(),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().min(1).max(ASSISTANT_MESSAGE_MAX_LENGTH),
        signature: z.string().min(16).max(128).optional(),
      }),
    )
    .max(8)
    .default([]),
  // Contexto de leitura do aparelho: serve apenas para projetar "hoje" e nunca atualiza a conta.
  viewer_tz: z.string().trim().min(1).max(64).refine(isValidTimeZone, "invalid_time_zone").optional(),
  // Idioma da chrome atual: ancora a resposta, mas não altera dados nem preferências da conta.
  locale: z.string().trim().min(2).max(16).optional(),
});
export type AssistantChatInput = z.infer<typeof assistantChatSchema>;

// --- "Escrever": árvore pasta→página (migrations/0004) -------------------------------
export const noteKindSchema = z.enum(["folder", "page"]);

export const createNotePageSchema = z.object({
  category_id: z.string().min(1).max(64).nullable().optional(),
  source_id: z.string().min(1).max(64).nullable().optional(),
  kind: noteKindSchema.default("page"),
  title: z.string().max(160).optional(),
  parent_id: z.string().nullable().optional(),
  body: z.string().max(100000).optional(),
});
export type CreateNotePage = z.infer<typeof createNotePageSchema>;

// Autosave manda `body`; renomear manda `title`; mover/ordenar manda parent_id/position.
// Cifra (0019): os campos _enc viajam ao lado do claro — durante a migração os dois coexistem
// na linha, e o `enc` só vira 1 no commit (depois do round-trip verificado). Tetos maiores que
// os do claro por causa da expansão de base64 (ver nota em "cifra em repouso" abaixo).
export const updateNotePageSchema = z.object({
  category_id: z.string().min(1).max(64).nullable().optional(),
  source_id: z.string().min(1).max(64).nullable().optional(),
  title: z.string().max(160).optional(),
  body: z.string().max(100000).optional(),
  title_enc: z.string().max(1500).nullable().optional(),
  body_enc: z.string().max(600000).nullable().optional(),
  parent_id: z.string().nullable().optional(),
  position: z.number().int().optional(),
});
export type UpdateNotePage = z.infer<typeof updateNotePageSchema>;

// --- cifra em repouso, fase 1 (migrations/0019) --------------------------------------
// O worker guarda e devolve BLOBS: envelope da master key (embrulhada por senha e por recovery
// code) e chave de escopo embrulhada pela MK. Ele nunca decifra nada — por isso os limites são
// de TAMANHO, não de forma. Ciphertext em base64 infla (~×1,37 sobre bytes, e bytes podem ser
// ×2–4 sobre chars em UTF-8): os campos _enc precisam de teto próprio, MUITO maior que o claro.
const envelopeString = z.string().min(1).max(4000); // JSON v1 (kdf+iv+ct) folgado

export const putUserKeysSchema = z.object({
  mk_wrapped_pw: envelopeString,
  mk_wrapped_rc: envelopeString,
});
export type PutUserKeys = z.infer<typeof putUserKeysSchema>;

// estado da conta: 'off' (claro), 'migrating' (claro e cifrado coexistem), 'on' (só cifrado)
export const encStateSchema = z.enum(["off", "migrating", "on"]);
export type EncState = z.infer<typeof encStateSchema>;

export const putEncStateSchema = z.object({ enc_state: encStateSchema });

export const putContentKeySchema = z.object({
  scope: z.string().min(1).max(80), // fase 1: "notes"; futuro: "source:<id>"
  wrapped_key: envelopeString,
});
export type PutContentKey = z.infer<typeof putContentKeySchema>;

// POST /writing/enc/commit — CAS por hash do texto claro (CHECKLIST_CIFRA, falha #10). O cliente
// manda, por página, o hash do claro que ele CIFROU; o worker só apaga o claro daquela linha se o
// hash bater com o que está gravado NESTE instante — ver shared/plainHash.ts pro porquê. Hex de
// SHA-256 (32 bytes) = sempre 64 chars; teto do array acompanha LIMITS.notePages (não dá pra pedir
// mais páginas do que uma conta pode ter).
export const encCommitSchema = z.object({
  pages: z
    .array(
      z.object({
        id: z.string().min(1).max(80),
        plain_sha256: z
          .string()
          .length(64)
          .regex(/^[0-9a-f]+$/, "hex minúsculo"),
      }),
    )
    .max(LIMITS.notePages),
});
export type EncCommit = z.infer<typeof encCommitSchema>;

export { CURRENCY_CODES, currencySchema } from "./currency";
export type { Currency } from "./currency";

// Contratos financeiros vivem no módulo compartilhado; estes nomes mantêm os imports existentes.
export {
  FINANCE_CATEGORIES,
  FINANCE_PERIODS,
  FINANCE_CHARGE_KINDS,
  FINANCE_ACCOUNT_KINDS,
  FINANCE_TX_KINDS,
  FINANCE_REPEATS,
  createSubscriptionSchema,
  updateSubscriptionSchema,
  createBookSchema,
  updateBookSchema,
  createAccountSchema,
  updateAccountSchema,
  createTransactionSchema,
  updateTransactionSchema,
} from "./finance/contracts";
export type {
  FinanceCategory,
  FinancePeriod,
  FinanceChargeKind,
  FinanceAccountKind,
  FinanceTxKind,
  FinanceRepeat,
  CreateSubscription,
  UpdateSubscription,
  CreateBook,
  UpdateBook,
  CreateAccount,
  UpdateAccount,
  CreateTransaction,
  UpdateTransaction,
} from "./finance/contracts";

// --- perfil do usuário ---------------------------------------------------------------
const regionSchema = z
  .string()
  .trim()
  .regex(/^(?:[A-Za-z]{2}|\d{3})$/, "invalid_region")
  .transform((value) => normalizeRegion(value) as string)
  .nullable()
  .optional();
const timeZoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isValidTimeZone, "invalid_time_zone")
  .nullable()
  .optional();
const weekStartSchema = z.number().int().min(0).max(6).nullable().optional();
const hourCycleSchema = z.enum(HOUR_CYCLES).optional();
const dateFormatSchema = z.enum(DATE_FORMATS).optional();

export const updateMeSchema = z
  .object({
    theme: z.string().max(40).optional(),
    color_mode: z.enum(["light", "dark", "auto"]).optional(),
    locale: z.enum(["pt", "en", "es", "fr", "it", "de"]).optional(),
    display_name: z.string().min(1).max(80).nullable().optional(),
    avatar: z.enum(AVATAR_IDS).nullable().optional(),
    currency: currencySchema.optional(),
    product_metrics_enabled: z.boolean().optional(),
    rhythm_progress_hidden: z.boolean().optional(),
    rhythm_celebrations_hidden: z.boolean().optional(),
    friends_hidden: z.boolean().optional(),
    nudge_push_off: z.boolean().optional(),
    week_start: weekStartSchema, // null = automático (idioma/região); 0 = domingo, 1 = segunda…
    // Fuso da conta: fonte única de eventos, Hoje, Ritmo, Estatísticas e cotas. Só se troca por aqui;
    // o aparelho preenche uma vez, no cadastro ou numa conta antiga ainda sem fuso.
    time_zone: z.string().trim().min(1).max(64).refine(isValidTimeZone, "invalid_time_zone").optional(),
  })
  .strict();
export type UpdateMe = z.infer<typeof updateMeSchema>;

/** Contexto técnico do aparelho. Não é uma preferência escolhida em Ajustes: o client o
 * reenvia ao abrir/retomar a sessão para o cron saber o último fuso conhecido da pessoa. */
export const deviceContextSchema = z.object({
  region: regionSchema,
  time_zone: timeZoneSchema,
});
export type DeviceContext = z.infer<typeof deviceContextSchema>;

/** Progresso de primeiro uso gravado NA CONTA (não no navegador): fim do onboarding e dicas de
 * primeira visita dispensadas. Só acrescenta; nada aqui desfaz um marco. */
export const HINT_KEY_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;
export const accountProgressSchema = z
  .object({
    onboarded: z.literal(true).optional(),
    hint_seen: z.string().regex(HINT_KEY_PATTERN).optional(),
  })
  .strict()
  .refine((value) => value.onboarded === true || value.hint_seen !== undefined, { message: "nothing_to_update" });
export type AccountProgress = z.infer<typeof accountProgressSchema>;

// --- canal de sugestões (beta) -------------------------------------------------------
// O texto é DADO do usuário (CONTRACTS §8): armazenado verbatim, nunca vira chave i18n.
// trim + min(1) barra envio vazio/só-espaços; max protege o campo (shared/limits.ts).
export const createSuggestionSchema = z.object({
  text: z.string().trim().min(1).max(SUGGESTION_MAX_LENGTH),
});
export type CreateSuggestion = z.infer<typeof createSuggestionSchema>;

// --- auth (MVP: password) ------------------------------------------------------------

// As ~40 senhas mais comuns (listas públicas de vazamentos + variantes pt-BR). Curta de
// propósito: barra o chute nº 1 de qualquer atacante sem virar um "medidor de força" chato
// — o feedback visual fica na UI. Comparação em minúsculas cobre "Password" etc.
const COMMON_PASSWORDS = new Set([
  "12345678",
  "123456789",
  "1234567890",
  "12345678910",
  "87654321",
  "11111111",
  "00000000",
  "1q2w3e4r",
  "1qaz2wsx",
  "qwerty123",
  "qwertyuiop",
  "asdfghjkl",
  "password",
  "password1",
  "password123",
  "passw0rd",
  "p@ssw0rd",
  "abc12345",
  "abcd1234",
  "iloveyou",
  "sunshine",
  "princess",
  "football",
  "baseball",
  "superman",
  "trustno1",
  "letmein1",
  "welcome1",
  "whatever",
  "dragon123",
  "monkey123",
  "master123",
  "shadow123",
  "michael1",
  "senha123",
  "senha1234",
  "minhasenha",
  "mudar123",
  "brasil123",
  "flamengo1",
]);

// SÓ para registro e redefinição — o loginSchema fica intocado para não trancar pra fora
// quem criou conta antes desta regra existir.
export const passwordSchema = z
  .string()
  .min(8, "weak_password")
  .max(256)
  .refine((p) => !COMMON_PASSWORDS.has(p.toLowerCase()), { message: "weak_password" });

export const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(8).max(256),
  turnstile_token: z.string().optional(),
});
export type Login = z.infer<typeof loginSchema>;

export const googleLoginSchema = z.object({
  credential: z.string().min(1).max(8192),
  password: z.string().min(8).max(256).optional(),
  display_name: z.string().min(1).max(80).optional(),
  region: regionSchema,
  time_zone: timeZoneSchema,
  locale: z.enum(["pt", "en", "es", "fr", "it", "de"]).optional(),
});
export type GoogleLogin = z.infer<typeof googleLoginSchema>;

/** Sign in with Apple from the iOS sheet: the identity token, the raw nonce whose SHA-256 went to
 *  Apple, and the one-time code that lets the server revoke the grant when the account goes. */
export const appleLoginSchema = z.object({
  identity_token: z.string().min(1).max(8192),
  nonce: z.string().regex(/^[a-f0-9]{32,128}$/),
  authorization_code: z.string().min(1).max(2048).optional(),
  password: z.string().min(8).max(256).optional(),
  display_name: z.string().min(1).max(80).optional(),
  region: regionSchema,
  time_zone: timeZoneSchema,
  locale: z.enum(["pt", "en", "es", "fr", "it", "de"]).optional(),
});
export type AppleLogin = z.infer<typeof appleLoginSchema>;

/** Web: the password that links an Apple sign-in to the account that already has its address. */
export const appleLinkSchema = z.object({ password: z.string().min(8).max(256) });

export const registerSchema = loginSchema.extend({
  password: passwordSchema, // conta NOVA já nasce sem senha de lista de vazamento
  display_name: z.string().min(1).max(80).optional(),
  region: regionSchema,
  time_zone: timeZoneSchema,
  week_start: weekStartSchema,
  hour_cycle: hourCycleSchema,
  date_format: dateFormatSchema,
  locale: z.enum(["pt", "en", "es", "fr", "it", "de"]).optional(), // idioma detectado no cliente; ausente → 'en' no worker
  turnstile_token: z.string().optional(), // captcha: exigido pelo worker SÓ se TURNSTILE_SECRET_KEY existir
});
export type Register = z.infer<typeof registerSchema>;

// Lista de espera do app de celular (/app). Um campo obrigatório (e-mail, que é o aviso do
// lançamento), duas escolhas de uma batida (sistema e canal de contato) e UM campo livre — nada
// além disso: cada campo a mais faz gente desistir e é um dado a mais guardado sem precisar.
export const waitlistSchema = z.object({
  // `.trim()` antes do `.email()`: em celular, colar o endereço traz espaço junto com frequência,
  // e recusar por causa de um espaço invisível é a pior recusa que existe.
  email: z.string().trim().email().max(254),
  // OPCIONAL na porta (migração 0044): a pergunta "qual celular?" mudou pra tela de confirmação,
  // depois do envio. Ela ajuda a decidir qual loja vem primeiro, mas não é necessária pra avisar
  // ninguém — e cobrar uma decisão a mais antes do envio custa gente que não termina.
  platform: z.enum(["android", "ios", "both"]).optional(),
  // POR ONDE falar com a pessoa. 'email' é o padrão (o de cima já basta); os outros abrem o campo
  // `contact`. Existe porque e-mail sozinho é canal fraco — cai no spam, ninguém abre.
  contact_channel: z.enum(["email", "whatsapp", "instagram", "telegram"]).optional(),
  // O número/perfil do canal escolhido. Texto livre curto — DADO DELA (CONTRACTS §8): nunca passa
  // por t(), nunca é interpretado nem "corrigido", só guardado como veio.
  contact: z.string().trim().max(120).optional(),
  locale: z.enum(["pt", "en", "es", "fr", "it", "de"]).optional(),
  turnstile_token: z.string().optional(), // captcha: exigido pelo worker SÓ se TURNSTILE_SECRET_KEY existir
});
export type Waitlist = z.infer<typeof waitlistSchema>;

/** O complemento que a tela de CONFIRMAÇÃO manda: só o sistema, para uma linha que já existe.
 *  Nunca cria linha nenhuma (o worker só faz UPDATE), então não vale como porta dos fundos pra
 *  entrar na lista sem captcha. */
export const waitlistPlatformSchema = z.object({
  email: z.string().trim().email().max(254),
  platform: z.enum(["android", "ios", "both"]),
});
export type WaitlistPlatform = z.infer<typeof waitlistPlatformSchema>;

// Reset de senha em 2 passos: pedir o link (só email) e confirmar (token do link + senha
// nova, que já nasce sob a régua do passwordSchema).
export const resetRequestSchema = z.object({
  email: z.string().email().max(254),
});
export type ResetRequest = z.infer<typeof resetRequestSchema>;

// Cifra (CHECKLIST_CIFRA PR1): mesma guarda opcional-mas-obrigada-pelo-worker do troca-de-senha
// logado, aqui pro caminho de "esqueci a senha" (o cliente destranca a MK antiga com o RECOVERY
// CODE, não a senha — que a pessoa não tem mais — e manda o envelope novo junto).
export const resetConfirmSchema = z.object({
  token: z.string().min(1).max(256),
  password: passwordSchema,
  mk_wrapped_pw: envelopeString.optional(),
  mk_wrapped_rc: envelopeString.optional(),
});
export type ResetConfirm = z.infer<typeof resetConfirmSchema>;

// Fatia A do reset com recovery code: quando /confirm barra em 422 keys_rewrap_required, o
// cliente pede o envelope mk_wrapped_rc autenticado pelo próprio TOKEN do link (a pessoa não
// tem sessão nesse fluxo) pra abrir a MK com o recovery code em mãos.
export const resetKeysSchema = z.object({
  token: z.string().min(1).max(256),
});
export type ResetKeys = z.infer<typeof resetKeysSchema>;

// Reset por código (app, #82): o código de seis dígitos só vale junto do e-mail da conta.
export const resetCodeKeysSchema = z.object({
  email: z.string().trim().email().max(254),
  code: z.string().regex(/^\d{6}$/),
});
export type ResetCodeKeys = z.infer<typeof resetCodeKeysSchema>;
export const resetCodeConfirmSchema = resetCodeKeysSchema.extend({
  password: passwordSchema,
  mk_wrapped_pw: envelopeString.optional(),
  mk_wrapped_rc: envelopeString.optional(),
});
export type ResetCodeConfirm = z.infer<typeof resetCodeConfirmSchema>;

// Trocar a senha LOGADO: confere a atual e grava a nova (sob a régua do passwordSchema).
// current_password é só min(1) — não passa pela régua de senha comum, pra não trancar quem
// criou conta antes dela existir; o que valida é o verifyPassword contra o hash real.
//
// Cifra (CHECKLIST_CIFRA PR1): mk_wrapped_pw/mk_wrapped_rc são OPCIONAIS aqui — conta sem cifra
// (a maioria hoje) nunca os manda e nada muda pra ela. Quem TEM chave é obrigado pelo worker
// (guarda 422 keys_rewrap_required em worker/routes/auth.ts): senha nova sem envelope novo
// deixaria o conteúdo cifrado ilegível pra sempre (a KEK antiga não abre mais nada).
export const changePasswordSchema = z.object({
  current_password: z.string().min(1).max(256),
  new_password: passwordSchema,
  mk_wrapped_pw: envelopeString.optional(),
  mk_wrapped_rc: envelopeString.optional(),
});

// Apagar conta é IRREVERSÍVEL → re-autentica com a senha atual (um cookie roubado não basta).
// Opcional no schema porque contas sem identidade de senha não teriam o que conferir; a rota
// exige quando existe senha.
export const deleteAccountSchema = z.object({
  current_password: z.string().min(1).max(256).optional(),
});
export type ChangePassword = z.infer<typeof changePasswordSchema>;

// Confirmação de e-mail: o token viaja no link /verificar?token=... (auth_tokens purpose='verify').
export const verifyConfirmSchema = z.object({
  token: z.string().min(1).max(256),
});
export type VerifyConfirm = z.infer<typeof verifyConfirmSchema>;

// Cadastro por senha só cria a sessão depois deste código. O link antigo acima continua
// existindo para confirmações já emitidas e para a tela de ajustes.
export const signupVerifyConfirmSchema = z.object({
  email: z.string().trim().email().max(254),
  code: z.string().regex(/^\d{6}$/),
});
export type SignupVerifyConfirm = z.infer<typeof signupVerifyConfirmSchema>;

/** Pedir de novo o código de desbloqueio (entrada por senha pausada). Confirmar usa o mesmo
 *  formato do código de cadastro: { email, code }. */
export const unlockRequestSchema = z.object({ email: z.string().trim().email().max(254) });
export type UnlockRequest = z.infer<typeof unlockRequestSchema>;

// ── ROTINAS TROCÁVEIS (perfis de rotina) ──────────────────────────────────────
// Criar uma rotina: nome + como ela COMEÇA (blank = do zero, duplicate = clona a atual). `today`
// materializa datas relativas (planner) ao clonar.
export const createScenarioSchema = z.object({
  name: z.string().min(1).max(60),
  mode: z.enum(["blank", "duplicate"]),
  today: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});
export type CreateScenario = z.infer<typeof createScenarioSchema>;

export const renameScenarioSchema = z.object({ name: z.string().min(1).max(60) });
export type RenameScenario = z.infer<typeof renameScenarioSchema>;

// Trocar a rotina ATIVA. null volta pra "Rotina 1" implícita.
export const setActiveScenarioSchema = z.object({ scenario_id: z.string().min(1).max(64).nullable() });
export type SetActiveScenario = z.infer<typeof setActiveScenarioSchema>;
