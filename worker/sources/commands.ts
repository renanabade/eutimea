// worker/sources/commands.ts — CRIAR UMA FONTE, num lugar só.
//
// Esta lógica nasceu dentro de `POST /api/sources` e ficou lá: singleton por rotina, teto de fontes,
// carimbo de cenário, posição, cifra de título, cifra de rótulo de seção e cifra do texto do
// planner. Nada disso é "detalhe da rota" — é o que significa criar uma fonte neste produto.
//
// Ela sai daqui agora porque o Assistente passou a precisar criar a estrutura correta quando ela não
// existe (uma Grade, quando a pessoa manda a grade da faculdade numa conta vazia). A alternativa
// seria uma segunda implementação dentro do Assistente — e uma segunda implementação de cifra e de
// limite é a forma mais previsível de um dos dois envelhecer sem ninguém ver.
//
// O que NÃO mora aqui: montar a resposta HTTP da rota (itens, categorias decoradas, decoração de
// config para o cliente). Isso é apresentação, e continua na rota.

import type { Env } from "../env";
import { sourceAccess } from "../lib/access";
import { GLOBAL_SCENARIO_TYPES, type SourceType } from "../../shared/types";
import { SINGLETON_TYPES } from "../../shared/templates";
import { LIMITS } from "../../shared/limits";
import {
  encryptTitle,
  encryptSectionsForWrite,
  encryptPlannerConfigForWrite,
  decoratePlannerForClient,
  type PlannerTextRow,
} from "../lib/sourceCrypto";
import { mutateTimetableConfig } from "../../shared/timetableConfig";
import { mutatePlannerConfig } from "../../shared/plannerConfig";
import type { PlannerConfigMutation, TimetableConfigMutation, UpdateSource } from "../../shared/schemas";

export type CreateSourceCommandInput = {
  id?: string;
  type: SourceType;
  title: string;
  icon?: string | null;
  color?: string | null;
  config?: Record<string, unknown>;
  categoryIds?: string[];
};

export type CreateSourceCommandResult =
  | {
      ok: true;
      sourceId: string;
      position: number;
      scenarioId: string | null;
      deduped: false;
      /** O que a cifra fez com a config — a rota precisa disso para devolver ao cliente a config
       *  decorada, exatamente como antes. É o único vazamento de detalhe interno neste contrato, e
       *  existe para não mudar a resposta de uma rota que a UI inteira consome. */
      plannerEncrypted: boolean;
      sectionsConfig: Record<string, unknown> | null;
      sectionsFields: {
        sections_conv: number;
        sections_enc: number;
        sections_label_json: string | null;
        sections_label_enc: string | null;
      } | null;
    }
  /** Tipo singleton que já existia nesta rotina: devolve o existente, sem criar. */
  | { ok: true; sourceId: string; deduped: true }
  | { ok: false; error: "limit_reached" };

/**
 * Cria a fonte com todas as regras do produto aplicadas. Idempotente para os tipos singleton (Ritmo,
 * Tarefas, Sorteio): pedir de novo devolve o que já existe, na rotina em que ele nasceria.
 */
export async function createSourceCommand(
  env: Env,
  userId: string,
  input: CreateSourceCommandInput,
): Promise<CreateSourceCommandResult> {
  const prepared = await prepareSourceCreate(env, userId, input);
  if (!prepared.ok) return prepared;
  const { statements, ...result } = prepared;
  try {
    if (statements.length) await env.DB.batch(statements);
  } catch (error) {
    if (
      input.id &&
      (await env.DB.prepare("SELECT id FROM sources WHERE id=?1 AND user_id=?2").bind(input.id, userId).first())
    )
      return { ok: true, sourceId: input.id, deduped: true };
    throw error;
  }
  return result;
}

type PreparedSourceCreate =
  | (Extract<CreateSourceCommandResult, { ok: true }> & { statements: D1PreparedStatement[] })
  | Extract<CreateSourceCommandResult, { ok: false }>;

