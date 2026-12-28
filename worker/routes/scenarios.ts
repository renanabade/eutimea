// worker/routes/scenarios.ts — ROTINAS TROCÁVEIS (perfis de rotina). Escopo user_id em todo query.
// "Rotina 1" é IMPLÍCITA (scenario_id NULL / active NULL) e nunca tem linha aqui — a lista devolve só
// as rotinas EXTRAS que a pessoa criou. Trocar a ativa é uma lente; nada de fonte se move (o cliente
// filtra, igual ao `hidden`). Apagar uma rotina devolve as fontes exclusivas dela pra Rotina 1 (NULL).

import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings, Env } from "../env";
import {
  decryptTitle,
  encryptTitle,
  decryptItemFields,
  encryptItemFields,
  decryptName,
  encryptName,
  decryptSectionLabels,
  encryptSectionLabels,
  newSectionId,
  decoratePlannerForClient,
  encryptPlannerConfigForWrite,
} from "../lib/sourceCrypto";
import { createScenarioSchema, renameScenarioSchema, setActiveScenarioSchema } from "../../shared/schemas";
import { GLOBAL_SCENARIO_TYPES } from "../../shared/types";
import { LIMITS } from "../../shared/limits";
import { remapClonedSectionLinks } from "../sources/links";

const pad = (n: number) => String(n).padStart(2, "0");
const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + n);
  return isoOf(d);
};
const safeParse = (s: string): Record<string, unknown> => {
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return {};
  }
};
// Grava planner materializado na conta REAL (POST / clonando 'duplicate') — sem palpite
// de UTC: um chute errado materializaria prazos no dia errado, silenciosamente, dentro de dado
// que a pessoa passa a possuir. O cliente (src/lib/scenarios.ts useCreateScenario) sempre manda
// `today`; ausência aqui é 422 explícito ("today_required"), nunca um chute virando dado real.
const todayOf = (c: { req: { valid: (k: "json") => { today?: string } } }): string | null => {
  const t = c.req.valid("json").today;
  return t && /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null;
};

// 0023: as colunas da cifra viajam junto (todo SELECT aqui é `SELECT *`) porque o clone precisa
// DECIFRAR na origem antes de recifrar no destino — ver cloneStmts.
interface SrcRow {
  id: string;
  user_id: string;
  type: string;
  title: string;
  icon: string | null;
  color: string | null;
  config_json: string;
  position: number;
  scenario_id: string | null;
  title_enc: string | null;
  enc: number;
  // 0025: seções de Tarefas por ID — viajam junto (SELECT * sempre) pro clone decifrar o rótulo na
  // ORIGEM (ver cloneStmts).
  sections_conv: number;
  sections_enc: number;
  sections_label_json: string | null;
  sections_label_enc: string | null;
  planner_conv: number;
  planner_enc: number;
  planner_text_json: string | null;
  planner_text_enc: string | null;
}
interface ItRow {
  id: string;
  source_id: string;
  user_id: string;
  kind: string | null;
  title: string;
  payload_json: string;
  position: number;
  title_enc: string | null;
  payload_enc: string | null;
  enc: number;
}
interface CatLink {
  source_id: string;
  category_id: string;
  position: number;
}

export const scenarioRoutes = new Hono<AppBindings>();

/** Clona um conjunto de fontes (+ itens + vínculos de Área) pra conta do usuário, carimbando a
 *  rotina toScenario. Pula tipos GLOBAIS (calendar/note — sao globais, não pertencem a uma rotina)
 *  e materializa datas de planner (dayOffset→data).
 *
 *  Áreas: `categories` NÃO tem scenario_id — Área é global à conta e atravessa as rotinas, então
 *  os vínculos são recriados apontando pra MESMA Área. Sem isto a fonte
 *  duplicada nascia solta na raiz e a rotina nova saía desorganizada — a promessa do recurso é
 *  justamente "a mesma rotina, outra lente". */
