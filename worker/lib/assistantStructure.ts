// worker/lib/assistantStructure.ts — CRIAR A ESTRUTURA CERTA QUANDO ELA NÃO EXISTE.
//
// O caso que originou este arquivo: a pessoa mandou os horários da faculdade e o Assistente
// cadastrou tudo na Agenda, só da semana seguinte, sem recorrência. Não foi burrice do modelo — foi
// a arquitetura. Grade não tinha capability de escrita nenhuma, Agenda tinha, e o modelo escolheu o
// que conseguia executar. É a corrupção de destino por affordance, e a resposta certa para ela não
// é proibir a Agenda: é dar à Grade uma porta.
//
// DECISÃO DE MODELO, CORRIGIDA nesta rodada e registrada aqui porque o código não grita decisão.
//
// A versão anterior mandava TODA grade para uma fonte `timetable` solta. Isso funcionava para uma
// escala de trabalho e partia ao meio uma faculdade: `planner` (Estudos) já carrega disciplinas,
// período letivo, grade semanal embutida (`config.classes`) E itens datados, e mandar as aulas para
// uma `timetable` irmã deixava as provas e os trabalhos sem lugar nenhum. A regra agora é
// CONTEXTUAL, e as duas fontes continuam existindo porque as duas representam coisas diferentes:
//
//   contexto acadêmico (disciplina, curso, semestre, prova)  →  Estudos, com a grade DENTRO
//   horário fixo sem contexto acadêmico (escala, plantão)    →  Grade solta
//
// Os dois tipos seguem IRMÃOS, sem FK entre eles: nada aqui cria as duas juntas para satisfazer um
// desenho de árvore que o banco não tem.
//
// POLÍTICA DE CRIAÇÃO, em uma linha: criar só como efeito auxiliar INEQUÍVOCO de uma escrita que a
// pessoa pediu, e só quando não existe nenhuma fonte compatível. Uma existente é reutilizada; várias
// param e perguntam, porque escolher a primeira seria escolher por sorteio.

import type { Env } from "../env";
import { LIMITS } from "../../shared/limits";
import { decryptTitle } from "./sourceCrypto";
import {
  applyPlannerMutations,
  applyTimetableMutations,
  prepareSourceCreate,
  type SourceVersionCondition,
} from "../sources/commands";
import type { PlannerConfigMutation, TimetableConfigMutation } from "../../shared/schemas";
import { mutateTimetableConfig } from "../../shared/timetableConfig";
import { mutatePlannerConfig } from "../../shared/plannerConfig";
import { prepareSourceItemCreateBatch, prepareSourceItemInserts } from "../sources/items";
import { assistantLanguageOf } from "./assistantLanguage";

/** Nome canônico da Grade nos seis idiomas — classe `generated` da política de texto: o produto
 *  nomeia, e nomeia com o nome que a interface usa. Nunca "Faculdade 2026.2" nem outra invenção
 *  simpática sobre a vida da pessoa. */
const TIMETABLE_TITLE: Record<ReturnType<typeof assistantLanguageOf>, string> = {
  pt: "Grade",
  en: "Timetable",
  es: "Horario",
  de: "Stundenplan",
  fr: "Emploi du temps",
  it: "Orario",
};

export type StructureResolution =
  | { ok: true; sourceId: string; created: boolean; creation?: D1PreparedStatement[] }
  | { ok: false; error: "ambiguous_source"; candidates: Array<{ id: string; title: string }> }
  | { ok: false; error: "limit_reached" | "not_found" };

/**
 * Resolve a Grade desta conta, criando-a quando não existe nenhuma.
 *
 * Os três caminhos do §17 do briefing, explícitos: nenhuma → cria; uma → reutiliza; várias →
 * devolve os nomes para o modelo perguntar. O que NÃO existe é um quarto caminho em que se escolhe
 * a primeira da lista.
 */
async function prepareTimetableSource(
  env: Env,
  userId: string,
  options: { sourceId?: string; locale?: string; config: Record<string, unknown> },
): Promise<StructureResolution> {
  const rows = await env.DB.prepare(
    "SELECT id, user_id, title, title_enc, enc FROM sources WHERE user_id = ?1 AND type = 'timetable' ORDER BY position",
  )
    .bind(userId)
    .all<{ id: string; user_id: string; title: string; title_enc: string | null; enc: number }>();

  if (options.sourceId) {
    const chosen = rows.results.find((row) => row.id === options.sourceId);
    return chosen ? { ok: true, sourceId: chosen.id, created: false } : { ok: false, error: "not_found" };
  }
  if (rows.results.length === 1) return { ok: true, sourceId: rows.results[0]!.id, created: false };
  if (rows.results.length > 1) {
    const candidates = await Promise.all(
      rows.results.map(async (row) => ({
        id: row.id,
        title: await decryptTitle(env.DB, env, "sources", row),
      })),
    );
    return { ok: false, error: "ambiguous_source", candidates };
  }

  const created = await prepareSourceCreate(env, userId, {
    type: "timetable",
    title: TIMETABLE_TITLE[assistantLanguageOf(options.locale)],
    config: options.config,
  });
  if (!created.ok) return { ok: false, error: "limit_reached" };
  return { ok: true, sourceId: created.sourceId, created: true, creation: created.statements };
}

