import { sourceAccess } from "./access";
import { deleteAgendaEvent } from "./agendaEvents";

export type StopAgendaRecurrenceResult =
  | { ok: true; data: { id: string; deleted: true } | { id: string; stopped_from: string } }
  | { ok: false; error: "not_found" | "not_recurring" | "conflict" | "read_only" };

/** Stops from a validated ISO date; a stale read must not extend a concurrently shortened series. */
export async function stopAgendaRecurrence(
  db: D1Database,
  actorId: string,
  eventId: string,
  fromDate: string,
  commit: (statements: D1PreparedStatement[]) => Promise<D1Result[]> = (statements) =>
    typeof db.batch === "function" ? db.batch(statements) : Promise.all(statements.map((statement) => statement.run())),
): Promise<StopAgendaRecurrenceResult> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await db
      .prepare("SELECT id, source_id, date, recurrence_json FROM agenda_events WHERE id=?1")
      .bind(eventId)
      .first<{ id: string; source_id: string; date: string; recurrence_json: string | null }>();
    if (!row) return { ok: false, error: "not_found" };
    const access = await sourceAccess(db, row.source_id, actorId);
    if (!access) return { ok: false, error: "not_found" };
    if (access.subscribed) return { ok: false, error: "read_only" };
    if (!row.recurrence_json) return { ok: false, error: "not_recurring" };

    // Preserve the assistant's tolerant parsing and every stored recurrence field.
    let recurrence: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(row.recurrence_json);
      if (parsed && typeof parsed === "object") recurrence = parsed as Record<string, unknown>;
    } catch {
      /* Legacy malformed JSON has the same empty-object fallback as the assistant. */
    }
    const cutoff = new Date(`${fromDate}T12:00:00Z`);
    cutoff.setUTCDate(cutoff.getUTCDate() - 1);
    const requested = cutoff.toISOString().slice(0, 10);
    const current = typeof recurrence.until === "string" ? recurrence.until : null;
    const until = current && current < requested ? current : requested;
    if (until < row.date) {
      const deleted = await deleteAgendaEvent(
        db,
        actorId,
        eventId,
        { sourceId: row.source_id, date: row.date, recurrenceJson: row.recurrence_json },
        commit,
      );
      if (!deleted.ok && deleted.error === "conflict") continue;
      if (!deleted.ok) return deleted;
      return { ok: true, data: { id: eventId, deleted: true } };
    }
    const results = await commit([
      db
        .prepare(
          "UPDATE agenda_events SET recurrence_json=?1, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id=?2 AND user_id=?3 AND recurrence_json=?4 AND date=?5 AND source_id=?6",
        )
        .bind(
          JSON.stringify({ ...recurrence, until }),
          eventId,
          access.ownerId,
          row.recurrence_json,
          row.date,
          row.source_id,
        ),
    ]);
    const written = results.at(-1)!;
    if (written.meta.changes > 0) return { ok: true, data: { id: eventId, stopped_from: fromDate } };
  }
  return { ok: false, error: "conflict" };
}
