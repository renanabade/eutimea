// worker/lib/assistantAgendaView.ts — A AGENDA QUE O ASSISTENTE LÊ É A AGENDA DE VERDADE.
//
// A leitura do Assistente expandia as séries com `expandSeries(date, rule, from, to)` e parava aí:
// sem `agenda_exceptions`. As duas consequências são silenciosas e das piores que existem, porque a
// resposta parece certa:
//
//   uma ocorrência CANCELADA continuava aparecendo — e continuava bloqueando o horário quando a
//   pessoa perguntava onde cabe algo;
//   uma ocorrência MOVIDA aparecia no horário antigo, porque o override de título/hora vivia na
//   exceção e a leitura nunca o buscava.
//
// A rota canônica (worker/routes/agenda.ts) sempre soube disso. Este módulo existe para que exista
// UMA projeção, e não duas com regras diferentes sobre o mesmo dado.
//
// O truncamento viaja junto: `complete: false` é a diferença entre "não achei" e "não existe"
// (§31), e sem ele o modelo conclui a segunda coisa a partir da primeira.

import type { Env } from "../env";
import { exceptionMovedTo, expandSeries, type Recurrence, type RecurrenceException } from "../../shared/recurrence";
import { decryptTitle } from "./sourceCrypto";
import { decryptField, getOrCreateDek } from "./contentCrypto";

export type AgendaOccurrenceView = {
  event_id: string;
  series_id: string;
  recurring: boolean;
  date: string;
  title: string;
  start_time: string | null;
  end_time: string | null;
  all_day: boolean;
};

type EventRow = {
  id: string;
  user_id: string;
  source_id: string;
  title: string;
  title_enc: string | null;
  enc: number;
  date: string;
  start_time: string | null;
  end_time: string | null;
  all_day: number;
  recurrence_json: string | null;
  series_id: string | null;
};

type ExceptionRow = {
  id: string;
  user_id: string;
  series_id: string;
  original_date: string;
  action: string;
  payload_json: string | null;
  title_enc: string | null;
  enc: number;
};

function safeParse(value: string | null): Record<string, unknown> {
  try {
    return value ? (JSON.parse(value) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Ocorrências de agenda da conta na janela pedida, com exceções aplicadas.
 *
 * `allowedSourceIds` recorta pelas fontes que o turno considera ativas (rotina/cenário); passar
 * `null` aceita todas as fontes acessíveis. O limite é declarado no retorno em vez de sumir.
 */
export async function loadAgendaOccurrences(
  env: Env,
  userId: string,
  from: string,
  to: string,
  allowedSourceIds: ReadonlySet<string> | null,
  limit = 200,
): Promise<{ occurrences: AgendaOccurrenceView[]; complete: boolean }> {
  const [eventsRes, exceptionsRes] = await env.DB.batch([
    env.DB.prepare(
      `SELECT e.* FROM agenda_events e
       WHERE e.source_id IN (
         SELECT s.id FROM sources s WHERE s.user_id=?1
         OR EXISTS (SELECT 1 FROM source_members m WHERE m.source_id=s.id AND m.user_id=?1)
       ) AND (e.date BETWEEN ?2 AND ?3 OR e.recurrence_json IS NOT NULL) LIMIT ?4`,
    ).bind(userId, from, to, limit + 1),
    env.DB.prepare(
      `SELECT ax.id, ax.user_id, ax.series_id, ax.original_date, ax.action, ax.payload_json, ax.title_enc, ax.enc
       FROM agenda_exceptions ax WHERE ax.series_id IN (
         SELECT e.id FROM agenda_events e WHERE e.source_id IN (
           SELECT s.id FROM sources s WHERE s.user_id=?1
           OR EXISTS (SELECT 1 FROM source_members m WHERE m.source_id=s.id AND m.user_id=?1)
         )
       )`,
    ).bind(userId),
  ]);

  const rows = eventsRes.results as EventRow[];
  const complete = rows.length <= limit;
  const events = rows.slice(0, limit);
  const exceptions = exceptionsRes.results as ExceptionRow[];

  const bySeries = new Map<string, ExceptionRow[]>();
  for (const exception of exceptions) {
    const list = bySeries.get(exception.series_id) ?? [];
    list.push(exception);
    bySeries.set(exception.series_id, list);
  }

  const ownerBySeries = new Map(events.map((event) => [event.series_id ?? event.id, event.user_id]));
  const dekByOwner = new Map<string, Promise<CryptoKey | null>>();
  const dekFor = (ownerId: string) => {
    const existing = dekByOwner.get(ownerId);
    if (existing) return existing;
    const pending = getOrCreateDek(env.DB, env, ownerId);
    dekByOwner.set(ownerId, pending);
    return pending;
  };

  const occurrences: AgendaOccurrenceView[] = [];
  for (const row of events) {
    if (allowedSourceIds && !allowedSourceIds.has(row.source_id ?? "")) continue;
    const seriesId = row.series_id ?? row.id;
    const title = await decryptTitle(env.DB, env, "agenda_events", row);
    const recurring = row.recurrence_json != null;
    const seriesExceptions = bySeries.get(seriesId) ?? [];
    const rules: RecurrenceException[] = seriesExceptions.map((exception) => ({
      original_date: exception.original_date,
      action: exception.action as RecurrenceException["action"],
      moved_to: exception.action === "modify" ? exceptionMovedTo(safeParse(exception.payload_json)) : null,
    }));

    const overrides = new Map<string, Record<string, unknown>>();
    for (const exception of seriesExceptions) {
      if (exception.action !== "modify") continue;
      const parsed = safeParse(exception.payload_json);
      // O título "só deste dia" pode morar cifrado (linha escrita por este Worker) ou em claro
      // dentro do payload (linha anterior ao backfill). Os dois formatos coexistem.
      if (exception.enc === 1 && exception.title_enc) {
        const dek = await dekFor(ownerBySeries.get(exception.series_id) ?? exception.user_id);
        if (dek)
          parsed.title = await decryptField(exception.title_enc, dek, "agenda_exceptions", exception.id, "title");
      }
      overrides.set(exception.original_date, parsed);
    }

    for (const occurrence of expandSeries(
      row.date,
      recurring ? (safeParse(row.recurrence_json) as unknown as Recurrence) : null,
      from,
      to,
      rules,
    )) {
      const override = occurrence.modified ? (overrides.get(occurrence.original_date) ?? {}) : {};
      occurrences.push({
        event_id: row.id,
        series_id: seriesId,
        recurring,
        date: occurrence.date,
        title: typeof override.title === "string" ? override.title : title,
        start_time: override.start_time !== undefined ? (override.start_time as string | null) : row.start_time,
        end_time: override.end_time !== undefined ? (override.end_time as string | null) : row.end_time,
        all_day: typeof override.all_day === "boolean" ? override.all_day : row.all_day === 1,
      });
    }
  }
  return { occurrences, complete };
}
