// worker/lib/backfill.ts — backfillUser: converte pra cifrado TODA a Classe C ainda em claro
// (enc=0) de UMA conta (docs/ENCRYPTION.md, item D da revisão de segurança pré-produção).
//
// Função PURA (só recebe db/env/userId, sem depender de Hono/Context) — testável como unidade
// (tests/backfillUser.test.ts) e reusável por DOIS chamadores sem duplicar a lógica:
//   • worker/routes/encBackfill.ts — POST /api/enc/backfill, escopado à conta logada.
//   • worker/workflows/cryptoBackfill.ts — o Workflow que itera TODAS as contas (disparável só
//     pelo CLI, `wrangler workflows trigger`, sem rota HTTP administrativa).
//
// Mesmo padrão de sempre em cada tabela: lote fixo, guarda `WHERE enc = 0` no UPDATE (sem corrida
// — o Worker é o ÚNICO escritor de conteúdo; uma linha tocada por outra requisição nesse meio-tempo
// já está enc=1 e o UPDATE simplesmente não a encontra), escopado por user_id (CONTRACTS §9),
// RETOMÁVEL (quem chama repete até `remaining` chegar a 0 — cada chamada é idempotente e um lote
// pequeno o bastante pra caber no teto de 30s do D1 / CPU do Worker).

import type { Env } from "../env";
import { getOrCreateDek, encryptField } from "./contentCrypto";
import {
  encryptTitle,
  encryptName,
  encryptItemFields,
  encryptSectionLabels,
  encryptPlannerConfigForWrite,
  newSectionId,
} from "./sourceCrypto";

const BATCH = 25;

const safeParse = (s: string): Record<string, unknown> => {
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return {};
  }
};

export interface BackfillResult {
  converted: number;
  remaining: number;
  by_table: { converted: Record<string, number>; remaining: Record<string, number> };
}

/** Converte um LOTE (por tabela) do dado legado de `userId`. Devolve `{ disabled: true }` sem
 *  tocar o banco quando a cifra está desligada pra esta instância (sem CONTENT_KEK) — mesmo
 *  contrato de sempre das rotas de backfill (422 "encryption_disabled" pro caller HTTP). Se a
 *  cifra é OBRIGATÓRIA (`active`) e a KEK sumiu, `getOrCreateDek` lança
 *  `ContentCryptoUnavailableError` (propaga pro chamador — nunca finge que converteu). */
