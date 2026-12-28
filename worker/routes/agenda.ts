// worker/routes/agenda.ts — calendário: a ÚNICA fonte que escreve as próprias linhas (CONTRACTS §7).
// Recorrência é MATERIALIZADA EM MEMÓRIA (shared/recurrence.ts) — nunca pré-gravar N ocorrências.
// Exceções por ocorrência decidem "este dia" vs "a série inteira".
//
// COMPARTILHADO (§9): o escopo passa por sourceAccess (dono OU membro), nunca pelo user_id do
// requisitante. Os eventos gravam user_id do DONO (convenção do access.ts); leitura e escrita
// resolvem o dono via sourceAccess e escopam por ownerId — assim o casal divide a agenda sem vazar.

import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import type { AppBindings } from "../env";
import type { AgendaOccurrence } from "../../shared/types";
import {
  createEventSchema,
  updateEventSchema,
  createExceptionSchema,
  agendaIcsPreviewSchema,
  agendaIcsImportSchema,
  agendaIcsExportSchema,
  agendaIcsFetchSchema,
} from "../../shared/schemas";
import { fetchCalendarLink } from "../lib/calendarFetch";
import { loadExportItems } from "../lib/calendarExport";
import { exceptionMovedTo, expandSeries, type Recurrence, type RecurrenceException } from "../../shared/recurrence";
import { parseIcs, serializeIcs, type ParsedIcsEvent, type IcsExportEvent } from "../../shared/ics";
import { sourceKey } from "../../shared/keys";
import { sourceAccess } from "../lib/access";
import {
  OWN_EVENTS,
  accountTimeZone,
  deleteAgendaEvent,
  prepareAgendaEventCreate,
  prepareAgendaEventUpdate,
  toEvent,
  type EventRow,
} from "../lib/agendaEvents";
import { LIMITS } from "../../shared/limits";
import { getOrCreateDek, encryptField, decryptField } from "../lib/contentCrypto";
import { convertWallTime } from "../../shared/zonedTime";
import { isValidTimeZone } from "../../shared/region";

import { upsertAgendaException } from "../lib/agendaExceptions";

export const agendaRoutes = new Hono<AppBindings>();

interface ExceptionRow {
  id: string;
  series_id: string;
  original_date: string;
  action: string;
  payload_json: string;
  // 0022: o título de "só este dia" sai do payload_json pra cá quando cifrado; o resto do
  // payload (start_time/end_time/all_day/tone) continua em claro — o Worker precisa lê-lo pra
  // expandir a série (CONTRACTS §7).
  title_enc: string | null;
  location_enc: string | null;
  enc: number;
}

const safeParse = (s: string | null): Record<string, unknown> => {
  if (!s) return {};
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return {};
  }
};

// Visão anual folgada: o front pede no máximo 42 dias (mês = 6 semanas) e o Hoje pede 1 dia.
// 370 dá margem pra qualquer visão anual legítima sem deixar uma faixa forjada
// (ex.: to=9999-12-31) rodar o expandSeries até o HARD_CAP=10000 por série (DoS barato).
const MAX_RANGE_DAYS = 370;

// `source_ids` chega pela URL: sem teto, um `IN (...)` de mil itens forjado vira consulta cara de
// graça. O limite de fontes por conta (LIMITS.sources) é o piso natural do que é legítimo pedir.
const MAX_SOURCES_PER_READ = LIMITS.sources;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

type IcsPreviewState = "ready" | "duplicate" | "conflict" | "unsupported";
interface IcsPreviewEvent extends ParsedIcsEvent {
  state: IcsPreviewState;
  conflict_with: string | null;
}

/** ms epoch (meia-noite UTC) de um 'YYYY-MM-DD' REAL, ou null se o formato/data não existe. */
const isoDayToUtc = (s: string): number | null => {
  if (!ISO_DAY.test(s)) return null;
  const [y, mo, d] = s.split("-").map(Number);
  const t = Date.UTC(y, mo - 1, d);
  const dt = new Date(t);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return t;
};

function eventSignature(
  event: Pick<ParsedIcsEvent, "title" | "location" | "date" | "start_time" | "end_time" | "all_day" | "recurrence">,
): string {
  return JSON.stringify([
    event.title.trim().toLocaleLowerCase(),
    event.location?.trim().toLocaleLowerCase() ?? null,
    event.date,
    event.start_time,
    event.end_time,
    event.all_day,
    event.recurrence ?? null,
  ]);
}

function conflictSignature(event: Pick<ParsedIcsEvent, "date" | "start_time" | "all_day">): string {
  return JSON.stringify([event.date, event.all_day ? "all-day" : event.start_time]);
}

