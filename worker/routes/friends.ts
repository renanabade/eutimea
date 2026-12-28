// worker/routes/friends.ts — AMIGOS (ARCHITECTURE.md §13). Só por convite: cada conta tem um link
// próprio e persistente (procurado pelo hash; trocado só quando a pessoa pede um novo). Quem abre
// e aceita vira amigo de quem convidou. O amigo vê o nome de exibição, o número da sequência, o
// nível, o XP da semana e se a pessoa já contou o dia; nunca nome de item ou texto. Qualquer um dos dois desfaz.
// A identidade vem sempre da sessão; nenhuma rota aceita user_id do cliente. GET não escreve.

import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "../lib/validator";
import { fromIso, isoDate } from "../../shared/occurrence";
import { localDay } from "../lib/accountStreak";
import { FRIEND_STREAK_WINDOW, friendStreak } from "../../shared/friendStreak";
import { DUO_DAYS, DUO_REWARD_XP, duoComplete, duoDays } from "../../shared/duoWeek";
import { creditedDays, mondayOfDay, weekDaysUntil, weekXpByUser } from "../lib/friendWeek";
import type { AppBindings } from "../env";

export const friendRoutes = new Hono<AppBindings>();

/** Limite de amigos por conta: folgado para quem usa, curto para quem tenta raspar. */
export const FRIENDS_LIMIT = 100;

async function sha256(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

const tokenSchema = z.object({ token: z.string().min(16).max(64) }).strict();

/** GET /friend-preview/:token — PÚBLICA (sem sessão, com limite de taxa): quem convidou, para a
 *  tela de convite. Token desconhecido → 404 sem revelar nada. */
export const friendPreviewRoutes = new Hono<AppBindings>();
friendPreviewRoutes.get("/:token", async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT u.display_name, u.avatar FROM friend_invites i JOIN users u ON u.id = i.user_id WHERE i.token_hash = ?1",
  )
    .bind(await sha256(c.req.param("token")))
    .first<{ display_name: string | null; avatar: string | null }>();
  if (!row) return c.json({ error: "invite_invalid" }, 404);
  return c.json({ name: row.display_name, avatar: row.avatar ?? null });
});

/** POST /friends/invite — devolve o link da própria conta, sempre o mesmo: convites já enviados
 *  continuam valendo. Só `{ rotate: true }` troca o link, e aí o anterior para de valer. */
friendRoutes.post("/invite", async (c) => {
  const me = c.var.userId;
  let body: unknown = null;
  try {
    body = await c.req.json();
  } catch {
    /* corpo vazio: sem troca */
  }
  const rotate = !!body && typeof body === "object" && (body as { rotate?: unknown }).rotate === true;
  const current = () =>
    c.env.DB.prepare("SELECT token, token_hash FROM friend_invites WHERE user_id = ?1")
      .bind(me)
      .first<{ token: string | null; token_hash: string }>();
  const valid = async (row: { token: string | null; token_hash: string } | null) =>
    !!row?.token && (await sha256(row.token)) === row.token_hash ? row.token : null;

  if (!rotate) {
    const row = await current();
    const kept = await valid(row);
    if (kept) return c.json({ token: kept });
    // Conta sem link, ou linha de antes do link guardado: cria um só se ainda não houver token
    // guardado (dois toques ao mesmo tempo terminam com o mesmo link).
    const token = newToken();
    await c.env.DB.prepare(
      `INSERT INTO friend_invites(user_id, token_hash, token) VALUES (?1, ?2, ?3)
       ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash, token = excluded.token, created_at = datetime('now')
       WHERE friend_invites.token IS NULL OR friend_invites.token_hash = ?4`,
    )
      .bind(me, await sha256(token), token, row?.token_hash ?? "")
      .run();
    const saved = await valid(await current());
    if (saved) return c.json({ token: saved });
  }
  const token = newToken();
  await c.env.DB.prepare(
    `INSERT INTO friend_invites(user_id, token_hash, token) VALUES (?1, ?2, ?3)
     ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash, token = excluded.token, created_at = datetime('now')`,
  )
    .bind(me, await sha256(token), token)
    .run();
  return c.json({ token });
});

