import { Hono } from "hono";
import type { AppBindings } from "../env";
import { resolveUserId } from "../auth/session";
import { verifyGoogleCredential } from "../lib/googleIdentity";
import {
  exchangeGoogleCode,
  googleAuthorizationUrl,
  googleCalendarConfigured,
  googleCalendarNeedsReconnect,
  runGoogleCalendarSync,
  storeGoogleConnection,
  type GoogleConnectionRow,
} from "../lib/googleCalendar";
import { ContentCryptoUnavailableError } from "../lib/contentCrypto";
import { hashToken } from "../auth/session";
import { openSecret, sealSecret } from "../lib/secretEnvelope";

export const googleCalendarRoutes = new Hono<AppBindings>();

type GoogleReturnTo = "onboarding" | "settings";
const onboardingStatePrefix = "onboarding.";
const settingsStatePrefix = "settings.";
const nativeStatePrefix = "native.";
const nativeHex = /^[a-f0-9]{64}$/;

function googleReturnPath(result: "connected" | "connection_failed", returnTo?: GoogleReturnTo): string {
  if (returnTo === "settings") return `/settings?google=${result}#settings-calendars`;
  return returnTo === "onboarding" ? `/?onboarding=resume&google=${result}` : `/calendar?google=${result}`;
}

googleCalendarRoutes.get("/status", async (c) => {
  const userId = c.var.userId;
  const row = await c.env.DB.prepare(
    `SELECT user_id, source_id, google_email, calendar_id, refresh_token_enc, sync_token,
            last_synced_at, last_error, last_attempted_at, sync_lock_token, sync_lock_until,
            sync_generation, connection_generation, failure_count, next_attempt_at
     FROM google_calendar_connections WHERE user_id = ?1`,
  )
    .bind(userId)
    .first<GoogleConnectionRow>();
  const cached = row?.source_id
    ? await c.env.DB.prepare("SELECT 1 AS present FROM agenda_events WHERE user_id = ?1 AND source_id = ?2 LIMIT 1")
        .bind(userId, row.source_id)
        .first<{ present: number }>()
    : null;
  return c.json({
    configured: googleCalendarConfigured(c.env),
    connected: !!row,
    email: row?.google_email ?? null,
    source_id: row?.source_id ?? null,
    last_synced_at: row?.last_synced_at ?? null,
    error: row?.last_error ?? null,
    has_cached_events: !!cached?.present,
    needs_reconnect: googleCalendarNeedsReconnect(row?.last_error),
  });
});

googleCalendarRoutes.post("/connect", async (c) => {
  if (!googleCalendarConfigured(c.env)) return c.json({ error: "google_not_configured" }, 503);
  const userId = c.var.userId;
  const body = await c.req
    .json<{ source_id?: string; return_to?: unknown; native_challenge?: unknown }>()
    .catch(() => ({}) as { source_id?: string; return_to?: unknown; native_challenge?: unknown });
  if (!body.source_id) return c.json({ error: "missing_source" }, 400);
  if (body.return_to !== undefined && body.return_to !== "onboarding" && body.return_to !== "settings")
    return c.json({ error: "invalid_return_to" }, 400);
  if (body.native_challenge !== undefined && body.return_to === "settings")
    return c.json({ error: "invalid_return_to" }, 400);
  if (
    body.native_challenge !== undefined &&
    (typeof body.native_challenge !== "string" || !nativeHex.test(body.native_challenge))
  )
    return c.json({ error: "invalid_challenge" }, 400);
  const source = await c.env.DB.prepare(
    "SELECT id FROM sources WHERE id = ?1 AND user_id = ?2 AND type = 'calendar' AND id NOT IN (SELECT source_id FROM calendar_subscriptions)",
  )
    .bind(body.source_id, userId)
    .first();
  // Calendário assinado por link é somente leitura e não vira a agenda do Google (#75).
  if (!source) return c.json({ error: "not_found" }, 404);
  // The prefix is only a route hint. The callback uses it after the state was consumed from D1
  // for this account; neither query parameters nor an arbitrary return URL can select a redirect.
  const returnPrefix =
    body.return_to === "onboarding" ? onboardingStatePrefix : body.return_to === "settings" ? settingsStatePrefix : "";
  const state =
    (body.native_challenge ? nativeStatePrefix : "") +
    returnPrefix +
    crypto.randomUUID() +
    crypto.randomUUID().replace(/-/g, "");
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM google_calendar_oauth_states WHERE user_id = ?1 OR expires_at <= ?2").bind(
      userId,
      now,
    ),
    c.env.DB.prepare(
      "INSERT INTO google_calendar_oauth_states (id, user_id, source_id, expires_at, native_challenge) VALUES (?1, ?2, ?3, ?4, ?5)",
    ).bind(state, userId, body.source_id, now + 10 * 60_000, body.native_challenge ?? null),
  ]);
  return c.json({ url: googleAuthorizationUrl(c.env, state) });
});

