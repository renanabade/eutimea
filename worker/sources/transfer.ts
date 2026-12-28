import type { Env } from "../env";
import {
  decorateSectionsForClient,
  decoratePlannerForClient,
  decryptItemFields,
  decryptTitle,
  encryptItemFields,
  encryptSectionsForWrite,
  encryptPlannerConfigForWrite,
  encryptTitle,
} from "../lib/sourceCrypto";
import { decryptField, encryptField, getOrCreateDek } from "../lib/contentCrypto";

interface SourceRow {
  id: string;
  user_id: string;
  type: string;
  title: string;
  title_enc: string | null;
  enc: number;
  config_json: string;
  sections_conv: number;
  sections_enc: number;
  sections_label_json: string | null;
  sections_label_enc: string | null;
  planner_conv: number;
  planner_enc: number;
  planner_text_json: string | null;
  planner_text_enc: string | null;
}

interface ItemRow {
  id: string;
  source_id: string;
  user_id: string;
  title: string;
  payload_json: string;
  title_enc: string | null;
  payload_enc: string | null;
  enc: number;
}

interface EventRow {
  id: string;
  title: string;
  title_enc: string | null;
  location: string | null;
  location_enc: string | null;
  enc: number;
}

interface ExceptionRow {
  id: string;
  payload_json: string;
  title_enc: string | null;
  location_enc: string | null;
  enc: number;
}

