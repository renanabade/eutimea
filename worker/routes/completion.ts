// worker/routes/completion.ts — o coração: UMA linha por chave canônica (CONTRACTS §1–2).
//
// Marcar a partir do Today, do calendário ou da página-fonte cai TUDO aqui e escreve a
// mesma source_key em completion_log. Mutação ESTREITA (CONTRACTS §10): uma linha por vez.

import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import { toggleCompletionSchema, setFlagSchema } from "../../shared/schemas";
import { parseKey } from "../../shared/keys";
import { chunk } from "../../shared/chunk";
import { computeRhythmProgress, rhythmDayProgress, RHYTHM_STREAK_WINDOW_DAYS } from "../../shared/rhythmStreak";
import { fromIso, isoDate, mondayOf } from "../../shared/occurrence";
import { sourceAccess, sharedSourceIds } from "../lib/access";
import { decryptTitle } from "../lib/sourceCrypto";
import { setCompletion } from "../sources/completion";
import {
  dbInstant as instanteDoBanco,
  localDay as diaLocal,
  buyFreeze,
  endPause,
  pauseStreak,
  readAccountStreak,
  type AccountStreakResponse,
} from "../lib/accountStreak";
import { FREEZE_PRICE_XP } from "../../shared/xp";
import { hasFeature } from "../lib/entitlements";
import { FREE_HISTORY_DAYS, historyWindowStart } from "../../shared/premium/limits";
import type { AppBindings } from "../env";

export const completionRoutes = new Hono<AppBindings>();

/** HTTP preserves its existing validation and status codes; the operation is shared with chat. */
completionRoutes.post("/toggle", zValidator("json", toggleCompletionSchema), async (c) => {
  const result = await setCompletion(c.env.DB, c.var.userId, c.req.valid("json"));
  if (!result.ok)
    return c.json(
      { error: result.error },
      result.error === "unknown_source" ? 422 : result.error === "invalid_date" ? 400 : 404,
    );
  return c.json(result.data);
});

/** A SEQUÊNCIA DA CONTA (ARCHITECTURE §13): créditos gravados por setCompletion, reconstruídos do
 *  histórico na primeira leitura. Só a conta da sessão; dia de hoje pelo fuso da conta. */
function accountStreakJson(streak: AccountStreakResponse) {
  return {
    current: streak.current,
    best: streak.best,
    today: streak.today,
    today_credited: streak.todayCredited,
    week: streak.week,
    yesterday: streak.yesterday,
    progress_hidden: streak.progressHidden,
    celebrations_hidden: streak.celebrationsHidden,
    freezes: { available: streak.freezesAvailable, cap: streak.freezeCap },
    recovery: streak.recovery,
    today_counts: streak.todayCounts,
    complete_days: streak.completeDays,
    level: {
      level: streak.level.level,
      xp: streak.level.xp,
      into: streak.level.into,
      span: streak.level.span,
      up_today: streak.level.levelUpToday,
    },
    missions: streak.missions,
    card: streak.card,
    week_xp: streak.weekXp,
    nudged_by: streak.nudgedBy,
    milestones: streak.milestones,
    reward: {
      cards_to_next: streak.reward.cardsToNext,
      cooldown_until: streak.reward.cooldownUntil,
      premium_until: streak.reward.premiumUntil,
      granted_today: streak.reward.grantedToday,
      is_premium: streak.reward.isPremium,
    },
    credited_days: streak.creditedDays,
    xp_balance: streak.xpBalance,
    freeze: { price: FREEZE_PRICE_XP, bought_today: streak.freezeBoughtToday },
    pause: streak.pause,
  };
}

completionRoutes.get("/account-streak", async (c) => {
  const userId = c.var.userId;
  const expected = c.req.header("X-Eutimea-Account");
  if (expected !== undefined && expected !== userId) return c.json({ error: "account_mismatch" }, 409);
  return c.json(accountStreakJson(await readAccountStreak(c.env.DB, userId)));
});