/**
 * O fuso ALVO da importação: o arquivo traz TZID/Z e precisa de um destino pra virar tempo de
 * parede (CONTRACTS §7). A cascata é conta → borda, e termina em `null` — nunca em UTC.
 *
 * O UTC que estava aqui não era palpite honesto, era a hora errada disfarçada: uma conta
 * brasileira importava um .ics e ficava com os compromissos três horas fora do lugar. A RFC 5545
 * §3.3.5 diz o oposto do que fazíamos — hora sem fuso se lê no fuso de QUEM RECEBE.
 *
 * `request.cf.timezone` é o fuso IANA que a Cloudflare deriva do IP, disponível em todos os
 * planos. É um palpite de geolocalização, então serve só como alvo de conversão nesta requisição;
 * quem grava `users.time_zone` continua sendo o cadastro/Ajustes, com o fuso que o navegador diz.
 */
function edgeTimeZone(c: { req: { raw: Request } }): string | null {
  const zone = (c.req.raw as { cf?: { timezone?: string } }).cf?.timezone;
  return zone && isValidTimeZone(zone) ? zone : null;
}

async function resolveImportTimeZone(
  db: D1Database,
  userId: string,
  c: { req: { raw: Request } },
): Promise<string | null> {
  const saved = await accountTimeZone(db, userId);
  if (saved && isValidTimeZone(saved)) return saved;
  return edgeTimeZone(c);
}

async function previewIcsEvents(
  db: D1Database,
  env: AppBindings["Bindings"],
  userId: string,
  sourceId: string,
  content: string,
  timeZone: string,
): Promise<{
  name: string | null;
  events: IcsPreviewEvent[];
  ownerId: string;
  dek: CryptoKey | null;
  timeZone: string;
} | null> {
  const access = await sourceAccess(db, sourceId, userId);
  // Calendário assinado é somente leitura: nada se importa para dentro dele (#75).
  if (!access || access.type !== "calendar" || access.subscribed) return null;
  const ownerId = access.ownerId;
  const dek = await getOrCreateDek(db, env, ownerId);
  const parsed = parseIcs(content, timeZone);
  const rows = (
    await db
      .prepare("SELECT * FROM agenda_events WHERE user_id = ?1 AND source_id = ?2")
      .bind(ownerId, sourceId)
      .all<EventRow>()
  ).results;

  const exact = new Map<string, string>();
  const byUid = new Map<string, string>();
  const conflicts = new Map<string, string>();
  for (const row of rows) {
    const event = await toEvent(dek, row);
    const shaped = { ...event, recurrence: event.recurrence as ParsedIcsEvent["recurrence"] };
    exact.set(eventSignature(shaped), event.title);
    conflicts.set(conflictSignature(shaped), event.title);
    const uid = safeParse(row.payload_json).ics_uid;
    if (typeof uid === "string" && uid) byUid.set(uid, event.title);
  }

  const events = parsed.events.map<IcsPreviewEvent>((event) => {
    if (event.issues.length) return { ...event, state: "unsupported", conflict_with: null };
    const duplicateTitle = byUid.get(event.uid) ?? exact.get(eventSignature(event));
    if (duplicateTitle) return { ...event, state: "duplicate", conflict_with: duplicateTitle };
    const conflictTitle = conflicts.get(conflictSignature(event));
    if (conflictTitle) return { ...event, state: "conflict", conflict_with: conflictTitle };
    return { ...event, state: "ready", conflict_with: null };
  });
  return { name: parsed.name, events, ownerId, dek, timeZone };
}