/** Prepares a source for a caller-owned batch, e.g. source + books + assistant receipt. */
export async function prepareSourceCreate(
  env: Env,
  userId: string,
  input: CreateSourceCommandInput,
): Promise<PreparedSourceCreate> {
  if (
    input.id &&
    (await env.DB.prepare("SELECT id FROM sources WHERE id=?1 AND user_id=?2").bind(input.id, userId).first())
  )
    return { ok: true, sourceId: input.id, deduped: true, statements: [] };
  const config = input.config ?? {};
  const categoryIds = input.categoryIds ?? [];

  // Rotina ATIVA: a fonte nova nasce carimbada nela (perfis de rotina). NULL = "Rotina 1" implícita.
  // Tipos GLOBAIS (calendar/note/timetable) nunca carimbam — aparecem em toda rotina.
  const owner = await env.DB.prepare("SELECT active_scenario_id FROM users WHERE id = ?1")
    .bind(userId)
    .first<{ active_scenario_id: string | null }>();
  const stampScenario = GLOBAL_SCENARIO_TYPES.includes(input.type) ? null : (owner?.active_scenario_id ?? null);

  if (SINGLETON_TYPES.includes(input.type)) {
    // Dedupe pela ROTINA em que a fonte NASCERIA: rhythm segue a rotina ativa; tipo global nasce com
    // scenario_id NULL, e o existente também é buscado por NULL.
    const existing = await env.DB.prepare(
      "SELECT id FROM sources WHERE user_id = ?1 AND type = ?2 AND scenario_id IS ?3 ORDER BY position LIMIT 1",
    )
      .bind(userId, input.type, stampScenario)
      .first<{ id: string }>();
    if (existing) return { ok: true, sourceId: existing.id, deduped: true, statements: [] };
  }

  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?1")
    .bind(userId)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= LIMITS.sources) return { ok: false, error: "limit_reached" };

  const next = await env.DB.prepare("SELECT COALESCE(MAX(position) + 1, 0) AS pos FROM sources WHERE user_id = ?1")
    .bind(userId)
    .first<{ pos: number }>();
  const position = next?.pos ?? 0;
  const id = input.id ?? crypto.randomUUID();

  // 0023 · cifra obrigatória e sem cerimônia: o título já nasce cifrado (regime 'server') se a cifra
  // está ligada — nunca guarda um instante de texto claro no banco.
  const titleEnc = await encryptTitle(env.DB, env, "sources", userId, id, input.title);
  const plannerWrite =
    input.type === "planner" ||
    input.type === "timetable" ||
    (input.type === "cycle" && Object.prototype.hasOwnProperty.call(config, "timetable"))
      ? await encryptPlannerConfigForWrite(env.DB, env, "sources", userId, id, config)
      : null;
  const configAfterPlanner = plannerWrite?.config ?? config;
  const sectionsWrite = await encryptSectionsForWrite(env.DB, env, "sources", userId, id, configAfterPlanner);
  const configForDb = sectionsWrite ? sectionsWrite.config : configAfterPlanner;

  const statements = [
    env.DB.prepare(
      `INSERT INTO sources (id, user_id, type, title, icon, color, config_json, position, scenario_id, title_enc, enc,
                          sections_conv, sections_enc, sections_label_json, sections_label_enc,
                          planner_conv, planner_enc, planner_text_json, planner_text_enc)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)`,
    ).bind(
      id,
      userId,
      input.type,
      titleEnc.title,
      input.icon ?? null,
      input.color ?? null,
      JSON.stringify(configForDb),
      position,
      stampScenario,
      titleEnc.titleEnc,
      titleEnc.enc,
      sectionsWrite?.sectionsConv ?? 0,
      sectionsWrite?.sectionsEnc ?? 0,
      sectionsWrite?.sectionsLabelJson ?? null,
      sectionsWrite?.sectionsLabelEnc ?? null,
      plannerWrite?.plannerConv ?? 0,
      plannerWrite?.plannerEnc ?? 0,
      plannerWrite?.plannerTextJson ?? null,
      plannerWrite?.plannerTextEnc ?? null,
    ),
  ];

  for (let index = 0; index < categoryIds.length; index += 1) {
    statements.push(
      env.DB.prepare(
        // Só vincula Área da própria conta: um id alheio é ignorado, como a atualização recusa.
        "INSERT OR IGNORE INTO source_categories (source_id, category_id, position) SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM categories WHERE id = ?2 AND user_id = ?4)",
      ).bind(id, categoryIds[index], index, userId),
    );
  }

  return {
    ok: true,
    sourceId: id,
    position,
    scenarioId: stampScenario,
    deduped: false,
    statements,
    plannerEncrypted: plannerWrite !== null,
    sectionsConfig: sectionsWrite ? sectionsWrite.config : null,
    sectionsFields: sectionsWrite
      ? {
          sections_conv: sectionsWrite.sectionsConv,
          sections_enc: sectionsWrite.sectionsEnc,
          sections_label_json: sectionsWrite.sectionsLabelJson,
          sections_label_enc: sectionsWrite.sectionsLabelEnc,
        }
      : null,
  };
}