export type TimetableSlotInput = {
  label: string;
  weekday: number;
  start: string;
  end?: string;
  detail?: string;
};

export type TimetableWriteResult =
  | { ok: true; sourceId: string; created: boolean; slots: number }
  | { ok: false; error: string; candidates?: Array<{ id: string; title: string }> };

/**
 * Cadastra horários fixos na Grade — a estrutura inteira de uma vez, que é como a pessoa manda.
 *
 * RECORRÊNCIA É ESTRUTURA, NÃO CÓPIA: um slot de grade vale todas as semanas do semestre por
 * definição, e é por isso que ele não vira N eventos de agenda. Nada aqui expande nada no tempo.
 *
 * A validação é a canônica (`shared/timetableConfig.ts`, via `applyTimetableMutations`): faixa
 * inválida, dia fora do ciclo e teto de slots são recusados pela MESMA função que recusa na tela.
 */
export async function writeTimetableSlots(
  env: Env,
  userId: string,
  input: { source_id?: string; slots: TimetableSlotInput[] },
  locale?: string,
  receiptKey?: string,
): Promise<TimetableWriteResult> {
  const mutations: TimetableConfigMutation[] = input.slots.map((slot) => ({
    op: "add_slot",
    slot: {
      id: crypto.randomUUID(),
      weekday: slot.weekday,
      start: slot.start,
      end: slot.end ?? "",
      label: slot.label,
      detail: slot.detail ?? "",
    },
  }));
  // Valida o lote inteiro sobre uma Grade vazia ANTES de criar a fonte auxiliar. Sem isso, faixa
  // impossível devolvia "nada foi gravado" enquanto deixava uma Grade órfã na conta.
  let candidate: Record<string, unknown> = { timetable: [] };
  for (const mutation of mutations) {
    const checked = mutateTimetableConfig(candidate, mutation);
    if (!checked.ok) return { ok: false, error: checked.error };
    candidate = checked.config;
  }

  const resolved = await prepareTimetableSource(env, userId, { sourceId: input.source_id, locale, config: candidate });
  if (!resolved.ok) {
    return resolved.error === "ambiguous_source"
      ? { ok: false, error: resolved.error, candidates: resolved.candidates }
      : { ok: false, error: resolved.error };
  }
  if (resolved.creation) {
    await env.DB.batch([
      ...resolved.creation,
      ...structureReceipt(env, userId, resolved.sourceId, "upsert_timetable_slots", receiptKey),
      env.DB.prepare("UPDATE sources SET config_version=1 WHERE id=?1 AND user_id=?2").bind(resolved.sourceId, userId),
    ]);
  } else {
    const applied = await applyTimetableMutations(env, userId, resolved.sourceId, mutations, async (condition) => ({
      ok: true,
      statements: structureReceipt(env, userId, resolved.sourceId, "upsert_timetable_slots", receiptKey, condition),
    }));
    if (!applied.ok) return applied;
  }
  return { ok: true, sourceId: resolved.sourceId, created: resolved.created, slots: input.slots.length };
}

// ── ESTUDOS: O PACOTE ACADÊMICO ─────────────────────────────────────────────────────────────────
//
// A GRADE É PROPRIEDADE DA EXPERIÊNCIA ACADÊMICA, e não o contrário. O `planner` já tem tudo que um
// semestre precisa — disciplinas (`config.disciplines`), grade semanal embutida (`config.classes`,
// via `add_class`/`add_discipline_class`) e itens datados (`source_items` kind `study`, com
// `payload.date`, `payload.discipline` e `payload.exam`). Uma fonte `timetable` solta resolvia só a
// metade das aulas: as provas e os trabalhos ficavam sem lugar, e a pessoa terminava com duas
// estruturas que não se conhecem.
//
// NENHUM CAMPO ACADÊMICO NOVO foi inventado aqui. Universidade, curso e semestre são texto da
// pessoa e vão para as abstrações que já existem: o TÍTULO da fonte e `study_period_custom` (o
// contexto de período da tela de Estudos). Criar um schema de universidade seria inventar produto.