// GET /?source_id(s)&from&to — expande as séries da(s) fonte(s) no range [from, to] (inclusivo).
//
// PERFORMANCE (medido em produção 2026-08-12: uma ida ao D1 custa ~130ms do Brasil, com o
// primário em Newark — 160ms sem consulta, 292ms com uma). A tela abria uma requisição POR
// CALENDÁRIO, cada uma pagando QUATRO idas em fila: sessão, `sourceAccess`, DEK e só então os
// dados. Hoje:
//   • `scope=calendars` — "todos os meus calendários", sem precisar dizer quais. É o que mata a
//     CASCATA: antes o cliente só podia pedir a agenda depois que /sources dissesse os ids, e
//     essa espera era uma requisição inteira (~420ms) no caminho crítico;
//   • `source_ids` — lista explícita, pra quem já sabe quais quer;
//   • `source_id` — uma só, contrato antigo intacto, 404 de quem não tem acesso incluído.
// A AUTORIZAÇÃO é subconsulta dentro da consulta de dados: nenhuma linha sai sem passar pelo
// filtro de dono-ou-membro (§9) e some mais uma ida. Sobram duas: sessão + batch.
agendaRoutes.get("/", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.query("source_id");
  const sourceIdsRaw = c.req.query("source_ids");
  const todosOsCalendarios = c.req.query("scope") === "calendars";
  const from = c.req.query("from");
  const to = c.req.query("to");
  if ((!sourceId && !sourceIdsRaw && !todosOsCalendarios) || !from || !to) {
    return c.json({ error: "missing_params" }, 400);
  }

  // teto de fontes por requisição: a lista vem da URL, então não pode virar IN (...) sem limite
  const requested = todosOsCalendarios
    ? []
    : sourceIdsRaw
      ? [
          ...new Set(
            sourceIdsRaw
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
          ),
        ]
      : [sourceId!];
  if (!todosOsCalendarios && (requested.length === 0 || requested.length > MAX_SOURCES_PER_READ)) {
    return c.json({ error: "invalid_range" }, 422);
  }

  // Valida/limita a faixa ANTES de tocar o banco: recusa data irreal, faixa invertida ou larga
  // demais (senão uma faixa forjada faz o expandSeries varrer até HARD_CAP por série → 500/DoS).
  const fromT = isoDayToUtc(from);
  const toT = isoDayToUtc(to);
  if (fromT === null || toT === null) return c.json({ error: "invalid_range" }, 422);
  const spanDays = (toT - fromT) / 86_400_000;
  if (spanDays < 0 || spanDays > MAX_RANGE_DAYS) return c.json({ error: "invalid_range" }, 422);
  const isoAround = (epoch: number) => new Date(epoch).toISOString().slice(0, 10);
  // Um instante pode cair no dia anterior/seguinte de quem lê. Expandir um dia em cada ponta
  // evita perder o evento antes da projeção; a resposta volta a ser filtrada no range pedido.
  const queryFrom = isoAround(fromT - 86_400_000);
  const queryTo = isoAround(toT + 86_400_000);

  // §9 DENTRO da consulta: `visiveis` é a subconsulta "as fontes que EU posso ler, como dono ou
  // como membro". Toda leitura abaixo passa por ela, então nenhuma linha escapa por esquecimento —
  // é a mesma garantia do `sourceAccess`, sem a ida extra ao banco. Em `scope=calendars` o recorte
  // é por TIPO em vez de por lista: o servidor já sabe quais são os calendários de quem pediu, e é
  // justamente por isso que o cliente não precisa mais esperar /sources pra perguntar.
  const ph = requested.map((_, i) => `?${i + 2}`).join(",");
  const recorte = todosOsCalendarios ? "s.type = 'calendar'" : `s.id IN (${ph})`;
  const visiveis = `SELECT s.id FROM sources s
     LEFT JOIN source_members m ON m.source_id = s.id AND m.user_id = ?1
     WHERE ${recorte} AND (s.user_id = ?1 OR m.user_id IS NOT NULL)`;

  // A janela [from, to] corta os eventos AVULSOS do passado e do futuro distante, que antes vinham
  // todos a cada abertura da tela. Série (inclusive aniversário, que grava freq=yearly) fica sempre:
  // uma semanal de 2024 ainda produz ocorrência hoje, e quem decide é o expandSeries em memória.
  // Exceção 'modify' nunca muda a DATA da ocorrência (o override troca título/hora/local), então
  // nada entra na faixa por essa porta.
  const janela = `(e.recurrence_json IS NOT NULL OR e.date BETWEEN ?${requested.length + 2} AND ?${requested.length + 3})`;
  const args = [userId, ...requested, queryFrom, queryTo];

  const [evRes, exRes, assigneeRes] = await c.env.DB.batch<
    EventRow | ExceptionRow | { event_id: string; user_id: string }
  >([
    c.env.DB.prepare(`SELECT e.* FROM agenda_events e WHERE e.source_id IN (${visiveis}) AND ${janela}`).bind(...args),
    c.env.DB.prepare(
      `SELECT ax.id, ax.series_id, ax.original_date, ax.action, ax.payload_json, ax.title_enc, ax.location_enc, ax.enc
       FROM agenda_exceptions ax
       WHERE ax.series_id IN (SELECT e.id FROM agenda_events e WHERE e.source_id IN (${visiveis}))`,
    ).bind(userId, ...requested),
    c.env.DB.prepare(`SELECT event_id, user_id FROM agenda_event_assignees WHERE source_id IN (${visiveis})`).bind(
      userId,
      ...requested,
    ),
  ]);

  const events = evRes.results as EventRow[];
  // pedir fonte que não existe (ou de outra conta) não devolve evento nenhum; com UMA fonte
  // pedida o contrato antigo continua: 404, sem dizer se ela existe e é de outro (§9).
  if (events.length === 0 && sourceId && !sourceIdsRaw) {
    const access = await sourceAccess(c.env.DB, sourceId, userId);
    if (!access) return c.json({ error: "not_found" }, 404);
  }
  const exceptions = exRes.results as ExceptionRow[];
  const assignees = new Map(
    (assigneeRes.results as { event_id: string; user_id: string }[]).map((row) => [row.event_id, row.user_id]),
  );

  // 0022: a DEK é do DONO do evento (nunca de quem pede) — um membro lendo a agenda compartilhada
  // decifra com a chave do dono, exatamente como writing.ts já faz pro Caderno compartilhado. Com
  // várias fontes numa requisição, os donos podem ser vários; getOrCreateDek cacheia por isolate.
  const deks = new Map<string, Awaited<ReturnType<typeof getOrCreateDek>>>();
  for (const dono of new Set(events.map((e) => e.user_id))) {
    deks.set(dono, await getOrCreateDek(c.env.DB, c.env, dono));
  }

  const exBySeries = new Map<string, ExceptionRow[]>();
  for (const ex of exceptions) {
    const list = exBySeries.get(ex.series_id) ?? [];
    list.push(ex);
    exBySeries.set(ex.series_id, list);
  }

  const occurrences: AgendaOccurrence[] = [];
  // O dispositivo ativo pede a agenda projetada no fuso em que está, sem gravar uma preferência
  // manual. `users.time_zone` é apenas o último contexto disponível para jobs com o app fechado.
  // Este parâmetro muda só a projeção DESTA leitura; um valor inválido é ignorado em silêncio,
  // porque um contexto torto nunca pode impedir a agenda de abrir.
  const lens = c.req.query("viewer_tz");
  const viewerTimeZone = lens && isValidTimeZone(lens) ? lens : await accountTimeZone(c.env.DB, userId);

  for (const row of events) {
    const dek = deks.get(row.user_id) ?? null;
    const ev = await toEvent(dek, row, assignees.get(row.id) ?? null);
    const seriesExceptions = exBySeries.get(ev.series_id) ?? [];
    const ruleExceptions: RecurrenceException[] = seriesExceptions.map((e) => ({
      original_date: e.original_date,
      action: e.action as "cancel" | "modify",
      moved_to: e.action === "modify" ? exceptionMovedTo(safeParse(e.payload_json)) : null,
    }));
    const rule = (ev.recurrence as Recurrence | null) ?? null;
    const occ = expandSeries(ev.date, rule, queryFrom, queryTo, ruleExceptions);

    // mapa de overrides p/ dias 'modify'. 0022: o título "só este dia" pode morar em title_enc
    // (linha cifrada por este mesmo Worker) OU embutido no payload_json em claro (linha antiga,
    // de antes desta migration/backfill) — os dois formatos coexistem até o backfill passar.
    const overrides = new Map<string, Record<string, unknown>>();
    for (const e of seriesExceptions) {
      if (e.action !== "modify") continue;
      const parsed = safeParse(e.payload_json);
      if (e.enc === 1 && e.title_enc && dek) {
        parsed.title = await decryptField(e.title_enc, dek, "agenda_exceptions", e.id, "title");
      }
      if (e.enc === 1 && e.location_enc && dek) {
        parsed.location = await decryptField(e.location_enc, dek, "agenda_exceptions", e.id, "location");
      }
      overrides.set(e.original_date, parsed);
    }

    for (const o of occ) {
      const ov = o.modified ? (overrides.get(o.original_date) ?? {}) : {};
      const startTime = ov.start_time !== undefined ? (ov.start_time as string | null) : ev.start_time;
      const endTime = ov.end_time !== undefined ? (ov.end_time as string | null) : ev.end_time;
      const allDay = typeof ov.all_day === "boolean" ? ov.all_day : ev.all_day;
      const viewerStart =
        !allDay && startTime && ev.time_zone && viewerTimeZone
          ? convertWallTime(o.date, startTime, ev.time_zone, viewerTimeZone)
          : null;
      const viewerEnd =
        !allDay && endTime && ev.time_zone && viewerTimeZone
          ? convertWallTime(o.date, endTime, ev.time_zone, viewerTimeZone)
          : null;
      const viewerDate = viewerStart?.date ?? o.date;
      if (viewerDate < from || viewerDate > to) continue;
      // A projeção só EXISTE quando de fato move o relógio. Zona igual (ou zona diferente com o
      // mesmo offset, tipo São Paulo e Buenos Aires) devolve o próprio horário — e mandar isso como
      // "viewer_*" fazia a tela imprimir "America/Sao_Paulo" embaixo de um evento que está no fuso
      // de casa. Quem lê a resposta pode confiar: viewer_* presente = leitura deslocada.
      const shifted = !!viewerStart && (viewerStart.date !== o.date || viewerStart.time !== startTime);
      occurrences.push({
        event_id: ev.id,
        series_id: ev.series_id,
        source_id: ev.source_id,
        date: o.date,
        ...(o.original_date !== o.date ? { original_date: o.original_date } : {}),
        title: typeof ov.title === "string" ? ov.title : ev.title,
        location: ov.location !== undefined ? (ov.location as string | null) : ev.location,
        task_source_id: ev.task_source_id,
        event_kind: ev.event_kind,
        birth_year: ev.birth_year,
        assignee_id: ev.assignee_id,
        start_time: startTime,
        end_time: endTime,
        time_zone: ev.time_zone ?? null,
        ...(shifted
          ? { viewer_date: viewerDate, viewer_start_time: viewerStart!.time, viewer_end_time: viewerEnd?.time ?? null }
          : {}),
        // override de "só este dia" também vale para all_day (auditoria de Agenda: antes o
        // servidor descartava o all_day da exceção modify e o dia herdava o da série).
        all_day: allDay,
        tone: ov.tone !== undefined ? (ov.tone as string | null) : ev.tone,
        modified: o.modified,
        source_key: sourceKey(ev.source_id, o.original_date, ev.id),
        recurrence: ev.recurrence,
        remind_days: ev.remind_days,
      });
    }
  }

  occurrences.sort(
    (a, b) =>
      (a.viewer_date ?? a.date).localeCompare(b.viewer_date ?? b.date) ||
      (a.viewer_start_time ?? a.start_time ?? "").localeCompare(b.viewer_start_time ?? b.start_time ?? ""),
  );

  return c.json({ occurrences });
});