async function cloneStmts(
  db: D1Database,
  env: Env,
  srcs: SrcRow[],
  itemsBySrc: Map<string, ItRow[]>,
  toUserId: string,
  toScenario: string,
  today: string,
  links: CatLink[] = [],
) {
  const stmts: D1PreparedStatement[] = [];
  const srcMap = new Map<string, string>();
  const nextPos = srcs.length;
  // Reserva todos os IDs antes de serializar qualquer config. Um quadro pode apontar para uma
  // fonte que aparece depois dele em `srcs`; montar o mapa dentro do loop tornava o resultado
  // dependente de `position` e deixava o valor antigo em section_source_links.
  const cloneableSources = srcs.filter((source) => !GLOBAL_SCENARIO_TYPES.includes(source.type as never));
  for (const source of cloneableSources) srcMap.set(source.id, crypto.randomUUID());
  // 0023 · clonar com cifra: NUNCA copiar `title_enc` pro id novo. O AAD do payload amarra o
  // ciphertext a `<rowId>:<campo>:1`, então o mesmo blob numa linha de id diferente é indecifrável.
  // E copiar `title` cru também não serve: na linha cifrada ele está VAZIO (o texto mora no _enc).
  // O caminho certo é decifrar na ORIGEM (DEK do dono de lá — `s.user_id`/`it.user_id`) e recifrar
  // no DESTINO (DEK de `toUserId`, id novo). `for...of` porque
  // isso é assíncrono — o `forEach` de antes não sabia esperar.
  for (const s of cloneableSources) {
    const newId = srcMap.get(s.id)!;
    const sourceConfig =
      s.type === "planner" || s.type === "timetable" || s.planner_conv === 1
        ? await decoratePlannerForClient(db, env, "sources", s, safeParse(s.config_json))
        : safeParse(s.config_json);
    let config = sourceConfig;
    if (Array.isArray(config.disciplines)) {
      config.disciplines = (config.disciplines as Record<string, unknown>[]).map((d) => {
        if (typeof d.dueOffset === "number") {
          const { dueOffset, ...rest } = d;
          return { ...rest, due: addDays(today, dueOffset as number) };
        }
        return d;
      });
    }
    // 0025 · Tarefas: o ID da seção não pode atravessar pra uma linha nova (chave de junção de uma
    // fonte que ainda não existia) — decifra o rótulo na ORIGEM (ou usa o próprio nome, se a fonte
    // de lá ainda é legada) e gera IDs NOVOS pro destino. A fonte clonada nasce SEMPRE convertida
    // (sections_conv=1) — nunca perpetua o formato legado numa linha nova, mesmo mode='duplicate'
    // clonando algo que a própria conta nunca converteu. `sectionIdMap` (nome/id-antigo → id-novo)
    // também corrige `payload.section` dos itens logo abaixo.
    let sectionIdMap: Map<string, string> | null = null;
    let sectionsEnc: { json: string | null; enc: string | null; encFlag: number } | null = null;
    if (Array.isArray(config.sections)) {
      const oldLabels = s.sections_conv === 1 ? await decryptSectionLabels(db, env, "sources", s) : null;
      const oldIds = (config.sections as unknown[]).filter((x): x is string => typeof x === "string");
      sectionIdMap = new Map();
      const newIds: string[] = [];
      const newLabels: Record<string, string> = {};
      for (const oldId of oldIds) {
        const label = oldLabels ? (oldLabels[oldId] ?? oldId) : oldId; // legado: id-antigo === o próprio rótulo
        const freshId = newSectionId();
        sectionIdMap.set(oldId, freshId);
        newIds.push(freshId);
        newLabels[freshId] = label;
      }
      config.sections = newIds;
      // Mesma conta (`duplicate`): alvo externo continua válido.
      remapClonedSectionLinks(config, sectionIdMap, srcMap, s.user_id === toUserId);
      sectionsEnc = await encryptSectionLabels(db, env, "sources", toUserId, newId, newLabels);
    }
    const plannerWrite =
      s.type === "planner" || s.type === "timetable" || s.planner_conv === 1
        ? await encryptPlannerConfigForWrite(db, env, "sources", toUserId, newId, config)
        : null;
    if (plannerWrite) config = plannerWrite.config;
    const srcPlainTitle = await decryptTitle(db, env, "sources", s);
    const srcEnc = await encryptTitle(db, env, "sources", toUserId, newId, srcPlainTitle);
    stmts.push(
      db
        .prepare(
          `INSERT INTO sources (id, user_id, type, title, icon, color, config_json, position, scenario_id, title_enc, enc,
                               sections_conv, sections_enc, sections_label_json, sections_label_enc,
                               planner_conv, planner_enc, planner_text_json, planner_text_enc)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19)`,
        )
        .bind(
          newId,
          toUserId,
          s.type,
          srcEnc.title,
          s.icon,
          s.color,
          JSON.stringify(config),
          s.position + nextPos,
          toScenario,
          srcEnc.titleEnc,
          srcEnc.enc,
          sectionIdMap ? 1 : 0,
          sectionsEnc?.encFlag ?? 0,
          sectionsEnc?.json ?? null,
          sectionsEnc?.enc ?? null,
          plannerWrite?.plannerConv ?? 0,
          plannerWrite?.plannerEnc ?? 0,
          plannerWrite?.plannerTextJson ?? null,
          plannerWrite?.plannerTextEnc ?? null,
        ),
    );
    for (const it of itemsBySrc.get(s.id) ?? []) {
      const plain = await decryptItemFields(db, env, it, safeParse(it.payload_json));
      const payload = plain.payload;
      if (typeof payload.dayOffset === "number") {
        payload.date = addDays(today, payload.dayOffset);
        delete payload.dayOffset;
      }
      // 0025: payload.section aponta pra uma seção — remapeia pro id NOVO da fonte clonada.
      if (sectionIdMap && typeof payload.section === "string" && sectionIdMap.has(payload.section)) {
        payload.section = sectionIdMap.get(payload.section);
      }
      const itemId = crypto.randomUUID();
      const itemTitle = plain.title;
      const itEnc = await encryptItemFields(db, env, toUserId, itemId, itemTitle, payload);
      stmts.push(
        db
          .prepare(
            "INSERT INTO source_items (id, source_id, user_id, kind, title, payload_json, position, title_enc, payload_enc, enc) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
          )
          .bind(
            itemId,
            newId,
            toUserId,
            it.kind,
            itEnc.title,
            itEnc.payloadJson,
            it.position,
            itEnc.titleEnc,
            itEnc.payloadEnc,
            itEnc.enc,
          ),
      );
    }
  }
  // vínculos fonte↔Área — só os das fontes que de fato foram clonadas (globais ficaram de fora).
  for (const l of links) {
    const newSrc = srcMap.get(l.source_id);
    // mesma conta: a Área é a mesma linha, aponta direto pro id original.
    const newCat = l.category_id;
    if (newSrc && newCat) {
      stmts.push(
        db
          .prepare("INSERT INTO source_categories (source_id, category_id, position) VALUES (?1,?2,?3)")
          .bind(newSrc, newCat, l.position),
      );
    }
  }
  return { stmts, srcMap };
}