googleCalendarRoutes.get("/callback", async (c) => {
  const state = c.req.query("state");
  const code = c.req.query("code");
  if (!state) return c.redirect(googleReturnPath("connection_failed"));
  const native = state.startsWith(nativeStatePrefix);
  const userId = native ? null : await resolveUserId(c);
  if (!native && !userId) return c.redirect(googleReturnPath("connection_failed"));
  type State = { id: string; user_id: string; source_id: string; native_challenge: string | null };
  const row = native
    ? await c.env.DB.prepare(
        "DELETE FROM google_calendar_oauth_states WHERE id=?1 AND native_challenge IS NOT NULL AND expires_at>?2 RETURNING id,user_id,source_id,native_challenge",
      )
        .bind(state, Date.now())
        .first<State>()
    : await c.env.DB.prepare(
        "DELETE FROM google_calendar_oauth_states WHERE id=?1 AND user_id=?2 AND native_challenge IS NULL AND expires_at>?3 RETURNING id,user_id,source_id,native_challenge",
      )
        .bind(state, userId, Date.now())
        .first<State>();
  if (!row) return c.redirect(googleReturnPath("connection_failed"));
  const returnTo: GoogleReturnTo | undefined =
    row.id.startsWith(`${nativeStatePrefix}${onboardingStatePrefix}`) || row.id.startsWith(onboardingStatePrefix)
      ? "onboarding"
      : !native && row.id.startsWith(settingsStatePrefix)
        ? "settings"
        : undefined;
  const nativeReturn = async (result: "connected" | "connection_failed", pending: string | null = null) => {
    const receipt = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    await c.env.DB.prepare(
      "INSERT INTO google_calendar_native_receipts(receipt_hash,user_id,challenge,result,return_to,expires_at,pending_enc) VALUES(?1,?2,?3,?4,?5,?6,?7)",
    )
      .bind(
        await hashToken(receipt),
        row.user_id,
        row.native_challenge!,
        result,
        returnTo ?? null,
        Date.now() + 5 * 60_000,
        pending,
      )
      .run();
    return c.redirect(`com.eutimea.app://auth?google_receipt=${receipt}&state=${encodeURIComponent(row.id)}`);
  };
  const finish = (result: "connected" | "connection_failed") =>
    native ? nativeReturn(result) : c.redirect(googleReturnPath(result, returnTo));
  if (!code) return finish("connection_failed");

  try {
    const exchanged = await exchangeGoogleCode(c.env, code);
    if (!exchanged?.idToken) return finish("connection_failed");
    const identity = await verifyGoogleCredential(c.env, exchanged.idToken);
    if (!identity) return finish("connection_failed");
    // Nativo: quem aprovou no Browser ainda não provou ser o dono do state. Nada é vinculado aqui;
    // o /native-result grava a conexão depois de conferir a sessão do app e o verifier.
    if (native) {
      const pending = { source_id: row.source_id, email: identity.email, refresh_token: exchanged.refreshToken };
      return nativeReturn("connected", await sealSecret(JSON.stringify(pending), c.env.GOOGLE_TOKEN_KEK!));
    }
    await storeGoogleConnection(c.env, row.user_id, row.source_id, identity.email, exchanged.refreshToken);
    try {
      await runGoogleCalendarSync(c.env, row.user_id);
    } catch {
      /* status guarda o erro; conexão continua */
    }
    return finish("connected");
  } catch {
    return finish("connection_failed");
  }
});