function parse(value: string | null): Record<string, unknown> {
  try {
    return value ? (JSON.parse(value) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Recusa a transferência quando um sidecar cifrado existe e NÃO abre.
 *
 *  Os decoradores logo abaixo (decorateSectionsForClient / decoratePlannerForClient) engolem falha
 *  de decifra e devolvem o id no lugar do rótulo. Isso é pacto DELIBERADO e certo — está escrito em
 *  sourceCrypto.ts:235-238, e é sobre LEITURA DE TELA: "uma seção sem rótulo resolvido cai pro id
 *  cru no lugar de quebrar a página".
 *
 *  Aqui embaixo o resultado é RECIFRADO por cima da MESMA linha (UPDATE ... WHERE id = ?15). Engolir
 *  neste caminho não degrada uma tela: grava `{sec_a1b2: "sec_a1b2"}` por cima do ciphertext bom e
 *  destrói o rótulo para sempre. Uma corrupção de um campo, hoje detectável, viraria permanente e
 *  silenciosa — e o CONTRACTS §13 promete "recifrados", que é mover de chave, não reconstruir a
 *  partir do id.
 *
 *  Por isso a guarda mora aqui, no ponto onde ler-para-gravar acontece, e não dentro dos
 *  decifradores: mudar o pacto lá mexeria em 38 chamadores que estão certos como estão. */
async function assertSidecarsReadable(db: D1Database, env: Env, row: SourceRow): Promise<void> {
  const pares: Array<[string | null, string]> = [];
  if (row.sections_conv === 1 && row.sections_enc === 1 && row.sections_label_enc)
    pares.push([row.sections_label_enc, "sections"]);
  if (row.planner_conv === 1 && row.planner_enc === 1 && row.planner_text_enc)
    pares.push([row.planner_text_enc, "planner_text"]);
  if (pares.length === 0) return;

  // getOrCreateDek já falha fechado quando a KEK sumiu de uma conta que cifrou — deixa subir.
  const dek = await getOrCreateDek(db, env, row.user_id);
  if (!dek) return; // cifra desligada nesta conta: não há sidecar cifrado a proteger
  for (const [ciphertext, campo] of pares) {
    // decryptField lança em ciphertext corrompido ou AAD trocada; JSON.parse lança em blob torto.
    // Os dois casos são exatamente o que o catch dos decoradores transformaria em {}.
    JSON.parse(await decryptField(ciphertext!, dek, "sources", row.id, campo));
  }
}

/**
 * Re-encrypts all source-owned content for a new owner while keeping the source id stable.
 * Completion and per-person preferences intentionally stay untouched: they belong to the
 * people who made those choices, not to the owner account.
 */
export async function prepareOwnershipTransfer(
  db: D1Database,
  env: Env,
  sourceId: string,
  fromUserId: string,
  toUserId: string,
  toScenarioId: string | null,
): Promise<D1PreparedStatement[] | null> {
  const source = await db
    .prepare("SELECT * FROM sources WHERE id = ?1 AND user_id = ?2")
    .bind(sourceId, fromUserId)
    .first<SourceRow>();
  if (!source) return null;

  // ANTES de qualquer decodificação: se um sidecar cifrado não abre, a transferência inteira para.
  // Ver o comentário de assertSidecarsReadable — daqui pra baixo é ler-para-gravar, e o fallback
  // de tela viraria perda permanente.
  await assertSidecarsReadable(db, env, source);

  const plainTitle = await decryptTitle(db, env, "sources", source);
  const encodedTitle = await encryptTitle(db, env, "sources", toUserId, sourceId, plainTitle);
  const withSections = await decorateSectionsForClient(db, env, "sources", source, parse(source.config_json));
  const decorated = await decoratePlannerForClient(db, env, "sources", source, withSections);
  delete decorated.section_links;
  delete decorated.section_source_links;
  const planner =
    source.type === "planner" || source.type === "timetable" || source.planner_conv === 1
      ? await encryptPlannerConfigForWrite(db, env, "sources", toUserId, sourceId, decorated)
      : null;
  // Os dois sidecars podem coexistir na mesma fonte. Aplica em sequência para que nenhum rótulo
  // de seção ou grade volte ao config_json ao recifrar a propriedade.
  const configAfterPlanner = planner?.config ?? decorated;
  const sections = await encryptSectionsForWrite(db, env, "sources", toUserId, sourceId, configAfterPlanner);
  const config = sections?.config ?? configAfterPlanner;

  const statements: D1PreparedStatement[] = [];
  const items = (
    await db
      .prepare("SELECT * FROM source_items WHERE source_id = ?1 AND user_id = ?2 ORDER BY position")
      .bind(sourceId, fromUserId)
      .all<ItemRow>()
  ).results;
  for (const item of items) {
    const plain = await decryptItemFields(db, env, item, parse(item.payload_json));
    const encoded = await encryptItemFields(db, env, toUserId, item.id, plain.title, plain.payload);
    statements.push(
      db
        .prepare(
          `UPDATE source_items
       SET user_id = ?1, title = ?2, payload_json = ?3, title_enc = ?4, payload_enc = ?5,
           enc = ?6, updated_at = datetime('now')
       WHERE id = ?7 AND source_id = ?8 AND user_id = ?9`,
        )
        .bind(
          toUserId,
          encoded.title,
          encoded.payloadJson,
          encoded.titleEnc,
          encoded.payloadEnc,
          encoded.enc,
          item.id,
          sourceId,
          fromUserId,
        ),
    );
  }

  const fromDek = await getOrCreateDek(db, env, fromUserId);
  const toDek = await getOrCreateDek(db, env, toUserId);
  const events = (
    await db
      .prepare(
        "SELECT id, title, title_enc, location, location_enc, enc FROM agenda_events WHERE source_id = ?1 AND user_id = ?2",
      )
      .bind(sourceId, fromUserId)
      .all<EventRow>()
  ).results;
  for (const event of events) {
    const title =
      event.enc === 1 && event.title_enc && fromDek
        ? await decryptField(event.title_enc, fromDek, "agenda_events", event.id, "title")
        : event.title;
    const titleEnc = toDek ? await encryptField(title, toDek, "agenda_events", event.id, "title") : null;
    const location =
      event.enc === 1 && event.location_enc && fromDek
        ? await decryptField(event.location_enc, fromDek, "agenda_events", event.id, "location")
        : event.location;
    const locationEnc =
      location && toDek ? await encryptField(location, toDek, "agenda_events", event.id, "location") : null;
    statements.push(
      db
        .prepare(
          `UPDATE agenda_events SET user_id = ?1, title = ?2, title_enc = ?3,
                                location = ?4, location_enc = ?5, task_source_id = NULL, enc = ?6,
                                updated_at = datetime('now')
       WHERE id = ?7 AND source_id = ?8 AND user_id = ?9`,
        )
        .bind(
          toUserId,
          toDek ? "" : title,
          titleEnc,
          location && toDek ? "" : location,
          locationEnc,
          toDek ? 1 : 0,
          event.id,
          sourceId,
          fromUserId,
        ),
    );
  }

  // `ax.*` e não lista explícita, igual ao irmão sourceCopy.ts. A lista explícita ficou para trás
  // quando a migration 0038 acrescentou `location_enc`: o TS não reclamava (ExceptionRow declara a
  // coluna, D1 não valida SQL contra o tipo), em runtime `location_enc` vinha `undefined`, a decifra
  // do local NUNCA era tentada, e o UPDATE lá embaixo gravava `location_enc = NULL` na MESMA linha —
  // o ciphertext bom era destruído. Numa exceção que só tinha local, o flag `enc` ainda voltava a 0.
  // Coluna nova de conteúdo entra aqui sozinha; lista explícita depende de alguém lembrar.
  const exceptions = (
    await db
      .prepare(
        `SELECT ax.*
     FROM agenda_exceptions ax
     WHERE ax.user_id = ?1 AND EXISTS (
       SELECT 1 FROM agenda_events ae WHERE ae.series_id = ax.series_id AND ae.source_id = ?2
     )`,
      )
      .bind(fromUserId, sourceId)
      .all<ExceptionRow>()
  ).results;
  for (const exception of exceptions) {
    const payload = parse(exception.payload_json);
    const title =
      exception.enc === 1 && exception.title_enc && fromDek
        ? await decryptField(exception.title_enc, fromDek, "agenda_exceptions", exception.id, "title")
        : typeof payload.title === "string"
          ? payload.title
          : null;
    delete payload.title;
    const location =
      exception.enc === 1 && exception.location_enc && fromDek
        ? await decryptField(exception.location_enc, fromDek, "agenda_exceptions", exception.id, "location")
        : typeof payload.location === "string"
          ? payload.location
          : null;
    delete payload.location;
    if (title !== null && !toDek) payload.title = title;
    if (location !== null && !toDek) payload.location = location;
    const titleEnc =
      title !== null && toDek ? await encryptField(title, toDek, "agenda_exceptions", exception.id, "title") : null;
    const locationEnc =
      location !== null && toDek
        ? await encryptField(location, toDek, "agenda_exceptions", exception.id, "location")
        : null;
    statements.push(
      db
        .prepare(
          `UPDATE agenda_exceptions SET user_id = ?1, payload_json = ?2, title_enc = ?3,
                                    location_enc = ?4, enc = ?5
       WHERE id = ?6 AND user_id = ?7`,
        )
        .bind(
          toUserId,
          JSON.stringify(payload),
          titleEnc,
          locationEnc,
          (title !== null || location !== null) && toDek ? 1 : 0,
          exception.id,
          fromUserId,
        ),
    );
  }

  statements.push(
    db.prepare("DELETE FROM source_categories WHERE source_id = ?1").bind(sourceId),
    db
      .prepare("UPDATE note_pages SET source_id = NULL WHERE source_id = ?1 AND user_id = ?2")
      .bind(sourceId, fromUserId),
    db.prepare("DELETE FROM source_members WHERE source_id = ?1 AND user_id = ?2").bind(sourceId, toUserId),
    db
      .prepare("INSERT OR IGNORE INTO source_members (source_id, user_id, role) VALUES (?1, ?2, 'editor')")
      .bind(sourceId, fromUserId),
    db
      .prepare(
        `UPDATE sources
       SET user_id = ?1, scenario_id = ?2, title = ?3, title_enc = ?4, enc = ?5,
           config_json = ?6, sections_conv = ?7, sections_enc = ?8,
           sections_label_json = ?9, sections_label_enc = ?10,
           planner_conv = ?11, planner_enc = ?12,
           planner_text_json = ?13, planner_text_enc = ?14,
           updated_at = datetime('now')
       WHERE id = ?15 AND user_id = ?16`,
      )
      .bind(
        toUserId,
        toScenarioId,
        encodedTitle.title,
        encodedTitle.titleEnc,
        encodedTitle.enc,
        JSON.stringify(config),
        sections?.sectionsConv ?? 0,
        sections?.sectionsEnc ?? 0,
        sections?.sectionsLabelJson ?? null,
        sections?.sectionsLabelEnc ?? null,
        planner?.plannerConv ?? 0,
        planner?.plannerEnc ?? 0,
        planner?.plannerTextJson ?? null,
        planner?.plannerTextEnc ?? null,
        sourceId,
        fromUserId,
      ),
  );
  return statements;
}