// POST /ics/preview — lê sem gravar. A UI só oferece seleção depois desta resposta.
agendaRoutes.post("/ics/preview", zValidator("json", agendaIcsPreviewSchema), async (c) => {
  const userId = c.var.userId;
  const { source_id, content } = c.req.valid("json");
  const timeZone = await resolveImportTimeZone(c.env.DB, userId, c);
  if (!timeZone) return c.json({ error: "time_zone_unknown" }, 409);
  const preview = await previewIcsEvents(c.env.DB, c.env, userId, source_id, content, timeZone);
  if (!preview) return c.json({ error: "not_found" }, 404);
  const counts = preview.events.reduce((out, event) => ({ ...out, [event.state]: out[event.state] + 1 }), {
    ready: 0,
    conflict: 0,
    duplicate: 0,
    unsupported: 0,
  } as Record<IcsPreviewState, number>);
  return c.json({ name: preview.name, events: preview.events, counts });
});

// POST /ics/fetch — o link público (iCloud) vira o MESMO preview do arquivo escolhido à mão.
//
// Quem tem só iPhone não consegue exportar um .ics: o app Calendário não exporta e o iCloud.com
// também não. Sobra o "Calendário Público", que é um endereço servindo ICS. Buscar por ele é o
// que faz a importação existir no celular — e é a única rota do produto onde o servidor busca um
// endereço que veio de fora. Daí o cerco: crivo de host antes do fetch, redirecionamento
// revalidado a cada salto, teto de tamanho, prazo curto e o corpo tendo que ser um calendário.
// A resposta devolve o `content` junto porque o import relê o mesmo texto para recalcular
// duplicata/conflito — o mesmo contrato do arquivo, sem uma segunda ida à rede.
agendaRoutes.post("/ics/fetch", zValidator("json", agendaIcsFetchSchema), async (c) => {
  const userId = c.var.userId;
  const { source_id, url } = c.req.valid("json");

  // O acesso à fonte é checado ANTES de sair buscando: sem isso, qualquer conta logada usaria
  // a rota como buscador de terceiros mesmo sem ter agenda nenhuma.
  const access = await sourceAccess(c.env.DB, source_id, userId);
  if (!access || access.type !== "calendar") return c.json({ error: "not_found" }, 404);
  if (access.subscribed) return c.json({ error: "read_only" }, 403);

  const fetched = await fetchCalendarLink(c.env, url);
  if (!fetched.ok) return c.json({ error: fetched.error }, fetched.status);
  if ("notModified" in fetched) return c.json({ error: "link_unreachable" }, 502);
  const content = fetched.content;

  const timeZone = await resolveImportTimeZone(c.env.DB, userId, c);
  if (!timeZone) return c.json({ error: "time_zone_unknown" }, 409);
  const preview = await previewIcsEvents(c.env.DB, c.env, userId, source_id, content, timeZone);
  if (!preview) return c.json({ error: "not_found" }, 404);
  const counts = preview.events.reduce((out, event) => ({ ...out, [event.state]: out[event.state] + 1 }), {
    ready: 0,
    conflict: 0,
    duplicate: 0,
    unsupported: 0,
  } as Record<IcsPreviewState, number>);
  return c.json({ name: preview.name, events: preview.events, counts, content });
});