/** Troca saldo de XP por um congelamento: uma por dia, abaixo do limite e com saldo. */
completionRoutes.post("/account-streak/freeze", async (c) => {
  const result = await buyFreeze(c.env.DB, c.var.userId);
  if (!result.ok) return c.json({ error: result.error }, 409);
  return c.json(accountStreakJson(result.streak));
});

/** Pausa planejada da sequência (Premium): começa em `start` e dura `days` dias. */
completionRoutes.post("/account-streak/pause", async (c) => {
  const body = await c.req
    .json<{ start?: unknown; days?: unknown }>()
    .catch(() => ({}) as { start?: unknown; days?: unknown });
  const result = await pauseStreak(c.env.DB, c.var.userId, body.start, body.days);
  if (!result.ok)
    return c.json(
      { error: result.error },
      result.error === "premium_required" ? 403 : result.error === "invalid" ? 400 : 409,
    );
  return c.json(accountStreakJson(result.streak));
});

completionRoutes.delete("/account-streak/pause", async (c) =>
  c.json(accountStreakJson(await endPause(c.env.DB, c.var.userId))),
);

/** O PROGRESSO DO RITMO parte do completion_log e conserva reconhecimentos em registro próprio.
 *  A `source_key` do ritmo é
 *  `${sourceId}|week-<segunda>-dow-<n>|${itemId}` — ou seja, a data local em que a marca foi feita
 *  já está gravada na chave, e o passado se reconstrói dela.
 *
 *  Quem diz que dia é HOJE é o servidor, pelo `users.time_zone` — nunca o relógio do cliente, que
 *  faria a mesma conta responder coisas diferentes em duas abas. A regra completa (dia neutro, hoje
 *  em aberto, item novo que não cobra o passado) mora em shared/rhythmStreak.ts. */