const STUDY_TITLE: Record<ReturnType<typeof assistantLanguageOf>, string> = {
  pt: "Estudos",
  en: "Study",
  es: "Estudios",
  de: "Lernen",
  fr: "Études",
  it: "Studio",
};

/** Cor de disciplina: escolhida pelo PRODUTO, não pelo modelo. É classe `generated` — pedir a cor
 *  ao modelo seria dar-lhe uma decisão de interface e um campo a mais para errar. */
const DISCIPLINE_PALETTE = ["#7C6BAF", "#4F8A6E", "#B4703C", "#3E6E9E", "#A8546B", "#6B7F3C", "#8A5FA8", "#3F7E80"];

export type StudyPlanInput = {
  source_id?: string;
  /** Como a pessoa chama esse plano ("Geologia 2026.2"). Ausente = o nome canônico da interface. */
  title?: string;
  /** Contexto de período, como a pessoa escreveu ("2026.2", "3º semestre"). */
  period?: string;
  disciplines: Array<{ code: string; name?: string }>;
  classes: Array<{ discipline: string; weekday: number; start: string; end?: string; room?: string }>;
  items: Array<{ title: string; date: string; discipline?: string; exam?: boolean }>;
};

export type StudyPlanResult =
  | { ok: true; sourceId: string; created: boolean; disciplines: number; classes: number; items: number }
  | { ok: false; error: string; candidates?: Array<{ id: string; title: string }> };

/**
 * Resolve o Estudos desta conta pelos mesmos três caminhos da Grade: nenhum → cria; um → reutiliza;
 * vários → devolve os nomes para o modelo perguntar. Escolher o primeiro seria escolher por sorteio.
 */
async function prepareStudySource(
  env: Env,
  userId: string,
  options: { sourceId?: string; title?: string; locale?: string; config: Record<string, unknown> },
): Promise<StructureResolution> {
  const rows = await env.DB.prepare(
    "SELECT id, user_id, title, title_enc, enc FROM sources WHERE user_id = ?1 AND type = 'planner' ORDER BY position",
  )
    .bind(userId)
    .all<{ id: string; user_id: string; title: string; title_enc: string | null; enc: number }>();

  if (options.sourceId) {
    const chosen = rows.results.find((row) => row.id === options.sourceId);
    return chosen ? { ok: true, sourceId: chosen.id, created: false } : { ok: false, error: "not_found" };
  }
  if (rows.results.length === 1) return { ok: true, sourceId: rows.results[0]!.id, created: false };
  if (rows.results.length > 1) {
    const candidates = await Promise.all(
      rows.results.map(async (row) => ({
        id: row.id,
        title: await decryptTitle(env.DB, env, "sources", row),
      })),
    );
    return { ok: false, error: "ambiguous_source", candidates };
  }

  const created = await prepareSourceCreate(env, userId, {
    type: "planner",
    title: options.title?.trim() || STUDY_TITLE[assistantLanguageOf(options.locale)],
    config: options.config,
  });
  if (!created.ok) return { ok: false, error: "limit_reached" };
  return { ok: true, sourceId: created.sourceId, created: true, creation: created.statements };
}

/** A CHAVE da disciplina é derivada do CÓDIGO que a pessoa escreveu, nunca de um id aleatório: é
 *  ela que liga aula e item datado à matéria, e um id opaco tornaria o vínculo impossível de
 *  reconferir. O RÓTULO continua sendo o texto dela, intacto (proveniência). */
function disciplineKey(code: string): string {
  const slug = code
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
  return slug || "d";
}

/**
 * Cadastra um SEMESTRE INTEIRO numa fonte Estudos: disciplinas, grade semanal e itens datados.
 *
 * Tudo pelos comandos canônicos: `mutatePlannerConfig` (a mesma regra da tela, via
 * `applyPlannerMutations`) e `prepareSourceItemCreateBatch` (o mesmo caminho de
 * `POST /sources/:id/items`, que resolve acesso, limite, posição e cifra — e resolve a DEK UMA vez
 * para o lote inteiro). Nenhum SQL do Planner é replicado aqui.
 *
 * VALIDA ANTES DE CRIAR: o lote inteiro é aplicado sobre um config vazio em memória primeiro. Sem
 * isso, uma faixa de horário impossível deixaria uma fonte Estudos órfã na conta e responderia
 * "nada foi gravado" — o defeito que a Grade já teve.
 */