// POST /ics/import — reabre o MESMO arquivo, recalcula duplicatas/conflitos e só então grava.
agendaRoutes.post("/ics/import", zValidator("json", agendaIcsImportSchema), async (c) => {
  const userId = c.var.userId;
  const { source_id, content, selected_ids, conflict_strategy } = c.req.valid("json");
  const timeZone = await resolveImportTimeZone(c.env.DB, userId, c);
  if (!timeZone) return c.json({ error: "time_zone_unknown" }, 409);
  const preview = await previewIcsEvents(c.env.DB, c.env, userId, source_id, content, timeZone);
  if (!preview) return c.json({ error: "not_found" }, 404);

  const selected = new Set(selected_ids);
  const candidates = preview.events.filter((event) => selected.has(event.id));
  const accepted = candidates.filter(
    (event) => event.state === "ready" || (event.state === "conflict" && conflict_strategy === "keep_both"),
  );
  const currentEvents = await c.env.DB.prepare(
    `SELECT COUNT(*) AS n FROM agenda_events WHERE user_id = ?1 AND ${OWN_EVENTS}`,
  )
    .bind(preview.ownerId)
    .first<{ n: number }>();
  if ((currentEvents?.n ?? 0) + accepted.length > LIMITS.agendaEvents)
    return c.json({ error: "limit_reached", limit: "agendaEvents" }, 422);

  const exceptionTotal = accepted.reduce((n, event) => n + event.exclusions.length + event.modifications.length, 0);
  const currentExceptions = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM agenda_exceptions WHERE user_id = ?1")
    .bind(preview.ownerId)
    .first<{ n: number }>();
  if ((currentExceptions?.n ?? 0) + exceptionTotal > LIMITS.agendaExceptions)
    return c.json({ error: "limit_reached", limit: "agendaExceptions" }, 422);

  const statements: D1PreparedStatement[] = [];
  for (const event of accepted) {
    const id = crypto.randomUUID();
    let storeTitle = event.title;
    let storeLocation = event.location;
    let titleEnc: string | null = null;
    let locationEnc: string | null = null;
    let enc = 0;
    if (preview.dek) {
      titleEnc = await encryptField(event.title, preview.dek, "agenda_events", id, "title");
      if (event.location)
        locationEnc = await encryptField(event.location, preview.dek, "agenda_events", id, "location");
      storeTitle = "";
      storeLocation = event.location ? "" : null;
      enc = 1;
    }
    statements.push(
      c.env.DB.prepare(
        `INSERT INTO agenda_events
         (id, user_id, source_id, series_id, title, date, start_time, end_time, all_day, tone,
          recurrence_json, payload_json, title_enc, location, location_enc, enc, remind_days, time_zone)
       VALUES (?1, ?2, ?3, ?1, ?4, ?5, ?6, ?7, ?8, NULL, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)`,
      ).bind(
        id,
        preview.ownerId,
        source_id,
        storeTitle,
        event.date,
        event.start_time,
        event.end_time,
        event.all_day ? 1 : 0,
        event.recurrence ? JSON.stringify(event.recurrence) : null,
        JSON.stringify({ ics_uid: event.uid }),
        titleEnc,
        storeLocation,
        locationEnc,
        enc,
        // o VALARM do arquivo vira lembrete daqui (aproximado pra 0/1/2 dias — ver shared/ics.ts)
        event.remind_days,
        event.all_day || !event.start_time ? null : preview.timeZone,
      ),
    );

    for (const originalDate of event.exclusions) {
      statements.push(
        c.env.DB.prepare(
          `INSERT INTO agenda_exceptions (id, user_id, series_id, original_date, action, payload_json, enc)
         VALUES (?1, ?2, ?3, ?4, 'cancel', '{}', 0)`,
        ).bind(crypto.randomUUID(), preview.ownerId, id, originalDate),
      );
    }
    for (const modification of event.modifications) {
      const exceptionId = crypto.randomUUID();
      let modificationTitleEnc: string | null = null;
      let modificationLocationEnc: string | null = null;
      let modificationEnc = 0;
      const payload: Record<string, unknown> = {
        start_time: modification.start_time,
        end_time: modification.end_time,
        all_day: modification.all_day,
        ...(modification.date ? { date: modification.date } : {}),
      };
      if (preview.dek) {
        modificationTitleEnc = await encryptField(
          modification.title,
          preview.dek,
          "agenda_exceptions",
          exceptionId,
          "title",
        );
        if (modification.location)
          modificationLocationEnc = await encryptField(
            modification.location,
            preview.dek,
            "agenda_exceptions",
            exceptionId,
            "location",
          );
        modificationEnc = 1;
      } else {
        payload.title = modification.title;
        payload.location = modification.location;
      }
      statements.push(
        c.env.DB.prepare(
          `INSERT INTO agenda_exceptions
           (id, user_id, series_id, original_date, action, payload_json, title_enc, location_enc, enc)
         VALUES (?1, ?2, ?3, ?4, 'modify', ?5, ?6, ?7, ?8)`,
        ).bind(
          exceptionId,
          preview.ownerId,
          id,
          modification.original_date,
          JSON.stringify(payload),
          modificationTitleEnc,
          modificationLocationEnc,
          modificationEnc,
        ),
      );
    }
  }
  if (statements.length) await c.env.DB.batch(statements);

  return c.json({
    imported: accepted.length,
    skipped_duplicates: candidates.filter((event) => event.state === "duplicate").length,
    skipped_conflicts:
      candidates.filter((event) => event.state === "conflict").length -
      (conflict_strategy === "keep_both" ? accepted.filter((event) => event.state === "conflict").length : 0),
    skipped_unsupported: candidates.filter((event) => event.state === "unsupported").length,
  });
});