export async function backfillUser(
  db: D1Database,
  env: Env,
  userId: string,
): Promise<BackfillResult | { disabled: true }> {
  const dek = await getOrCreateDek(db, env, userId);
  if (!dek) return { disabled: true };

  const converted: Record<string, number> = {};
  const remaining: Record<string, number> = {};
  for (const [table, field] of [
    ["assistant_runs", "checkpoint"],
    ["assistant_project_contexts", "content"],
    ["assistant_attachments", "content"],
  ] as const) {
    const rows = await db
      .prepare("SELECT id," + field + " value FROM " + table + " WHERE user_id=?1 AND enc=0 LIMIT ?2")
      .bind(userId, BATCH)
      .all<{ id: string; value: string }>();
    let count = 0;
    for (const row of rows.results) {
      const encrypted = await encryptField(row.value, dek, table, row.id, field);
      const result = await db
        .prepare(
          "UPDATE " +
            table +
            " SET " +
            field +
            "='{}'," +
            field +
            "_enc=?1,enc=1 WHERE user_id=?2 AND id=?3 AND enc=0 AND " +
            field +
            "=?4",
        )
        .bind(encrypted, userId, row.id, row.value)
        .run();
      count += result.meta.changes;
    }
    converted[table] = count;
    remaining[table] =
      (
        await db
          .prepare("SELECT COUNT(*) n FROM " + table + " WHERE user_id=?1 AND enc=0")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  // --- note_pages (title + body) --------------------------------------------------------
  {
    const batch = await db
      .prepare("SELECT id, title, body FROM note_pages WHERE user_id = ?1 AND enc = 0 LIMIT ?2")
      .bind(userId, BATCH)
      .all<{ id: string; title: string; body: string }>();
    let n = 0;
    for (const row of batch.results) {
      const titleEnc = await encryptField(row.title, dek, "note_pages", row.id, "title");
      const bodyEnc = await encryptField(row.body, dek, "note_pages", row.id, "body");
      const res = await db
        .prepare(
          `UPDATE note_pages SET title = '', body = '', title_enc = ?1, body_enc = ?2, enc = 1, enc_mode = 'server'
           WHERE id = ?3 AND user_id = ?4 AND enc = 0`,
        )
        .bind(titleEnc, bodyEnc, row.id, userId)
        .run();
      if (res.meta.changes > 0) n++;
    }
    converted.note_pages = n;
    remaining.note_pages =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM note_pages WHERE user_id = ?1 AND enc = 0")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  // --- agenda_events (title) --------------------------------------------------------------
  {
    const batch = await db
      .prepare("SELECT id, title, location FROM agenda_events WHERE user_id = ?1 AND enc = 0 LIMIT ?2")
      .bind(userId, BATCH)
      .all<{ id: string; title: string; location: string | null }>();
    let n = 0;
    for (const row of batch.results) {
      const titleEnc = await encryptField(row.title, dek, "agenda_events", row.id, "title");
      const locationEnc = row.location
        ? await encryptField(row.location, dek, "agenda_events", row.id, "location")
        : null;
      const res = await db
        .prepare(
          `UPDATE agenda_events SET title = '', title_enc = ?1,
                  location = CASE WHEN location IS NULL THEN NULL ELSE '' END, location_enc = ?2, enc = 1
                  WHERE id = ?3 AND user_id = ?4 AND enc = 0`,
        )
        .bind(titleEnc, locationEnc, row.id, userId)
        .run();
      if (res.meta.changes > 0) n++;
    }
    converted.agenda_events = n;
    remaining.agenda_events =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM agenda_events WHERE user_id = ?1 AND enc = 0")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  // --- agenda_exceptions (título "só este dia", dentro do payload_json) -------------------
  {
    const batch = await db
      .prepare(
        "SELECT id, payload_json FROM agenda_exceptions WHERE user_id = ?1 AND enc = 0 AND action = 'modify' LIMIT ?2",
      )
      .bind(userId, BATCH)
      .all<{ id: string; payload_json: string }>();
    let n = 0;
    for (const row of batch.results) {
      const parsed = safeParse(row.payload_json);
      let titleEnc: string | null = null;
      let locationEnc: string | null = null;
      let restPayload: Record<string, unknown> = parsed;
      if (typeof parsed.title === "string" || typeof parsed.location === "string") {
        const { title, location, ...rest } = parsed;
        if (typeof title === "string") titleEnc = await encryptField(title, dek, "agenda_exceptions", row.id, "title");
        if (typeof location === "string" && location.trim())
          locationEnc = await encryptField(location.trim(), dek, "agenda_exceptions", row.id, "location");
        restPayload = rest;
        if (location === null || location === "") restPayload.location = null;
      }
      // marca enc=1 mesmo sem título pra mover (anomalia rara) — o lote sempre AVANÇA.
      const res = await db
        .prepare(
          `UPDATE agenda_exceptions SET payload_json = ?1, title_enc = ?2, location_enc = ?3, enc = 1
                  WHERE id = ?4 AND user_id = ?5 AND enc = 0`,
        )
        .bind(JSON.stringify(restPayload), titleEnc, locationEnc, row.id, userId)
        .run();
      if (res.meta.changes > 0) n++;
    }
    converted.agenda_exceptions = n;
    remaining.agenda_exceptions =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM agenda_exceptions WHERE user_id = ?1 AND enc = 0 AND action = 'modify'")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  // --- sources (title) ---------------------------------------------------------------------
  {
    const batch = await db
      .prepare("SELECT id, title FROM sources WHERE user_id = ?1 AND enc = 0 LIMIT ?2")
      .bind(userId, BATCH)
      .all<{ id: string; title: string }>();
    let n = 0;
    for (const row of batch.results) {
      const enc = await encryptTitle(db, env, "sources", userId, row.id, row.title);
      const res = await db
        .prepare("UPDATE sources SET title = ?1, title_enc = ?2, enc = ?3 WHERE id = ?4 AND user_id = ?5 AND enc = 0")
        .bind(enc.title, enc.titleEnc, enc.enc, row.id, userId)
        .run();
      if (res.meta.changes > 0) n++;
    }
    converted.sources = n;
    remaining.sources =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?1 AND enc = 0")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  // --- source_items (title + o TEXTO do payload) --------------------------------------------
  {
    const batch = await db
      .prepare("SELECT id, title, payload_json FROM source_items WHERE user_id = ?1 AND enc = 0 LIMIT ?2")
      .bind(userId, BATCH)
      .all<{ id: string; title: string; payload_json: string }>();
    let n = 0;
    for (const row of batch.results) {
      const enc = await encryptItemFields(db, env, userId, row.id, row.title, safeParse(row.payload_json));
      const res = await db
        .prepare(
          `UPDATE source_items SET title = ?1, payload_json = ?2, title_enc = ?3, payload_enc = ?4, enc = ?5
           WHERE id = ?6 AND user_id = ?7 AND enc = 0`,
        )
        .bind(enc.title, enc.payloadJson, enc.titleEnc, enc.payloadEnc, enc.enc, row.id, userId)
        .run();
      if (res.meta.changes > 0) n++;
    }
    converted.source_items = n;
    remaining.source_items =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM source_items WHERE user_id = ?1 AND enc = 0")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  // --- tasks_sections (migrations/0025): sections[]/section_links por NOME → por ID ----------
  // Fonte legada (sections_conv=0): `config.sections` são os PRÓPRIOS rótulos, `section_links` é
  // chaveado por rótulo, e `payload.section` de cada item guarda o rótulo direto — a última
  // pendência documentada em 0023 (worker/lib/sourceCrypto.ts). Diferente das outras tabelas desta
  // função (guarda `WHERE enc = 0`), a guarda aqui é `WHERE sections_conv = 0`: são DUAS colunas
  // (e dois relógios) independentes na mesma linha — o título pode já estar cifrado enquanto as
  // seções ainda não foram convertidas, ou vice-versa.
  //
  // Fonte + TODOS os itens dela viram na MESMA TRANSAÇÃO (`db.batch`): se a fonte convertesse e
  // metade dos itens ficasse pra trás (ou vice-versa), o quadro de Tarefas da pessoa perderia o
  // vínculo item↔seção pela metade — exatamente o que a régua desta rodada proíbe. Reescrever
  // `payload.section` não precisa de DEK nem decifra nada: `section` sempre foi estrutural (fica
  // em claro mesmo quando título/nota do item estão cifrados, ver ITEM_TEXT_KEYS).
  {
    const batch = await db
      .prepare(
        "SELECT id, config_json FROM sources WHERE user_id = ?1 AND type = 'tasks' AND sections_conv = 0 LIMIT ?2",
      )
      .bind(userId, BATCH)
      .all<{ id: string; config_json: string }>();
    let n = 0;
    for (const row of batch.results) {
      const config = safeParse(row.config_json);
      const names = Array.isArray(config.sections)
        ? (config.sections as unknown[]).filter((x): x is string => typeof x === "string")
        : [];
      // fonte sem seção nenhuma ainda (comum: Tarefas recém-criada) — marca convertida sem mais
      // trabalho, pra este lote nunca mais reexaminá-la (idempotente, sempre AVANÇA).
      if (names.length === 0) {
        const res = await db
          .prepare("UPDATE sources SET sections_conv = 1 WHERE id = ?1 AND user_id = ?2 AND sections_conv = 0")
          .bind(row.id, userId)
          .run();
        if (res.meta.changes > 0) n++;
        continue;
      }

      const nameToId = new Map<string, string>();
      for (const name of names) if (!nameToId.has(name)) nameToId.set(name, newSectionId());
      const ids = names.map((name) => nameToId.get(name)!);
      const labels: Record<string, string> = {};
      for (const [name, id] of nameToId) labels[id] = name;

      // section_links (vínculo por Área) e section_source_links (vínculo por Fonte, 0020) são
      // mapas IRMÃOS chaveados pelo MESMO nome — as duas remapeiam junto, senão o vínculo continua
      // apontando pro nome antigo depois que `sections` já virou id (mesma régua de
      // encryptSectionsForWrite).
      const nextConfig: Record<string, unknown> = { ...config, sections: ids };
      for (const linkKey of ["section_links", "section_source_links"] as const) {
        const raw = config[linkKey];
        if (!raw || typeof raw !== "object") continue;
        const idLinks: Record<string, unknown> = {};
        for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
          const id = nameToId.get(name);
          idLinks[id ?? name] = value; // chave órfã (não é mais seção nenhuma): mantém como está
        }
        nextConfig[linkKey] = idLinks;
      }

      const enc = await encryptSectionLabels(db, env, "sources", userId, row.id, labels);

      const itemRows = await db
        .prepare("SELECT id, payload_json FROM source_items WHERE source_id = ?1")
        .bind(row.id)
        .all<{ id: string; payload_json: string }>();

      const stmts: D1PreparedStatement[] = [
        db
          .prepare(
            `UPDATE sources SET config_json = ?1, sections_conv = 1, sections_enc = ?2,
                  sections_label_json = ?3, sections_label_enc = ?4
           WHERE id = ?5 AND user_id = ?6 AND sections_conv = 0`,
          )
          .bind(JSON.stringify(nextConfig), enc.encFlag, enc.json, enc.enc, row.id, userId),
      ];
      for (const it of itemRows.results) {
        const payload = safeParse(it.payload_json);
        const name = payload.section;
        if (typeof name === "string" && nameToId.has(name)) {
          payload.section = nameToId.get(name);
          stmts.push(
            db
              .prepare("UPDATE source_items SET payload_json = ?1 WHERE id = ?2 AND source_id = ?3")
              .bind(JSON.stringify(payload), it.id, row.id),
          );
        }
      }
      await db.batch(stmts); // ATÔMICO: a fonte + todos os itens dela, juntos ou nada
      n++;
    }
    converted.tasks_sections = n;
    remaining.tasks_sections =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?1 AND type = 'tasks' AND sections_conv = 0")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  // --- planner config (disciplinas, sala/professor e nomes personalizados) -------------------
  // A estrutura da grade continua em config_json. Só as strings escritas pela pessoa migram para
  // o mapa cifrado; a guarda própria deixa este relógio independente da cifra do título/seções.
  {
    const batch = await db
      .prepare(
        "SELECT id, config_json FROM sources WHERE user_id = ?1 AND type = 'planner' AND planner_conv = 0 LIMIT ?2",
      )
      .bind(userId, BATCH)
      .all<{ id: string; config_json: string }>();
    let n = 0;
    for (const row of batch.results) {
      const encoded = await encryptPlannerConfigForWrite(
        db,
        env,
        "sources",
        userId,
        row.id,
        safeParse(row.config_json),
      );
      const result = await db
        .prepare(
          `UPDATE sources
         SET config_json = ?1, planner_conv = ?2, planner_enc = ?3,
             planner_text_json = ?4, planner_text_enc = ?5
         WHERE id = ?6 AND user_id = ?7 AND planner_conv = 0`,
        )
        .bind(
          JSON.stringify(encoded.config),
          encoded.plannerConv,
          encoded.plannerEnc,
          encoded.plannerTextJson,
          encoded.plannerTextEnc,
          row.id,
          userId,
        )
        .run();
      if (result.meta.changes > 0) n++;
    }
    converted.planner_config = n;
    remaining.planner_config =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM sources WHERE user_id = ?1 AND type = 'planner' AND planner_conv = 0")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  // --- categories (name) ---------------------------------------------------------------------
  {
    const batch = await db
      .prepare("SELECT id, name FROM categories WHERE user_id = ?1 AND enc = 0 LIMIT ?2")
      .bind(userId, BATCH)
      .all<{ id: string; name: string }>();
    let n = 0;
    for (const row of batch.results) {
      const enc = await encryptName(db, env, "categories", userId, row.id, row.name);
      const res = await db
        .prepare("UPDATE categories SET name = ?1, name_enc = ?2, enc = ?3 WHERE id = ?4 AND user_id = ?5 AND enc = 0")
        .bind(enc.title, enc.titleEnc, enc.enc, row.id, userId)
        .run();
      if (res.meta.changes > 0) n++;
    }
    converted.categories = n;
    remaining.categories =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM categories WHERE user_id = ?1 AND enc = 0")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  // --- scenarios (name) -----------------------------------------------------------------------
  {
    const batch = await db
      .prepare("SELECT id, name FROM scenarios WHERE user_id = ?1 AND enc = 0 LIMIT ?2")
      .bind(userId, BATCH)
      .all<{ id: string; name: string }>();
    let n = 0;
    for (const row of batch.results) {
      const enc = await encryptName(db, env, "scenarios", userId, row.id, row.name);
      const res = await db
        .prepare("UPDATE scenarios SET name = ?1, name_enc = ?2, enc = ?3 WHERE id = ?4 AND user_id = ?5 AND enc = 0")
        .bind(enc.title, enc.titleEnc, enc.enc, row.id, userId)
        .run();
      if (res.meta.changes > 0) n++;
    }
    converted.scenarios = n;
    remaining.scenarios =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM scenarios WHERE user_id = ?1 AND enc = 0")
          .bind(userId)
          .first<{ n: number }>()
      )?.n ?? 0;
  }

  const totalConverted = Object.values(converted).reduce((a, b) => a + b, 0);
  const totalRemaining = Object.values(remaining).reduce((a, b) => a + b, 0);

  return { converted: totalConverted, remaining: totalRemaining, by_table: { converted, remaining } };
}