async function fetchWithItems(db: D1Database, userId: string, scenarioFilter: string | null) {
  // scenarioFilter: null = a Rotina 1 base (scenario_id IS NULL); string = aquela rotina.
  const srcRes = await db
    .prepare("SELECT * FROM sources WHERE user_id = ?1 AND hidden = 0 AND scenario_id IS ?2 ORDER BY position")
    .bind(userId, scenarioFilter)
    .all<SrcRow>();
  const srcs = srcRes.results;
  const itemsBySrc = new Map<string, ItRow[]>();
  if (srcs.length) {
    // Subquery contra AS MESMAS fontes (mesmo user_id + scenario) em vez de um placeholder por id:
    // com LIMITS.sources = 200 uma lista de ids estouraria o teto de ~100 parâmetros do D1 (→ 500).
    // A subquery é equivalente (o `srcs` acima já é esse conjunto) e não liga nenhum id — sem teto.
    const itRes = await db
      .prepare(
        `SELECT * FROM source_items
       WHERE user_id = ?1 AND hidden = 0
         AND source_id IN (SELECT id FROM sources WHERE user_id = ?1 AND hidden = 0 AND scenario_id IS ?2)
       ORDER BY position`,
      )
      .bind(userId, scenarioFilter)
      .all<ItRow>();
    for (const it of itRes.results) {
      const l = itemsBySrc.get(it.source_id) ?? [];
      l.push(it);
      itemsBySrc.set(it.source_id, l);
    }
  }
  // vínculos com Área das MESMAS fontes — mesma subquery, pelo mesmo motivo (teto de params do D1).
  const linkRes = srcs.length
    ? await db
        .prepare(
          `SELECT sc.source_id, sc.category_id, sc.position FROM source_categories sc
         WHERE sc.source_id IN (SELECT id FROM sources WHERE user_id = ?1 AND hidden = 0 AND scenario_id IS ?2)`,
        )
        .bind(userId, scenarioFilter)
        .all<CatLink>()
    : null;
  return { srcs, itemsBySrc, links: linkRes?.results ?? [] };
}

// GET / — as rotinas EXTRAS do usuário (a Rotina 1 base é implícita, não listada aqui).
scenarioRoutes.get("/", async (c) => {
  const userId = c.var.userId;
  const rows = await c.env.DB.prepare(
    "SELECT id, user_id, name, name_enc, enc, position FROM scenarios WHERE user_id = ?1 ORDER BY position",
  )
    .bind(userId)
    .all<{ id: string; user_id: string; name: string; name_enc: string | null; enc: number; position: number }>();
  // 0023: nome é Classe C — decifra por linha (mesmo adaptador title/title_enc de categories.ts).
  const scenarios = await Promise.all(
    rows.results.map(async (r) => ({
      id: r.id,
      user_id: r.user_id,
      position: r.position,
      name: await decryptName(c.env.DB, c.env, "scenarios", {
        id: r.id,
        user_id: r.user_id,
        title: r.name,
        title_enc: r.name_enc,
        enc: r.enc,
      }),
    })),
  );
  return c.json({ scenarios });
});