// POST /ics/export — arquivo legível gerado no servidor, onde os títulos já podem ser decifrados.
agendaRoutes.post("/ics/export", zValidator("json", agendaIcsExportSchema), async (c) => {
  const userId = c.var.userId;
  const { source_id, scope, from, to, event_ids } = c.req.valid("json");
  if (scope === "range") {
    const fromT = isoDayToUtc(from!);
    const toT = isoDayToUtc(to!);
    const spanDays = fromT === null || toT === null ? -1 : (toT - fromT) / 86_400_000;
    if (fromT === null || toT === null || spanDays < 0 || spanDays > MAX_RANGE_DAYS)
      return c.json({ error: "invalid_range" }, 422);
  }
  const access = await sourceAccess(c.env.DB, source_id, userId);
  if (!access || access.type !== "calendar") return c.json({ error: "not_found" }, 404);
  const selected = new Set(event_ids ?? []);
  const out: IcsExportEvent[] = [];
  for (const item of await loadExportItems(c.env, access.ownerId, [source_id])) {
    if (scope === "selected" && !selected.has(item.id)) continue;
    if (
      scope === "range" &&
      expandSeries(item.ics.date, item.ics.recurrence as Recurrence | null, from!, to!, item.ruleExceptions).length ===
        0
    )
      continue;
    out.push(item.ics);
  }
  const body = serializeIcs(out, "eutimea");
  return c.body(body, 200, {
    "content-type": "text/calendar; charset=utf-8",
    "content-disposition": 'attachment; filename="eutimea-agenda.ics"',
    "cache-control": "no-store",
  });
});