completionRoutes.get("/rhythm-streak", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.query("source_id") ?? "";
  if (!sourceId) return c.json({ error: "unknown_source" }, 422);

  // §9: sem acesso à fonte, not_found — a sequência de outra conta não vaza nem por contagem.
  const access = await sourceAccess(c.env.DB, sourceId, userId);
  if (!access) return c.json({ error: "not_found" }, 404);
  if (access.type !== "rhythm") return c.json({ error: "not_a_rhythm" }, 422);

  // Consultas agrupadas em lotes (#90 B6): cada `batch` é uma ida ao D1.
  const [userResult, itensResult] = await c.env.DB.batch<unknown>([
    c.env.DB.prepare(
      "SELECT time_zone,rhythm_progress_hidden,rhythm_celebrations_hidden FROM users WHERE id = ?1",
    ).bind(userId),
    c.env.DB.prepare("SELECT id, payload_json, kind, hidden, created_at FROM source_items WHERE source_id = ?1").bind(
      sourceId,
    ),
  ]);
  const user = (userResult!.results[0] ?? null) as {
    time_zone: string | null;
    rhythm_progress_hidden: number;
    rhythm_celebrations_hidden: number;
  } | null;
  const itens = {
    results: itensResult!.results as {
      id: string;
      payload_json: string;
      kind: string | null;
      hidden: number;
      created_at: string;
    }[],
  };
  const hoje = diaLocal(new Date(), user?.time_zone ?? null);

  const slots = itens.results
    // âncora é referência fixa, nunca vira checkbox — o motor a ignora e a sequência também
    .filter((r) => r.hidden !== 1 && r.kind !== "anchor")
    .map((r) => {
      let dow: unknown;
      try {
        dow = (JSON.parse(r.payload_json) as { dow?: unknown }).dow;
      } catch {
        dow = undefined;
      }
      // o item não pode ser cobrado nos dias em que ele ainda não existia
      return { itemId: r.id, dow, since: diaLocal(instanteDoBanco(r.created_at), user?.time_zone ?? null) };
    });

  // Faixa por scope_key em vez de varrer a fonte inteira: a chave começa com a SEGUNDA da semana
  // em largura fixa, então a comparação de string é uma faixa de verdade (e usa o índice de 0014).
  const inicioJanela = fromIso(hoje);
  inicioJanela.setDate(inicioJanela.getDate() - (RHYTHM_STREAK_WINDOW_DAYS - 1));
  const piso = `week-${mondayOf(inicioJanela)}`;
  // Os dias já reconhecidos são lidos desde o início da janela, junto com as marcas; o filtro por
  // `consideredSince` é feito aqui. Faltar algum só repetiria um INSERT OR IGNORE.
  const [marcasResult, existingResult] = await c.env.DB.batch<unknown>([
    c.env.DB.prepare(
      "SELECT source_key FROM completion_log WHERE source_id = ?1 AND done = 1 AND scope_key >= ?2",
    ).bind(sourceId, piso),
    c.env.DB.prepare(
      "SELECT local_date FROM rhythm_day_recognitions WHERE user_id=?1 AND source_id=?2 AND local_date>=?3",
    ).bind(userId, sourceId, mondayOf(inicioJanela)),
  ]);
  const marcas = { results: marcasResult!.results as { source_key: string }[] };

  const doneKeys = new Set(marcas.results.map((r) => r.source_key));
  const progress = computeRhythmProgress({ sourceId, slots, doneKeys, today: hoje });
  const recognizedAt = new Date().toISOString();
  const existingDates = new Set(
    (existingResult!.results as { local_date: string }[])
      .filter((row) => row.local_date >= progress.consideredSince)
      .map((row) => row.local_date),
  );
  // Só dia já fechado: o de hoje é gravado (e retirado) junto da marca, em setCompletion. Gravar
  // aqui corria com o desmarcar e deixava +20 XP para trás.
  const completedDates = progress.days
    .filter((day) => day.state === "complete" && day.date < hoje && !existingDates.has(day.date))
    .map((day) => day.date);
  const recognize = (date: string) =>
    c.env.DB.prepare(
      "INSERT OR IGNORE INTO rhythm_day_recognitions(user_id,source_id,local_date,recognized_at) VALUES (?1,?2,?3,?4)",
    ).bind(userId, sourceId, date, recognizedAt);
  const lotes = chunk(completedDates, 50);
  for (const dates of lotes.slice(0, -1)) await c.env.DB.batch(dates.map(recognize));
  const thresholds = [7, 30, 100];
  const total = "(SELECT COUNT(*) FROM rhythm_day_recognitions WHERE user_id=?1 AND source_id=?2)";
  // Último lote: reconhecimentos, estado, contagem e marcos na mesma ida; o batch é sequencial,
  // então a contagem e os marcos já enxergam os dias inseridos acima.
  const finais = await c.env.DB.batch<unknown>([
    ...(lotes.at(-1) ?? []).map(recognize),
    c.env.DB.prepare(
      `INSERT INTO rhythm_progress_state(user_id,source_id,considered_since,best_streak,updated_at)
       VALUES (?1,?2,?3,?4,?5)
       ON CONFLICT(user_id,source_id) DO UPDATE SET
         considered_since=MIN(considered_since,excluded.considered_since),
         best_streak=MAX(best_streak,excluded.best_streak),updated_at=excluded.updated_at`,
    ).bind(userId, sourceId, progress.consideredSince, progress.best, recognizedAt),
    ...thresholds.map((days) =>
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO rhythm_milestones(user_id,source_id,days,achieved_at) SELECT ?1,?2,?3,?4 WHERE ${total}>=?3`,
      ).bind(userId, sourceId, days, recognizedAt),
    ),
    c.env.DB.prepare(`SELECT ${total} AS total`).bind(userId, sourceId),
    c.env.DB.prepare(
      "SELECT days,achieved_at FROM rhythm_milestones WHERE user_id=?1 AND source_id=?2 ORDER BY days",
    ).bind(userId, sourceId),
    c.env.DB.prepare(
      "SELECT considered_since,best_streak FROM rhythm_progress_state WHERE user_id=?1 AND source_id=?2",
    ).bind(userId, sourceId),
  ]);
  const tail = finais.slice(-(thresholds.length + 4)); // estado, marcos, contagem, marcos gravados, estado salvo
  const milestoneResults = tail.slice(1, 1 + thresholds.length);
  const count = (tail[1 + thresholds.length]!.results[0] ?? null) as { total: number } | null;
  const newlyAchieved = thresholds.filter((_, index) => (milestoneResults[index]?.meta.changes ?? 0) > 0);
  const milestones = { results: tail[2 + thresholds.length]!.results as { days: number; achieved_at: string }[] };
  const saved = (tail[3 + thresholds.length]!.results[0] ?? null) as {
    considered_since: string;
    best_streak: number;
  } | null;
  const monday = fromIso(mondayOf(fromIso(hoje)));
  const week = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(monday);
    day.setDate(day.getDate() + index);
    return rhythmDayProgress(sourceId, slots, doneKeys, isoDate(day), hoje);
  });

  return c.json({
    current: progress.current,
    best: Math.max(progress.best, saved?.best_streak ?? 0),
    today: progress.today,
    week,
    recognized_days: count?.total ?? 0,
    milestones: milestones.results,
    new_milestones: newlyAchieved,
    considered_since: saved?.considered_since ?? progress.consideredSince,
    progress_hidden: user?.rhythm_progress_hidden === 1,
    celebrations_hidden: user?.rhythm_celebrations_hidden === 1,
  });
});

/** Flags de item (reading_list 3-estados: lido → relendo). source_key é o espaço compartilhado. */
completionRoutes.post("/flag", zValidator("json", setFlagSchema), async (c) => {
  const userId = c.var.userId;
  const { source_key, flag, value } = c.req.valid("json");

  // item_flags compartilha o espaço de chave do completion_log → mesma guarda anti-órfã.
  // parseKey lança em chave malformada — pro cliente é o mesmo caso: fonte desconhecida.
  let sourceId: string;
  try {
    sourceId = parseKey(source_key).sourceId;
  } catch {
    return c.json({ error: "unknown_source" }, 422);
  }
  // Numa fonte COMPARTILHADA a flag é estado COMUM (o "relendo", a carga do treino) — quem tem
  // acesso (dono OU membro) lê e escreve, como o /toggle. sourceAccess barra quem não é membro (§9).
  const access = await sourceAccess(c.env.DB, sourceId, userId);
  if (!access) return c.json({ error: "unknown_source" }, 422);

  if (value === null || value === undefined) {
    // desmarcar apaga a flag COMUM por chave — não trava em quem a pôs (senão o membro não limpa)
    await c.env.DB.prepare("DELETE FROM item_flags WHERE source_key = ?1 AND flag = ?2").bind(source_key, flag).run();
    return c.json({ source_key, flag, value: null });
  }

  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `INSERT INTO item_flags (id, user_id, source_id, source_key, flag, value, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT(source_key, flag) DO UPDATE SET value = ?6, user_id = ?2, source_id = ?3, updated_at = ?7`,
  )
    .bind(crypto.randomUUID(), userId, sourceId, source_key, flag, value, now)
    .run();

  return c.json({ source_key, flag, value });
});

/** Flags de itens de uma fonte. Dono OU membro (estado comum); sem acesso → vazio (§9, não vaza). */
completionRoutes.get("/flags", async (c) => {
  const userId = c.var.userId;
  const sourceId = c.req.query("source_id") ?? "";
  if (!sourceId) return c.json({ flags: [] });

  const access = await sourceAccess(c.env.DB, sourceId, userId);
  if (!access) return c.json({ flags: [] });

  const rows = await c.env.DB.prepare("SELECT source_key, flag, value FROM item_flags WHERE source_id = ?1")
    .bind(sourceId)
    .all<{ source_key: string; flag: string; value: string | null }>();

  return c.json({ flags: rows.results });
});

/** Histórico do concluído: itens marcados (done) nos últimos N dias, com título resolvido. Read-only,
 * factual — "o que você fez", não placar (sem streak/score). Item removido sai do histórico. */
completionRoutes.get("/history", async (c) => {
  const userId = c.var.userId;
  const asked = Number(c.req.query("days") ?? 30);
  // Sem Premium, o Histórico é a mesma prévia das Estatísticas: os últimos 7 dias (contando hoje)
  // no fuso da conta, por mais que o cliente peça.
  const full = await hasFeature(c.env.DB, userId, "statistics");
  const days = Math.min(full ? 365 : FREE_HISTORY_DAYS, Math.max(1, Number.isFinite(asked) ? Math.floor(asked) : 30));
  const user = await c.env.DB.prepare("SELECT time_zone FROM users WHERE id = ?1")
    .bind(userId)
    .first<{ time_zone: string | null }>();
  const timeZone = user?.time_zone ?? null;
  const firstDay = historyWindowStart(diaLocal(new Date(), timeZone), days);
  // Busca com folga de um dia em UTC e corta pelo dia local da conta.
  const since = new Date(Date.now() - (days + 1) * 86_400_000).toISOString();

  const fetched = await c.env.DB.prepare(
    `SELECT source_key, source_id, completed_at FROM completion_log
     WHERE user_id = ?1 AND done = 1 AND completed_at IS NOT NULL AND completed_at >= ?2
     ORDER BY completed_at DESC LIMIT 500`,
  )
    .bind(userId, since)
    .all<{ source_key: string; source_id: string | null; completed_at: string }>();
  const completions = {
    results: fetched.results.filter((row) => diaLocal(instanteDoBanco(row.completed_at), timeZone) >= firstDay),
  };

  // Resolve em JS: itemKey → título do item; source_id → título/cor da fonte.
  // 0023: title/title_enc/enc são Classe C (docs/ENCRYPTION.md) — sem decifrar aqui, o
  // Histórico mostraria toda linha em branco assim que a cifra ligasse (decryptTitle aceita
  // qualquer linha no formato {id,user_id,title,title_enc,enc}, sirva de source_items ou sources).
  const items = await c.env.DB.prepare(`SELECT id, user_id, title, title_enc, enc FROM source_items WHERE user_id = ?1`)
    .bind(userId)
    .all<{ id: string; user_id: string; title: string; title_enc: string | null; enc: number }>();
  // table difere por linha: `items` vem de source_items (a mesma AAD que encryptItemFields usa
  // pro título), `sources` vem de sources — misturar os dois faria o GCM rejeitar (AAD errada).
  const itemTitle = new Map(
    await Promise.all(
      items.results.map(async (r) => [r.id, await decryptTitle(c.env.DB, c.env, "source_items", r)] as const),
    ),
  );
  const sources = await c.env.DB.prepare(
    `SELECT id, user_id, type, title, title_enc, enc, color FROM sources WHERE user_id = ?1`,
  )
    .bind(userId)
    .all<{
      id: string;
      user_id: string;
      type: string;
      title: string;
      title_enc: string | null;
      enc: number;
      color: string | null;
    }>();
  const srcById = new Map(
    await Promise.all(
      sources.results.map(
        async (r) =>
          [r.id, { title: await decryptTitle(c.env.DB, c.env, "sources", r), color: r.color, type: r.type }] as const,
      ),
    ),
  );

  const entries = completions.results.flatMap((row) => {
    let itemKey: string;
    try {
      itemKey = parseKey(row.source_key).itemKey;
    } catch {
      return [];
    }
    const title = itemTitle.get(itemKey);
    if (!title) return []; // item removido → fora do histórico
    const src = row.source_id ? srcById.get(row.source_id) : undefined;
    return [
      {
        completed_at: row.completed_at,
        title,
        source_title: src?.title ?? null,
        source_type: src?.type ?? null,
        color: src?.color ?? null,
      },
    ];
  });

  return c.json({ entries, days, limited: !full });
});

/** Lê as chaves marcadas de um período (scope_key prefixado), p/ hidratar Today/fontes.
 *
 * Amplia p/ as fontes COMPARTILHADAS que o usuário enxerga (membro OU dono com convidados):
 * uma marca feita por outro membro precisa aparecer riscada pra todos. `authors` diz QUEM
 * marcou cada chave de fonte compartilhada (id → a UI resolve o apelido depois); em fonte
 * pessoal não há autor a expor (é sempre o próprio). Sem compartilhamento, a query recai em
 * `user_id = ?1` — idêntica ao comportamento anterior (CONTRACTS §9 segue verde). */
completionRoutes.get("/", async (c) => {
  const userId = c.var.userId;
  const prefix = c.req.query("scope_prefix") ?? "";
  const shared = await sharedSourceIds(c.env.DB, userId);

  // Caminho QUENTE (hidrata o Hoje a cada carga). `shared` pode chegar a centenas (fontes
  // próprias com convidados + memberships), e um `IN` com um placeholder por id estouraria o
  // teto de ~100 parâmetros do D1 (→ 500 pra quem tem muitas fontes compartilhadas). Fatiamos
  // `shared` em blocos de ≤90 e rodamos uma query por bloco no MESMO batch, unindo por
  // source_key (PK única → dedup natural). O ramo `user_id = ?2` (marcas próprias) repete em
  // cada bloco; a dedup por chave cuida da repetição. Aqui chunking (e não subquery) porque já
  // precisamos da LISTA `shared` em memória p/ o mapa `authors` — reusar a mesma lista mantém
  // uma única fonte da verdade. Sem fonte compartilhada, é uma query só, idêntica ao antes.
  type Row = { source_key: string; source_id: string | null; user_id: string };
  // O padrão do LIKE é montado AQUI (JS) e ligado inteiro em ?1 — não `scope_key LIKE ?1 || '%'`.
  // Um `||` na cláusula é uma expressão em tempo de execução: o otimizador do SQLite não
  // consegue enxergar o prefixo pra transformar em faixa de índice (idx_completion_user_scope,
  // migrations/0014). Ligando o padrão pronto, `col LIKE ?` cai na "LIKE optimization" de
  // verdade — mesmo resultado, faixa usável pelo índice.
  const likePattern = prefix ? `${prefix}%` : null;
  const base = `SELECT source_key, source_id, user_id FROM completion_log
     WHERE done = 1 AND (?1 IS NULL OR scope_key LIKE ?1) AND `;
  const stmts = shared.length
    ? chunk(shared, 90).map((ids) =>
        c.env.DB.prepare(`${base}(user_id = ?2 OR source_id IN (${ids.map((_, i) => `?${i + 3}`).join(",")}))`).bind(
          likePattern,
          userId,
          ...ids,
        ),
      )
    : [c.env.DB.prepare(`${base}user_id = ?2`).bind(likePattern, userId)];

  const results = await c.env.DB.batch<Row>(stmts);
  const byKey = new Map<string, Row>();
  for (const res of results) for (const r of res.results) byKey.set(r.source_key, r);
  const rows = [...byKey.values()];

  const sharedSet = new Set(shared);
  const authors: Record<string, string> = {};
  for (const r of rows) {
    if (r.source_id && sharedSet.has(r.source_id)) authors[r.source_key] = r.user_id;
  }

  return c.json({ done_keys: rows.map((r) => r.source_key), authors });
});