export type TimetableCommandResult =
  { ok: true; config: Record<string, unknown>; configVersion: number } | { ok: false; error: string };

function safeConfig(value: string | null): Record<string, unknown> {
  try {
    return value ? (JSON.parse(value) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export type SourceVersionCondition = { sql: string; values: [string, string, number] };
type BeforeConfigWrite = (
  condition: SourceVersionCondition,
) => Promise<{ ok: true; statements: D1PreparedStatement[] } | { ok: false; error: string }>;

async function commitSourceConfig(
  env: Env,
  userId: string,
  sourceId: string,
  version: number,
  config: Record<string, unknown>,
  beforeWrite?: BeforeConfigWrite,
): Promise<PlannerCommandResult> {
  const encoded = await encryptPlannerConfigForWrite(env.DB, env, "sources", userId, sourceId, config);
  const condition: SourceVersionCondition = {
    sql: "EXISTS (SELECT 1 FROM sources WHERE id=? AND user_id=? AND config_version=?)",
    values: [sourceId, userId, version],
  };
  const related = beforeWrite ? await beforeWrite(condition) : { ok: true as const, statements: [] };
  if (!related.ok) return related;
  const update = env.DB.prepare(
    `UPDATE sources SET config_json=?1, planner_conv=?2, planner_enc=?3,
     planner_text_json=?4, planner_text_enc=?5,
      config_version=config_version+1, updated_at=datetime('now')
     WHERE id=?6 AND user_id=?7 AND config_version=?8
     RETURNING id, config_version`,
  ).bind(
    JSON.stringify(encoded.config),
    encoded.plannerConv,
    encoded.plannerEnc,
    encoded.plannerTextJson,
    encoded.plannerTextEnc,
    sourceId,
    userId,
    version,
  );
  // Related INSERTs use the same version guard BEFORE the version changes. A stale snapshot
  // makes every write a no-op; a statement failure rolls the entire batch back.
  const written = await env.DB.batch([...related.statements, update]);
  // D1 may report the last write performed by an AFTER trigger in meta.changes. Cycle sources
  // have a sync trigger, so the returned row is the reliable proof that this guarded UPDATE won.
  return written[written.length - 1]!.results.length === 1
    ? { ok: true, config, configVersion: version + 1 }
    : { ok: false, error: "conflict" };
}

/**
 * Aplica mutações de GRADE sobre o config mais novo lido do banco, com concorrência otimista.
 *
 * Aceita uma LISTA porque a diferença entre "cadastre minha grade" e "adicione uma aula" é só
 * quantas linhas vêm juntas: dobrar a grade inteira numa leitura e uma escrita evita N ciclos de
 * leitura/escrita e N conflitos de versão. A rota HTTP passa uma mutação só e nada muda para ela.
 *
 * A regra de negócio continua inteira em `shared/timetableConfig.ts` (mesma função que a rota
 * sempre usou): faixa de horário inválida, dia de ciclo fora do intervalo, id duplicado e teto de
 * slots são recusados lá, não aqui, e não numa segunda validação do Assistente.
 */
export async function applyTimetableMutations(
  env: Env,
  userId: string,
  sourceId: string,
  mutations: readonly TimetableConfigMutation[],
  beforeWrite?: BeforeConfigWrite,
  expectedConfigVersion?: number,
): Promise<TimetableCommandResult> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const row = await env.DB.prepare(
      "SELECT * FROM sources WHERE id = ?1 AND user_id = ?2 AND type IN ('cycle','timetable')",
    )
      .bind(sourceId, userId)
      .first<{
        id: string;
        user_id: string;
        config_json: string;
        config_version: number;
        planner_conv: number;
        planner_enc: number;
        planner_text_json: string | null;
        planner_text_enc: string | null;
      }>();
    if (!row) return { ok: false, error: "not_found" };
    if (expectedConfigVersion !== undefined && row.config_version !== expectedConfigVersion)
      return { ok: false, error: "conflict" };

    let config = await decoratePlannerForClient(env.DB, env, "sources", row, safeConfig(row.config_json));
    for (const mutation of mutations) {
      const result = mutateTimetableConfig(config, mutation);
      if (!result.ok) return { ok: false, error: result.error };
      config = result.config;
    }

    const written = await commitSourceConfig(env, userId, sourceId, row.config_version, config, beforeWrite);
    if (written.ok || written.error !== "conflict") return written;
    if (expectedConfigVersion !== undefined) return written;
  }
  return { ok: false, error: "conflict" };
}

export type PlannerCommandResult =
  { ok: true; config: Record<string, unknown>; configVersion: number } | { ok: false; error: string };

/**
 * Aplica mutações do ESTUDOS sobre o config mais novo lido do banco, com concorrência otimista.
 *
 * Gêmea de `applyTimetableMutations`, e saiu da rota `PATCH /:id/planner-config` pelo mesmo motivo
 * que a de grade saiu: o Assistente passou a precisar cadastrar um semestre inteiro — disciplinas
 * mais aulas — e a alternativa seria uma segunda implementação da mesma regra dentro dele. A regra
 * continua inteira em `shared/plannerConfig.ts`; aqui mora só a leitura, a cifra e a versão.
 *
 * Aceita uma LISTA porque um pacote acadêmico são dezenas de mutações que precisam caber numa
 * leitura e numa escrita — N ciclos seriam N conflitos de versão e N releituras de config cifrado.
 */
export async function applyPlannerMutations(
  env: Env,
  userId: string,
  sourceId: string,
  mutations: readonly PlannerConfigMutation[],
  beforeWrite?: BeforeConfigWrite,
  expectedConfigVersion?: number,
): Promise<PlannerCommandResult> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const row = await env.DB.prepare("SELECT * FROM sources WHERE id = ?1 AND user_id = ?2 AND type = 'planner'")
      .bind(sourceId, userId)
      .first<{
        id: string;
        user_id: string;
        config_json: string;
        config_version: number;
        planner_conv: number;
        planner_enc: number;
        planner_text_json: string | null;
        planner_text_enc: string | null;
      }>();
    if (!row) return { ok: false, error: "not_found" };
    if (expectedConfigVersion !== undefined && row.config_version !== expectedConfigVersion)
      return { ok: false, error: "conflict" };

    let config = await decoratePlannerForClient(env.DB, env, "sources", row, safeConfig(row.config_json));
    for (const mutation of mutations) {
      const result = mutatePlannerConfig(config, mutation);
      if (!result.ok) return { ok: false, error: result.error };
      config = result.config;
    }

    const written = await commitSourceConfig(env, userId, sourceId, row.config_version, config, beforeWrite);
    if (written.ok || written.error !== "conflict") return written;
    if (expectedConfigVersion !== undefined) return written;
  }
  return { ok: false, error: "conflict" };
}