// POST /events — cria evento (único ou recorrente). series_id = id do mestre.
agendaRoutes.post("/events", zValidator("json", createEventSchema), async (c) => {
  const body = c.req.valid("json");
  const prepared = await prepareAgendaEventCreate(c.env, c.var.userId, body);
  if (!prepared.ok) {
    if (prepared.error === "not_found") return c.json({ error: prepared.error }, 404);
    if (prepared.error === "read_only") return c.json({ error: prepared.error }, 403);
    if (prepared.error === "limit_reached") return c.json({ error: prepared.error, limit: "agendaEvents" }, 422);
    return c.json({ error: prepared.error }, 422);
  }
  await c.env.DB.batch(prepared.statements);
  const row = await c.env.DB.prepare("SELECT * FROM agenda_events WHERE id = ?1").bind(prepared.id).first<EventRow>();
  return c.json({ event: await toEvent(prepared.dek, row!, body.assignee_id ?? null) }, 201);
});

// PATCH /events/:id — edita a SÉRIE inteira (título/horário/tom/recorrência).
agendaRoutes.patch("/events/:id", zValidator("json", updateEventSchema), async (c) => {
  const eventId = c.req.param("id");
  const prepared = await prepareAgendaEventUpdate(c.env, c.var.userId, eventId, c.req.valid("json"));
  if (!prepared.ok)
    return c.json(
      { error: prepared.error },
      prepared.error === "not_found" ? 404 : prepared.error === "read_only" ? 403 : 422,
    );
  await c.env.DB.batch(prepared.statements);
  const row = await c.env.DB.prepare("SELECT * FROM agenda_events WHERE id = ?1").bind(eventId).first<EventRow>();
  const assigned = await c.env.DB.prepare("SELECT user_id FROM agenda_event_assignees WHERE event_id = ?1")
    .bind(eventId)
    .first<{ user_id: string }>();
  return c.json({ event: await toEvent(prepared.dek, row!, assigned?.user_id ?? null) });
});

// DELETE /events/:id — apaga a série inteira (+ suas exceções).
agendaRoutes.delete("/events/:id", async (c) => {
  const userId = c.var.userId;
  const eventId = c.req.param("id");

  const result = await deleteAgendaEvent(c.env.DB, userId, eventId);
  if (!result.ok) return c.json({ error: result.error }, result.error === "read_only" ? 403 : 404);

  return c.json({ deleted: true });
});

// POST /exceptions — cancela ou modifica UMA ocorrência (este dia, não a série).
agendaRoutes.post("/exceptions", zValidator("json", createExceptionSchema), async (c) => {
  const result = await upsertAgendaException(c.env, c.var.userId, c.req.valid("json"));
  if (!result.ok) {
    if (result.error === "not_found") return c.json({ error: result.error }, 404);
    if (result.error === "read_only") return c.json({ error: result.error }, 403);
    if (result.error === "conflict") return c.json({ error: result.error }, 409);
    return c.json({ error: result.error, limit: "agendaExceptions" }, 422);
  }
  return c.json({ ok: true });
});