export async function writeStudyPlan(
  env: Env,
  userId: string,
  input: StudyPlanInput,
  locale?: string,
  receiptKey?: string,
): Promise<StudyPlanResult> {
  if (input.items.length > LIMITS.itemsPerSource) return { ok: false, error: "limit_reached" };
  const keyOf = new Map<string, string>();
  const mutations: PlannerConfigMutation[] = [];
  const declareDiscipline = (code: string, name?: string) => {
    if (keyOf.has(code)) return;
    const key = disciplineKey(code);
    keyOf.set(code, key);
    mutations.push({
      op: "add_discipline",
      discipline: {
        key,
        // O RÓTULO é o texto da pessoa: o nome quando ela deu um, senão o próprio código. "GEO"
        // continua "GEO" — expandir para "Geografia" foi o defeito que a proveniência fechou.
        label: (name?.trim() || code.trim()).slice(0, 80),
        color: DISCIPLINE_PALETTE[keyOf.size % DISCIPLINE_PALETTE.length]!,
      },
    });
  };
  for (const discipline of input.disciplines) declareDiscipline(discipline.code, discipline.name);
  for (const [index, slot] of input.classes.entries()) {
    // Aula de uma disciplina que não veio na lista: a disciplina nasce junto, com o código como
    // rótulo. Recusar seria transformar um esquecimento da pessoa em pacote pela metade.
    declareDiscipline(slot.discipline);
    mutations.push({
      op: "add_class",
      slot: {
        id: `a${index}-${crypto.randomUUID().slice(0, 8)}`,
        discipline: keyOf.get(slot.discipline)!,
        weekday: slot.weekday,
        start: slot.start,
        end: slot.end ?? "",
        room: (slot.room ?? "").slice(0, 80),
      },
    });
  }
  if (input.period?.trim()) {
    mutations.push({
      op: "set_study",
      study_unit: "discipline",
      study_unit_custom: "",
      study_period: "custom",
      study_period_custom: input.period.trim().slice(0, 80),
    });
  }

  let candidate: Record<string, unknown> = { disciplines: [], classes: [] };
  for (const mutation of mutations) {
    const checked = mutatePlannerConfig(candidate, mutation);
    if (!checked.ok) return { ok: false, error: checked.error };
    candidate = checked.config;
  }

  const resolved = await prepareStudySource(env, userId, {
    sourceId: input.source_id,
    title: input.title,
    locale,
    config: candidate,
  });
  if (!resolved.ok) {
    return resolved.error === "ambiguous_source"
      ? { ok: false, error: resolved.error, candidates: resolved.candidates }
      : { ok: false, error: resolved.error };
  }

  const items = input.items.map((item) => ({
    kind: "study",
    title: item.title,
    payload: {
      date: item.date,
      discipline: item.discipline ? (keyOf.get(item.discipline) ?? disciplineKey(item.discipline)) : "",
      exam: item.exam === true,
    },
  }));
  if (resolved.creation) {
    const prepared = await prepareSourceItemInserts(
      env,
      { actorId: userId, ownerId: userId, sourceId: resolved.sourceId, firstPosition: 0 },
      items,
    );
    await env.DB.batch([
      ...resolved.creation,
      ...prepared.statements,
      ...structureReceipt(env, userId, resolved.sourceId, "upsert_study_plan", receiptKey),
      ...(mutations.length
        ? [
            env.DB.prepare("UPDATE sources SET config_version=1 WHERE id=?1 AND user_id=?2").bind(
              resolved.sourceId,
              userId,
            ),
          ]
        : []),
    ]);
  } else {
    const applied = await applyPlannerMutations(env, userId, resolved.sourceId, mutations, async (condition) => {
      const prepared = items.length
        ? await prepareSourceItemCreateBatch(env, userId, resolved.sourceId, items, condition)
        : { ok: true as const, statements: [] };
      if (!prepared.ok) return prepared;
      return {
        ok: true,
        statements: [
          ...prepared.statements,
          ...structureReceipt(env, userId, resolved.sourceId, "upsert_study_plan", receiptKey, condition),
        ],
      };
    });
    if (!applied.ok) return applied;
  }

  return {
    ok: true,
    sourceId: resolved.sourceId,
    created: resolved.created,
    disciplines: keyOf.size,
    classes: input.classes.length,
    items: items.length,
  };
}

function structureReceipt(
  env: Env,
  userId: string,
  sourceId: string,
  tool: "upsert_study_plan" | "upsert_timetable_slots",
  key?: string,
  condition?: SourceVersionCondition,
): D1PreparedStatement[] {
  if (!key) return [];
  return [
    env.DB.prepare(
      `INSERT INTO assistant_mutations (user_id,idempotency_key,tool_name,resource_id)
     SELECT ?1,?2,?3,?4${condition ? ` WHERE ${condition.sql}` : ""}`,
    ).bind(userId, key, tool, sourceId, ...(condition?.values ?? [])),
  ];
}