/** O Browser recebe só um recibo curto; a WebView autenticada comprova conta e posse do verifier. */
googleCalendarRoutes.post("/native-result", async (c) => {
  const input = await c.req
    .json<{ receipt?: unknown; verifier?: unknown }>()
    .catch((): { receipt?: unknown; verifier?: unknown } => ({}));
  if (
    typeof input.receipt !== "string" ||
    !nativeHex.test(input.receipt) ||
    typeof input.verifier !== "string" ||
    !nativeHex.test(input.verifier)
  )
    return c.json({ error: "invalid_receipt" }, 400);
  const row = await c.env.DB.prepare(
    "DELETE FROM google_calendar_native_receipts WHERE receipt_hash=?1 AND user_id=?2 AND challenge=?3 AND expires_at>?4 RETURNING result,return_to,pending_enc",
  )
    .bind(await hashToken(input.receipt), c.var.userId, await hashToken(input.verifier), Date.now())
    .first<{
      result: "connected" | "connection_failed";
      return_to: GoogleReturnTo | null;
      pending_enc: string | null;
    }>();
  if (!row) return c.json({ error: "invalid_receipt" }, 404);
  if (row.result === "connected" && row.pending_enc) {
    try {
      const pending = JSON.parse(await openSecret(row.pending_enc, c.env.GOOGLE_TOKEN_KEK!)) as {
        source_id: string;
        email: string;
        refresh_token: string;
      };
      await storeGoogleConnection(c.env, c.var.userId, pending.source_id, pending.email, pending.refresh_token);
    } catch {
      return c.json({ result: "connection_failed", return_to: row.return_to });
    }
    try {
      await runGoogleCalendarSync(c.env, c.var.userId);
    } catch {
      /* status guarda o erro; conexão continua */
    }
  }
  const connected = await c.env.DB.prepare("SELECT 1 FROM google_calendar_connections WHERE user_id=?1")
    .bind(c.var.userId)
    .first();
  return c.json({
    result: row.result === "connected" && connected ? "connected" : "connection_failed",
    return_to: row.return_to,
  });
});

googleCalendarRoutes.post("/sync", async (c) => {
  const body = await c.req.json<{ background?: boolean }>().catch((): { background?: boolean } => ({}));
  const background = body.background === true;
  try {
    return c.json(await runGoogleCalendarSync(c.env, c.var.userId, { respectBackoff: background }));
  } catch (error) {
    // A recusa da cifra NÃO é falha da conexão com o Google, e não pode ser reescrita como uma.
    // worker/index.ts existe pra transformar ContentCryptoUnavailableError em 503 com um erro
    // ESTÁVEL — "nunca 500 genérico, nunca 200 com campo vazio", e o cliente tem copy nos 6
    // idiomas dizendo que nada foi apagado. Engolir aqui num 502 `google_sync_failed` mandava a
    // pessoa reconectar uma conta que está perfeitamente conectada.
    if (error instanceof ContentCryptoUnavailableError) throw error;
    const code = error instanceof Error ? error.message : "google_sync_failed";
    if (code === "google_not_connected") return c.json({ error: code }, 409);
    // Em segundo plano não há uma ação pendente da pessoa. O estado do erro fica disponível no
    // GET /status, enquanto o 200 evita que a aba trate uma demora do Google como falha do app.
    if (background) return c.json({ pulled: 0, pushed: 0, sync_failed: true });
    return c.json({ error: "google_sync_failed" }, 502);
  }
});

googleCalendarRoutes.delete("/connection", async (c) => {
  const userId = c.var.userId;
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM google_calendar_event_links WHERE user_id = ?1").bind(userId),
    c.env.DB.prepare("DELETE FROM google_calendar_oauth_states WHERE user_id = ?1").bind(userId),
    c.env.DB.prepare("DELETE FROM google_calendar_native_receipts WHERE user_id = ?1").bind(userId),
    c.env.DB.prepare("DELETE FROM google_calendar_connections WHERE user_id = ?1").bind(userId),
  ]);
  return c.json({ disconnected: true });
});