// DELETE /exceptions — remove uma exceção (volta a ocorrência ao padrão da série).
agendaRoutes.delete("/exceptions", async (c) => {
  const userId = c.var.userId;
  const seriesId = c.req.query("series_id");
  const originalDate = c.req.query("original_date");
  if (!seriesId || !originalDate) return c.json({ error: "missing_params" }, 400);

  // resolve a fonte da série → acesso; escopa o delete pelo DONO
  const serRow = await c.env.DB.prepare("SELECT source_id, user_id FROM agenda_events WHERE series_id = ?1 LIMIT 1")
    .bind(seriesId)
    .first<{ source_id: string; user_id: string }>();
  if (!serRow) return c.json({ deleted: true }); // já não existe: idempotente
  const access = await sourceAccess(c.env.DB, serRow.source_id, userId);
  if (!access) return c.json({ error: "not_found" }, 404);

  await c.env.DB.prepare("DELETE FROM agenda_exceptions WHERE user_id = ?1 AND series_id = ?2 AND original_date = ?3")
    .bind(access.ownerId, seriesId, originalDate)
    .run();

  return c.json({ deleted: true });
});

// POST /enc/backfill — converte em lote os eventos e exceções AINDA em claro (enc=0) pro regime
// 'server' (mesmo padrão de worker/routes/writing.ts). Escopado direto por user_id: eventos e
// exceções sempre gravam o user_id do DONO da fonte (nunca de um membro que edita uma agenda
// compartilhada), então rodar "pelas minhas linhas" já cobre exatamente o que esta conta tem
// autoridade de cifrar (CONTRACTS §9). Retomável: um lote por chamada; quem chama repete até
// `remaining` chegar a 0 — mesma guarda `WHERE enc = 0` que torna a corrida com escrita
// concorrente inofensiva (uma linha tocada entre o SELECT e o UPDATE já está enc=1 e o UPDATE
// simplesmente não a encontra).
const AGENDA_BACKFILL_BATCH = 50;
agendaRoutes.post("/enc/backfill", async (c) => {
  const userId = c.var.userId;

  const dek = await getOrCreateDek(c.env.DB, c.env, userId);
  if (!dek) return c.json({ error: "encryption_disabled" }, 422); // sem CONTENT_KEK — nada a fazer

  const evBatch = await c.env.DB.prepare(
    "SELECT id, title, location FROM agenda_events WHERE user_id = ?1 AND enc = 0 LIMIT ?2",
  )
    .bind(userId, AGENDA_BACKFILL_BATCH)
    .all<{ id: string; title: string; location: string | null }>();

  let convertedEvents = 0;
  for (const row of evBatch.results) {
    const titleEnc = await encryptField(row.title, dek, "agenda_events", row.id, "title");
    const locationEnc = row.location
      ? await encryptField(row.location, dek, "agenda_events", row.id, "location")
      : null;
    const res = await c.env.DB.prepare(
      `UPDATE agenda_events SET title = '', title_enc = ?1, location = CASE WHEN location IS NULL THEN NULL ELSE '' END,
                                location_enc = ?2, enc = 1
       WHERE id = ?3 AND user_id = ?4 AND enc = 0`,
    )
      .bind(titleEnc, locationEnc, row.id, userId)
      .run();
    if (res.meta.changes > 0) convertedEvents++;
  }

  // exceções 'modify' que ainda carregam o título DENTRO do payload_json (formato pré-0022).
  // 'cancel' nunca entra aqui (nunca teve título pra mover) — fica enc=0 pra sempre, e é o
  // estado CORRETO pra ela, não "pendente" (mesmo pacto do caminho de escrita acima).
  const exBatch = await c.env.DB.prepare(
    "SELECT id, payload_json FROM agenda_exceptions WHERE user_id = ?1 AND enc = 0 AND action = 'modify' LIMIT ?2",
  )
    .bind(userId, AGENDA_BACKFILL_BATCH)
    .all<{ id: string; payload_json: string }>();

  let convertedExceptions = 0;
  for (const row of exBatch.results) {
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
    // marca enc=1 mesmo quando não havia título pra mover (anomalia rara: 'modify' sem título) —
    // garante que o lote AVANÇA a cada chamada em vez de reprocessar as mesmas linhas pra sempre.
    const res = await c.env.DB.prepare(
      `UPDATE agenda_exceptions SET payload_json = ?1, title_enc = ?2, location_enc = ?3, enc = 1
       WHERE id = ?4 AND user_id = ?5 AND enc = 0`,
    )
      .bind(JSON.stringify(restPayload), titleEnc, locationEnc, row.id, userId)
      .run();
    if (res.meta.changes > 0) convertedExceptions++;
  }

  const remainingEvents = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM agenda_events WHERE user_id = ?1 AND enc = 0",
  )
    .bind(userId)
    .first<{ n: number }>();
  const remainingExceptions = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM agenda_exceptions WHERE user_id = ?1 AND enc = 0 AND action = 'modify'",
  )
    .bind(userId)
    .first<{ n: number }>();

  return c.json({
    converted: convertedEvents + convertedExceptions,
    remaining: (remainingEvents?.n ?? 0) + (remainingExceptions?.n ?? 0),
  });
});
