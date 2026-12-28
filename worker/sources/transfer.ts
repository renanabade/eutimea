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

/**
 * Refuses the transfer when an encrypted sidecar exists and does NOT open.
 *
 *  The decorators just below (decorateSectionsForClient / decoratePlannerForClient) swallow decryption failures and
 *  return the id in place of the label. That is a DELIBERATE and correct pact: it is written in
 *  sourceCrypto.ts:235-238, and it is about READING FOR THE SCREEN: "a section without a resolved label falls back
 *  to the raw id instead of breaking the page".
 *
 *  Down here the result is RE-ENCRYPTED over the SAME row (UPDATE ... WHERE id = ?15). Swallowing on this path does
 *  not degrade a screen: it writes `{sec_a1b2: "sec_a1b2"}` over the good ciphertext and destroys the label
 *  forever. A corrupted field, detectable today, would become permanent and silent, and CONTRACTS §13 promises
 *  "re-encrypted", which means moving to another key, not rebuilding from the id.
 *
 *  That is why the guard lives here, at the point where read-to-write happens, and not inside the decryptors:
 *  changing the pact there would affect 38 callers that are right as they are.
 */
async function assertSidecarsReadable(db: D1Database, env: Env, row: SourceRow): Promise<void> {
  const pares: Array<[string | null, string]> = [];
  if (row.sections_conv === 1 && row.sections_enc === 1 && row.sections_label_enc)
    pares.push([row.sections_label_enc, "sections"]);
  if (row.planner_conv === 1 && row.planner_enc === 1 && row.planner_text_enc)
    pares.push([row.planner_text_enc, "planner_text"]);
  if (pares.length === 0) return;

  // getOrCreateDek already fails closed when the KEK vanished from an account that had encrypted: let it propagate.
  const dek = await getOrCreateDek(db, env, row.user_id);
  if (!dek) return; // encryption off for this account: there is no encrypted sidecar to protect
  for (const [ciphertext, campo] of pares) {
    // decryptField throws on corrupted ciphertext or swapped AAD; JSON.parse throws on a malformed blob. Both cases
    // are exactly what the decorators' catch would turn into {}.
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

  // BEFORE any decoding: if an encrypted sidecar does not open, the whole transfer stops. See the comment on
  // assertSidecarsReadable: from here down it is read-to-write, and the screen fallback would become permanent
  // loss.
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
  // The two sidecars can coexist in the same source. Apply in sequence so that no section or timetable label goes
  // back into config_json when re-encrypting for the new ownership.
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

  // `ax.*` and not an explicit list, same as the sibling sourceCopy.ts. The explicit list fell behind when
  // migration 0038 added `location_enc`: TS did not complain (ExceptionRow declares the column, D1 does not
  // validate SQL against the type), at runtime `location_enc` came `undefined`, decrypting the location was NEVER
  // attempted, and the UPDATE below wrote `location_enc = NULL` on the SAME row: the good ciphertext was destroyed.
  // In an exception that only had a location, the `enc` flag even went back to 0. A new content column gets in here
  // on its own; an explicit list depends on someone remembering.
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