/** POST /friends/accept — aceita o convite de outra conta. Idempotente. */
friendRoutes.post("/accept", zValidator("json", tokenSchema), async (c) => {
  const me = c.var.userId;
  const inviter = await c.env.DB.prepare(
    "SELECT i.user_id, u.display_name FROM friend_invites i JOIN users u ON u.id = i.user_id WHERE i.token_hash = ?1",
  )
    .bind(await sha256(c.req.valid("json").token))
    .first<{ user_id: string; display_name: string | null }>();
  if (!inviter) return c.json({ error: "invite_invalid" }, 404);
  if (inviter.user_id === me) return c.json({ error: "own_invite" }, 422);
  const [a, b] = me < inviter.user_id ? [me, inviter.user_id] : [inviter.user_id, me];
  const counts = await c.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM friendships WHERE user_a = ?1 OR user_b = ?1) AS mine,
            (SELECT COUNT(*) FROM friendships WHERE user_a = ?2 OR user_b = ?2) AS theirs,
            (SELECT COUNT(*) FROM friendships WHERE user_a = ?3 AND user_b = ?4) AS already`,
  )
    .bind(me, inviter.user_id, a, b)
    .first<{ mine: number; theirs: number; already: number }>();
  if (!counts?.already && ((counts?.mine ?? 0) >= FRIENDS_LIMIT || (counts?.theirs ?? 0) >= FRIENDS_LIMIT)) {
    return c.json({ error: "friends_limit" }, 409);
  }
  await c.env.DB.prepare("INSERT OR IGNORE INTO friendships(id, user_a, user_b) VALUES (?1, ?2, ?3)")
    .bind(crypto.randomUUID(), a, b)
    .run();
  return c.json({ ok: true, name: inviter.display_name });
});

/** GET /friends/list — os amigos da conta da sessão, com o que cada um deixa ver, a sequência
 *  juntos e os cutucões de hoje. */
friendRoutes.get("/list", async (c) => {
  const me = c.var.userId;
  const [rowsResult, meResult] = await c.env.DB.batch<unknown>([
    c.env.DB.prepare(
      `SELECT f.id, u.id AS friend_id, u.display_name, u.avatar, u.time_zone, u.friends_hidden, u.rhythm_progress_hidden,
              s.current_streak, s.last_credit_on, s.level
       FROM friendships f
       JOIN users u ON u.id = CASE WHEN f.user_a = ?1 THEN f.user_b ELSE f.user_a END
       LEFT JOIN account_streak_state s ON s.user_id = u.id
       WHERE f.user_a = ?1 OR f.user_b = ?1
       ORDER BY f.created_at`,
    ).bind(me),
    c.env.DB.prepare("SELECT time_zone FROM users WHERE id = ?1").bind(me),
  ]);
  const rows = rowsResult!.results as {
    id: string;
    friend_id: string;
    display_name: string | null;
    avatar: string | null;
    time_zone: string | null;
    friends_hidden: number;
    rhythm_progress_hidden: number;
    current_streak: number | null;
    last_credit_on: string | null;
    level: number | null;
  }[];
  const now = new Date();
  const myToday = localDay(now, (meResult!.results[0] as { time_zone: string | null } | undefined)?.time_zone ?? null);
  const since = fromIso(myToday);
  since.setDate(since.getDate() - FRIEND_STREAK_WINDOW);
  const visible = rows.filter((row) => row.friends_hidden !== 1 && row.rhythm_progress_hidden !== 1);
  const [days, nudges] = await Promise.all([
    creditedDays(c.env.DB, [me, ...visible.map((row) => row.friend_id)], isoDate(since)),
    c.env.DB.prepare(
      "SELECT from_user, to_user FROM friend_nudges WHERE local_date = ?1 AND (from_user = ?2 OR to_user = ?2)",
    )
      .bind(myToday, me)
      .all<{ from_user: string; to_user: string }>(),
  ]);
  // Desafio da semana em dupla: dias desta semana (segunda a hoje, no meu fuso) em que os dois contaram.
  const myWeek = weekDaysUntil(myToday);
  // XP da semana de cada amigo, pelas marcas reais da semana dele (não depende de ele abrir o app).
  const weekXp = await weekXpByUser(
    c.env.DB,
    visible.map((row) => ({ id: row.friend_id, today: localDay(now, row.time_zone) })),
  );
  const iCountedToday = days.get(me)?.has(myToday) ?? false;
  const nudgedMe = iCountedToday
    ? new Set<string>()
    : new Set(nudges.results.filter((n) => n.to_user === me).map((n) => n.from_user));
  const iNudged = new Set(nudges.results.filter((n) => n.from_user === me).map((n) => n.to_user));
  const friends = rows.map((row) => {
    const base = {
      id: row.id,
      name: row.display_name,
      avatar: row.avatar ?? null,
      nudged_me: nudgedMe.has(row.friend_id),
    };
    if (row.friends_hidden === 1 || row.rhythm_progress_hidden === 1) {
      return {
        ...base,
        hidden: true,
        streak: null,
        level: null,
        today: null,
        together: null,
        week_together: null,
        week_xp: null,
        i_nudged: false,
      };
    }
    const today = localDay(now, row.time_zone);
    const cutoff = fromIso(today);
    cutoff.setDate(cutoff.getDate() - 2);
    // O retrato é da última vez que o amigo abriu o app: se ele não conta há mais de dois dias
    // (folga para um congelamento), a sequência já não vale.
    const fresh = !!row.last_credit_on && row.last_credit_on >= isoDate(cutoff);
    return {
      ...base,
      hidden: false,
      streak: fresh ? (row.current_streak ?? 0) : 0,
      level: row.level ?? 1,
      today: row.last_credit_on === today,
      together: friendStreak(days.get(me)!, days.get(row.friend_id)!, myToday),
      week_together: duoDays(days.get(me)!, days.get(row.friend_id)!, myWeek),
      week_xp: weekXp.get(row.friend_id) ?? 0,
      i_nudged: iNudged.has(row.friend_id),
    };
  });
  // Leitura pura: o desafio é gravado quando uma marca entra (recordDuoWeeks, em setCompletion).
  // Aqui ele aparece completo pelo que os dias mostram ou pela linha já gravada nesta semana.
  const best = friends.reduce((top, friend) => Math.max(top, friend.week_together ?? 0), 0);
  const complete =
    duoComplete(best) ||
    (friends.length > 0 &&
      !!(await c.env.DB.prepare("SELECT 1 AS ok FROM duo_weeks WHERE user_id = ?1 AND week_start = ?2")
        .bind(me, mondayOfDay(myToday))
        .first()));
  return c.json({
    friends,
    limit: FRIENDS_LIMIT,
    duo: { days: complete ? DUO_DAYS : best, target: DUO_DAYS, complete, xp: DUO_REWARD_XP },
  });
});

/** POST /friends/:id/nudge — um cutucão por dia para um amigo que ainda não contou o dia. */
friendRoutes.post("/:id/nudge", async (c) => {
  const me = c.var.userId;
  const [friendResult, meResult] = await c.env.DB.batch<unknown>([
    c.env.DB.prepare(
      `SELECT u.id, u.time_zone, u.friends_hidden, u.rhythm_progress_hidden, s.last_credit_on
       FROM friendships f JOIN users u ON u.id = CASE WHEN f.user_a = ?2 THEN f.user_b ELSE f.user_a END
       LEFT JOIN account_streak_state s ON s.user_id = u.id
       WHERE f.id = ?1 AND (f.user_a = ?2 OR f.user_b = ?2)`,
    ).bind(c.req.param("id"), me),
    c.env.DB.prepare("SELECT time_zone FROM users WHERE id = ?1").bind(me),
  ]);
  const friend = friendResult!.results[0] as
    | {
        id: string;
        time_zone: string | null;
        friends_hidden: number;
        rhythm_progress_hidden: number;
        last_credit_on: string | null;
      }
    | undefined;
  if (!friend) return c.json({ error: "not_found" }, 404);
  if (friend.friends_hidden === 1 || friend.rhythm_progress_hidden === 1)
    return c.json({ error: "friend_hidden" }, 409);
  if (friend.last_credit_on === localDay(new Date(), friend.time_zone))
    return c.json({ error: "already_counted" }, 409);
  const myToday = localDay(
    new Date(),
    (meResult!.results[0] as { time_zone: string | null } | undefined)?.time_zone ?? null,
  );
  // O cutucão saiu da interface em 2026-12-27. Apps antigos ainda o enviam: fica registrado, sem aviso.
  await c.env.DB.prepare("INSERT OR IGNORE INTO friend_nudges(from_user, to_user, local_date) VALUES (?1, ?2, ?3)")
    .bind(me, friend.id, myToday)
    .run();
  return c.json({ ok: true });
});

/** DELETE /friends/:id — desfaz a amizade; qualquer um dos dois pode. */
friendRoutes.delete("/:id", async (c) => {
  const me = c.var.userId;
  const id = c.req.param("id");
  // Os convites de compartilhamento ainda sem resposta entre os dois acabam junto, no mesmo lote. O
  // que já foi aceito continua: o dono remove a pessoa ou ela sai.
  const [, removed] = await c.env.DB.batch([
    c.env.DB.prepare(
      `DELETE FROM share_requests WHERE EXISTS (
         SELECT 1 FROM friendships f WHERE f.id = ?1 AND (f.user_a = ?2 OR f.user_b = ?2)
           AND f.user_a = min(share_requests.from_user, share_requests.to_user)
           AND f.user_b = max(share_requests.from_user, share_requests.to_user))`,
    ).bind(id, me),
    c.env.DB.prepare("DELETE FROM friendships WHERE id = ?1 AND (user_a = ?2 OR user_b = ?2) RETURNING id").bind(
      id,
      me,
    ),
  ]);
  if (!removed!.results.length) return c.json({ error: "not_found" }, 404);
  return c.json({ ok: true });
});
