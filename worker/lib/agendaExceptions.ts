import type { CreateException } from "../../shared/schemas";
import { LIMITS } from "../../shared/limits";
import type { Env } from "../env";
import { sourceAccess } from "./access";
import { encryptField, getOrCreateDek } from "./contentCrypto";

/** Writes an occurrence with validated input; ownership and encryption belong to the source owner. */
export async function upsertAgendaException(
  env: Env,
  actorId: string,
  input: CreateException,
  options: { id?: string; commit?: (statement: D1PreparedStatement) => Promise<D1Result> } = {},
): Promise<{ ok: true; id: string } | { ok: false; error: "not_found" | "limit_reached" | "conflict" | "read_only" }> {
  // Another request may create this occurrence after our read. Never store ciphertext
  // bound to our candidate id on its different row; reread and encrypt with the winner's id.
  for (let attempt = 0; attempt < 3; attempt++) {
    const { series_id, original_date, action, payload } = input;
    const series = await env.DB.prepare("SELECT source_id FROM agenda_events WHERE series_id = ?1 LIMIT 1")
      .bind(series_id)
      .first<{ source_id: string }>();
    if (!series) return { ok: false, error: "not_found" };
    const access = await sourceAccess(env.DB, series.source_id, actorId);
    if (!access) return { ok: false, error: "not_found" };
    if (access.subscribed) return { ok: false, error: "read_only" };
    const ownerId = access.ownerId;

    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM agenda_exceptions WHERE user_id = ?1 AND series_id NOT IN (SELECT e.id FROM agenda_events e JOIN calendar_subscriptions cs ON cs.source_id = e.source_id)",
    )
      .bind(ownerId)
      .first<{ n: number }>();
    const existing = await env.DB.prepare(
      "SELECT id FROM agenda_exceptions WHERE user_id = ?1 AND series_id = ?2 AND original_date = ?3",
    )
      .bind(ownerId, series_id, original_date)
      .first<{ id: string }>();
    if (!existing && (count?.n ?? 0) >= LIMITS.agendaExceptions) return { ok: false, error: "limit_reached" };
    // The AAD includes the persisted id: reapplying on the same day must encrypt with that same id.
    if (options.id && existing && existing.id !== options.id) return { ok: false, error: "conflict" };
    const id = existing?.id ?? options.id ?? crypto.randomUUID();
    const {
      title: payloadTitle,
      location: payloadLocation,
      ...restPayload
    } = (payload ?? {}) as Record<string, unknown>;
    let titleEnc: string | null = null;
    let locationEnc: string | null = null;
    let encFlag = 0;
    let storedPayload: Record<string, unknown> = restPayload;
    if (typeof payloadTitle === "string" || typeof payloadLocation === "string") {
      const dek = await getOrCreateDek(env.DB, env, ownerId);
      if (dek) {
        if (typeof payloadTitle === "string")
          titleEnc = await encryptField(payloadTitle, dek, "agenda_exceptions", id, "title");
        if (typeof payloadLocation === "string" && payloadLocation.trim()) {
          locationEnc = await encryptField(payloadLocation.trim(), dek, "agenda_exceptions", id, "location");
        }
        encFlag = 1;
      } else {
        storedPayload = { ...restPayload, title: payloadTitle, location: payloadLocation };
      }
    }
    // The API distinguishes explicitly removing the location from inheriting the series' location.
    if (payloadLocation === null || payloadLocation === "") storedPayload.location = null;

    const statement = env.DB.prepare(
      `INSERT INTO agenda_exceptions (id, user_id, series_id, original_date, action, payload_json, title_enc, location_enc, enc)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
       ON CONFLICT(series_id, original_date)
         DO UPDATE SET action = ?5, payload_json = ?6, title_enc = ?7, location_enc = ?8, enc = ?9
         WHERE agenda_exceptions.id = ?1 AND agenda_exceptions.user_id = ?2`,
    ).bind(
      id,
      ownerId,
      series_id,
      original_date,
      action,
      JSON.stringify(storedPayload),
      titleEnc,
      locationEnc,
      encFlag,
    );
    const written = options.commit ? await options.commit(statement) : await statement.run();
    if (written.meta.changes > 0) return { ok: true, id };
  }
  return { ok: false, error: "conflict" };
}

export async function deleteAgendaException(
  db: D1Database,
  actorId: string,
  seriesId: string,
  originalDate: string,
  commit: (statement: D1PreparedStatement) => Promise<D1Result> = (statement) => statement.run(),
): Promise<{ ok: true; id: string } | { ok: false; error: "not_found" | "read_only" }> {
  const row = await db
    .prepare(
      `SELECT x.id,e.source_id FROM agenda_exceptions x
     JOIN agenda_events e ON e.id=x.series_id
     WHERE x.series_id=?1 AND x.original_date=?2`,
    )
    .bind(seriesId, originalDate)
    .first<{ id: string; source_id: string }>();
  const access = row ? await sourceAccess(db, row.source_id, actorId) : null;
  if (!row || !access) return { ok: false, error: "not_found" };
  if (access.subscribed) return { ok: false, error: "read_only" };
  const written = await commit(
    db
      .prepare("DELETE FROM agenda_exceptions WHERE id=?1 AND series_id=?2 AND original_date=?3")
      .bind(row.id, seriesId, originalDate),
  );
  return written.meta.changes > 0 ? { ok: true, id: row.id } : { ok: false, error: "not_found" };
}