/** Updates owner-controlled source fields; HTTP and assistant share the same rules. */
export async function updateSourceCommand(
  env: Env,
  userId: string,
  srcId: string,
  body: UpdateSource,
  commit: (statements: D1PreparedStatement[]) => Promise<unknown> = (statements) => env.DB.batch(statements),
): Promise<{ ok: true } | { ok: false; error: "not_found" | "narrow_mutation_required" | "invalid_scenario" }> {
  // Reconfigurar/renomear/reordenar/ocultar a fonte é do DONO. Membro passa por sourceAccess
  // mas não é 'owner' → not_found (não pode alterar a fonte da casa).
  const access = await sourceAccess(env.DB, srcId, userId);
  if (!access || access.role !== "owner") return { ok: false, error: "not_found" };
  for (const categoryId of body.category_ids ?? []) {
    if (
      !(await env.DB.prepare("SELECT id FROM categories WHERE id=?1 AND user_id=?2").bind(categoryId, userId).first())
    )
      return { ok: false, error: "not_found" };
  }

  const sets: string[] = ["updated_at = datetime('now')"];
  const vals: unknown[] = [];
  let n = 1;

  if (body.title !== undefined) {
    // 0023: título troca inteiro (nunca "parcial") — sempre re-cifra os 3 campos juntos, nunca
    // deixa `enc` mentir sobre o que está de fato na coluna `title`.
    const t = await encryptTitle(env.DB, env, "sources", userId, srcId, body.title);
    sets.push(`title = ?${n}`);
    vals.push(t.title);
    n++;
    sets.push(`title_enc = ?${n}`);
    vals.push(t.titleEnc);
    n++;
    sets.push(`enc = ?${n}`);
    vals.push(t.enc);
    n++;
  }
  if (body.icon !== undefined) {
    sets.push(`icon = ?${n}`);
    vals.push(body.icon);
    n++;
  }
  if (body.color !== undefined) {
    sets.push(`color = ?${n}`);
    vals.push(body.color);
    n++;
  }
  if (body.position !== undefined) {
    sets.push(`position = ?${n}`);
    vals.push(body.position);
    n++;
  }
  if (body.archived !== undefined) {
    sets.push(body.archived ? "archived_at = COALESCE(archived_at,datetime('now'))" : "archived_at = NULL");
    sets.push(body.archived ? "hidden = 1" : "hidden = 0");
  } else if (body.hidden !== undefined) {
    sets.push(`hidden = CASE WHEN archived_at IS NOT NULL THEN 1 ELSE ?${n} END`);
    vals.push(body.hidden ? 1 : 0);
    n++;
  }
  if (body.config !== undefined) {
    const rowType = await env.DB.prepare("SELECT * FROM sources WHERE id = ?1 AND user_id = ?2")
      .bind(srcId, userId)
      .first<{ id: string; user_id: string; type: string; config_json: string } & PlannerTextRow>();
    if (rowType?.type === "planner" || rowType?.type === "timetable") {
      return { ok: false, error: "narrow_mutation_required" };
    }
    // 0025: se o config trouxer `sections` (Tarefas), separa o rótulo (Classe C) da estrutura
    // ANTES de gravar — o cliente manda [{id,label}] (mesmo pacto de shelves/disciplines); vira
    // sections=[ids] em claro + o mapa {id:label} cifrado à parte. Qualquer PATCH que toque
    // `config.sections` CONVERTE a fonte pro formato novo a partir de agora (sections_conv=1),
    // reaproveitando os ids que o cliente já tinha — é isso que torna "renomear" seguro (o id não
    // muda, só o rótulo no mapa) e "remover" limpo (o id que sumiu do array simplesmente não entra
    // no mapa novo). Config sem `sections` (a maioria dos tipos) não é afetado.
    // Uma Rotina pode ter grade. Se o config já usa o mapa cifrado ou traz a chave timetable,
    // qualquer ajuste estrutural (ex.: semanas do ciclo) recifra a grade junto, sem vazar rótulos.
    if (
      rowType?.type === "cycle" &&
      rowType.planner_conv !== 1 &&
      Object.prototype.hasOwnProperty.call(body.config, "timetable")
    ) {
      return { ok: false, error: "narrow_mutation_required" };
    }
    // A mutação larga da Rotina nunca escreve a grade: ao recifrar, preserva a versão atual
    // lida do D1. Assim salvar outro ajuste da Rotina não apaga um horário salvo em paralelo.
    const currentWithTimetable =
      rowType?.type === "cycle" && rowType.planner_conv === 1
        ? await decoratePlannerForClient(env.DB, env, "sources", rowType, safeConfig(rowType.config_json))
        : null;
    const configWithCurrentTimetable = currentWithTimetable
      ? { ...body.config, timetable: currentWithTimetable.timetable }
      : body.config;
    const timetableWrite =
      rowType?.type === "cycle" && rowType.planner_conv === 1
        ? await encryptPlannerConfigForWrite(env.DB, env, "sources", userId, srcId, configWithCurrentTimetable)
        : null;
    const configAfterTimetable = timetableWrite?.config ?? configWithCurrentTimetable;
    const sectionsWrite = await encryptSectionsForWrite(env.DB, env, "sources", userId, srcId, configAfterTimetable);
    const configToStore = sectionsWrite ? sectionsWrite.config : configAfterTimetable;
    sets.push(`config_json = ?${n}`);
    vals.push(JSON.stringify(configToStore));
    n++;
    if (timetableWrite) {
      sets.push(`planner_conv = ?${n}`);
      vals.push(timetableWrite.plannerConv);
      n++;
      sets.push(`planner_enc = ?${n}`);
      vals.push(timetableWrite.plannerEnc);
      n++;
      sets.push(`planner_text_json = ?${n}`);
      vals.push(timetableWrite.plannerTextJson);
      n++;
      sets.push(`planner_text_enc = ?${n}`);
      vals.push(timetableWrite.plannerTextEnc);
      n++;
    }
    if (sectionsWrite) {
      sets.push(`sections_conv = ?${n}`);
      vals.push(sectionsWrite.sectionsConv);
      n++;
      sets.push(`sections_enc = ?${n}`);
      vals.push(sectionsWrite.sectionsEnc);
      n++;
      sets.push(`sections_label_json = ?${n}`);
      vals.push(sectionsWrite.sectionsLabelJson);
      n++;
      sets.push(`sections_label_enc = ?${n}`);
      vals.push(sectionsWrite.sectionsLabelEnc);
      n++;
    }
  }
  // mover entre ROTINAS: valida que a rotina é do usuário (§9) antes de carimbar. null = Rotina 1.
  if (body.scenario_id !== undefined) {
    if (body.scenario_id !== null) {
      const ownsScen = await env.DB.prepare("SELECT 1 FROM scenarios WHERE id = ?1 AND user_id = ?2")
        .bind(body.scenario_id, userId)
        .first();
      if (!ownsScen) return { ok: false, error: "invalid_scenario" };
    }
    sets.push(`scenario_id = ?${n}`);
    vals.push(body.scenario_id);
    n++;
  }

  const statements = [
    env.DB.prepare(`UPDATE sources SET ${sets.join(", ")} WHERE id = ?${n} AND user_id = ?${n + 1}`).bind(
      ...vals,
      srcId,
      userId,
    ),
  ];

  if (body.category_ids !== undefined) {
    statements.push(env.DB.prepare("DELETE FROM source_categories WHERE source_id = ?1").bind(srcId));
    for (let i = 0; i < body.category_ids.length; i++) {
      statements.push(
        env.DB.prepare(
          "INSERT OR IGNORE INTO source_categories (source_id, category_id, position) VALUES (?1, ?2, ?3)",
        ).bind(srcId, body.category_ids[i], i),
      );
    }
  }
  // Metadata and category membership describe one change; any failed statement rolls it all back.
  await commit(statements);

  return { ok: true };
}