// POST / — cria uma rotina (blank | duplicate) e a torna ATIVA.
scenarioRoutes.post("/", zValidator("json", createScenarioSchema), async (c) => {
  const userId = c.var.userId;
  const { name, mode } = c.req.valid("json");
  const today = todayOf(c);
  if (!today) return c.json({ error: "today_required" }, 422);

  const agg = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n, COALESCE(MAX(position) + 1, 0) AS pos FROM scenarios WHERE user_id = ?1",
  )
    .bind(userId)
    .first<{ n: number; pos: number }>();
  if ((agg?.n ?? 0) >= LIMITS.scenarios) return c.json({ error: "limit_reached", limit: "scenarios" }, 422);

  const scenId = crypto.randomUUID();
  // 0023: nome da rotina é Classe C — nasce cifrado se a cifra está ligada.
  const nameEnc = await encryptName(c.env.DB, c.env, "scenarios", userId, scenId, name.trim());
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      "INSERT INTO scenarios (id, user_id, name, position, name_enc, enc) VALUES (?1,?2,?3,?4,?5,?6)",
    ).bind(scenId, userId, nameEnc.title, agg?.pos ?? 0, nameEnc.titleEnc, nameEnc.enc),
  ];

  if (mode === "duplicate") {
    // clona a rotina ATIVA atual (as fontes que a pessoa vê agora), com as Áreas em que elas moram.
    // Os vínculos apontam pras MESMAS Áreas (que são globais à conta).
    const u = await c.env.DB.prepare("SELECT active_scenario_id FROM users WHERE id = ?1")
      .bind(userId)
      .first<{ active_scenario_id: string | null }>();
    const { srcs, itemsBySrc, links } = await fetchWithItems(c.env.DB, userId, u?.active_scenario_id ?? null);
    const { stmts: cloneS } = await cloneStmts(c.env.DB, c.env, srcs, itemsBySrc, userId, scenId, today, links);
    stmts.push(...cloneS);
  }
  // 'blank' não clona nada — a rotina nasce vazia (o Hoje frio = "montar a de viagem")

  stmts.push(c.env.DB.prepare("UPDATE users SET active_scenario_id = ?1 WHERE id = ?2").bind(scenId, userId));
  await c.env.DB.batch(stmts);
  return c.json({ scenario: { id: scenId, user_id: userId, name: name.trim(), position: agg?.pos ?? 0 } }, 201);
});

// PATCH /:id — renomear.
scenarioRoutes.patch("/:id", zValidator("json", renameScenarioSchema), async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");
  const { name } = c.req.valid("json");
  // 0023: renomear troca o nome inteiro — re-cifra os 3 campos juntos (mesmo pacto de categories.ts).
  const nameEnc = await encryptName(c.env.DB, c.env, "scenarios", userId, id, name.trim());
  const r = await c.env.DB.prepare(
    "UPDATE scenarios SET name = ?1, name_enc = ?2, enc = ?3 WHERE id = ?4 AND user_id = ?5",
  )
    .bind(nameEnc.title, nameEnc.titleEnc, nameEnc.enc, id, userId)
    .run();
  if (!r.meta.changes) return c.json({ error: "not_found" }, 404);
  return c.json({ id, name: name.trim() });
});

// DELETE /:id — apaga a rotina. As fontes EXCLUSIVAS dela VOLTAM pra Rotina 1 (scenario_id = NULL),
// nada some (regra dura de deploy-safety). Se era a ativa, volta pra Rotina 1.
scenarioRoutes.delete("/:id", async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");
  const owns = await c.env.DB.prepare("SELECT 1 FROM scenarios WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .first();
  if (!owns) return c.json({ error: "not_found" }, 404);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE sources SET scenario_id = NULL WHERE user_id = ?1 AND scenario_id = ?2").bind(userId, id),
    c.env.DB.prepare("UPDATE users SET active_scenario_id = NULL WHERE id = ?1 AND active_scenario_id = ?2").bind(
      userId,
      id,
    ),
    c.env.DB.prepare("DELETE FROM scenarios WHERE id = ?1 AND user_id = ?2").bind(id, userId),
  ]);
  return c.json({ deleted: true });
});

// PATCH /active — troca a rotina ATIVA (null = Rotina 1). Valida que a rotina é do usuário.
scenarioRoutes.patch("/active/set", zValidator("json", setActiveScenarioSchema), async (c) => {
  const userId = c.var.userId;
  const { scenario_id } = c.req.valid("json");
  if (scenario_id !== null) {
    const owns = await c.env.DB.prepare("SELECT 1 FROM scenarios WHERE id = ?1 AND user_id = ?2")
      .bind(scenario_id, userId)
      .first();
    if (!owns) return c.json({ error: "not_found" }, 404);
  }
  await c.env.DB.prepare("UPDATE users SET active_scenario_id = ?1 WHERE id = ?2").bind(scenario_id, userId).run();
  return c.json({ active_scenario_id: scenario_id });
});
