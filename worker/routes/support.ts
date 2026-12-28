// worker/routes/support.ts — central de suporte: chamados logados (/api/support) e formulário público (/api/public/support).
import { Hono } from "hono";
import type { D1Database } from "@cloudflare/workers-types";
import { zValidator } from "../lib/validator";
import { verifyTurnstile } from "../lib/turnstile";
import type { AppBindings } from "../env";
import { LIMITS } from "../../shared/limits";
import {
  createPublicSupportTicketSchema,
  createSupportTicketSchema,
  replySupportTicketSchema,
  type SupportTicketDetail,
  type SupportTicketMessage,
  type SupportTicketSummary,
} from "../../shared/support";

const PROTOCOL_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateProtocol(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let code = "";
  for (const byte of bytes) code += PROTOCOL_CHARS[byte % PROTOCOL_CHARS.length];
  return `EUT-${code}`;
}

async function nextUniqueProtocol(db: D1Database): Promise<string> {
  for (let i = 0; i < 6; i++) {
    const candidate = generateProtocol();
    const existing = await db.prepare("SELECT 1 FROM support_tickets WHERE protocol = ?1").bind(candidate).first();
    if (!existing) return candidate;
  }
  return `EUT-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
}

export const supportRoutes = new Hono<AppBindings>();
export const publicSupportRoutes = new Hono<AppBindings>();

// GET /api/support/tickets — lista os chamados da conta autenticada.
supportRoutes.get("/tickets", async (c) => {
  const userId = c.var.userId;
  const rows = await c.env.DB.prepare(
    `SELECT t.id, t.protocol, t.category, t.subject, t.status, t.created_at, t.updated_at, t.resolved_at,
            (SELECT COUNT(*) FROM support_ticket_messages m WHERE m.ticket_id = t.id) AS message_count,
            (SELECT m.author_role FROM support_ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) AS last_author_role
       FROM support_tickets t
      WHERE t.user_id = ?1
      ORDER BY t.updated_at DESC, t.id DESC
      LIMIT 100`,
  )
    .bind(userId)
    .all<SupportTicketSummary>();
  return c.json({ tickets: rows.results ?? [] });
});

// GET /api/support/tickets/:id — detalhe + fio de mensagens do chamado (escopo estrito por user_id).
supportRoutes.get("/tickets/:id", async (c) => {
  const userId = c.var.userId;
  const ticketId = c.req.param("id");
  const ticket = await c.env.DB.prepare(
    `SELECT id, protocol, category, subject, status, created_at, updated_at, resolved_at
       FROM support_tickets
      WHERE id = ?1 AND user_id = ?2`,
  )
    .bind(ticketId, userId)
    .first<SupportTicketDetail>();
  if (!ticket) return c.json({ error: "not_found" }, 404);

  const messages = await c.env.DB.prepare(
    `SELECT id, ticket_id, author_role, body, created_at
       FROM support_ticket_messages
      WHERE ticket_id = ?1
      ORDER BY created_at ASC, rowid ASC`,
  )
    .bind(ticketId)
    .all<SupportTicketMessage>();
  return c.json({ ticket, messages: messages.results ?? [] });
});

// POST /api/support/tickets — abre um chamado autenticado.
supportRoutes.post("/tickets", zValidator("json", createSupportTicketSchema), async (c) => {
  const userId = c.var.userId;
  const { category, subject, message, app_context } = c.req.valid("json");

  const recent = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM support_tickets WHERE user_id = ?1 AND created_at >= datetime('now', '-1 day')",
  )
    .bind(userId)
    .first<{ n: number }>();
  if ((recent?.n ?? 0) >= LIMITS.supportTicketsPerDay) {
    return c.json({ error: "daily_limit", limit: "supportTickets" }, 429);
  }

  const user = await c.env.DB.prepare("SELECT display_name FROM users WHERE id = ?1")
    .bind(userId)
    .first<{ display_name: string | null }>();
  const identity = await c.env.DB.prepare(
    `SELECT COALESCE(email, CASE WHEN instr(provider_uid, '@') > 0 THEN provider_uid ELSE NULL END) AS email
       FROM auth_identities
      WHERE user_id = ?1
      ORDER BY CASE WHEN email IS NOT NULL THEN 0 ELSE 1 END
      LIMIT 1`,
  )
    .bind(userId)
    .first<{ email: string | null }>();

  const id = crypto.randomUUID();
  const messageId = crypto.randomUUID();
  const protocol = await nextUniqueProtocol(c.env.DB);
  const now = new Date().toISOString();

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO support_tickets
         (id, protocol, user_id, contact_email, contact_name, category, subject, message, status, app_context, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'open', ?9, ?10, ?10)`,
    ).bind(
      id,
      protocol,
      userId,
      identity?.email ?? null,
      user?.display_name ?? null,
      category,
      subject,
      message,
      app_context ?? null,
      now,
    ),
    c.env.DB.prepare(
      `INSERT INTO support_ticket_messages (id, ticket_id, author_role, author_user_id, body, created_at)
       VALUES (?1, ?2, 'user', ?3, ?4, ?5)`,
    ).bind(messageId, id, userId, message, now),
  ]);

  const ticket: SupportTicketSummary = {
    id,
    protocol,
    category,
    subject,
    status: "open",
    created_at: now,
    updated_at: now,
    resolved_at: null,
    message_count: 1,
    last_author_role: "user",
  };
  return c.json({ ticket }, 201);
});

// POST /api/support/tickets/:id/messages — resposta do usuário no próprio chamado.
supportRoutes.post("/tickets/:id/messages", zValidator("json", replySupportTicketSchema), async (c) => {
  const userId = c.var.userId;
  const ticketId = c.req.param("id");
  const { body } = c.req.valid("json");

  const ticket = await c.env.DB.prepare("SELECT id, status FROM support_tickets WHERE id = ?1 AND user_id = ?2")
    .bind(ticketId, userId)
    .first<{ id: string; status: string }>();
  if (!ticket) return c.json({ error: "not_found" }, 404);
  if (ticket.status === "closed") return c.json({ error: "ticket_closed" }, 409);

  const recentReplies = await c.env.DB.prepare(
    "SELECT COUNT(*) AS n FROM support_ticket_messages WHERE author_user_id = ?1 AND author_role = 'user' AND created_at >= datetime('now', '-1 day')",
  )
    .bind(userId)
    .first<{ n: number }>();
  if ((recentReplies?.n ?? 0) >= LIMITS.supportRepliesPerDay) {
    return c.json({ error: "daily_limit", limit: "supportReplies" }, 429);
  }

  const messageId = crypto.randomUUID();
  const now = new Date().toISOString();
  const nextStatus = ticket.status === "waiting_user" || ticket.status === "resolved" ? "open" : ticket.status;

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO support_ticket_messages (id, ticket_id, author_role, author_user_id, body, created_at)
       VALUES (?1, ?2, 'user', ?3, ?4, ?5)`,
    ).bind(messageId, ticketId, userId, body, now),
    c.env.DB.prepare(
      `UPDATE support_tickets
          SET status = ?2,
              resolved_at = CASE WHEN ?2 IN ('resolved', 'closed') THEN resolved_at ELSE NULL END,
              updated_at = ?3
        WHERE id = ?1 AND user_id = ?4`,
    ).bind(ticketId, nextStatus, now, userId),
  ]);

  const message: SupportTicketMessage = {
    id: messageId,
    ticket_id: ticketId,
    author_role: "user",
    body,
    created_at: now,
  };
  return c.json({ message, status: nextStatus }, 201);
});

// POST /api/public/support/tickets — abertura pública (/support, sem sessão).
publicSupportRoutes.post("/tickets", zValidator("json", createPublicSupportTicketSchema), async (c) => {
  const { email, name, category, subject, message, locale, turnstile_token } = c.req.valid("json");

  if (c.env.TURNSTILE_SECRET_KEY) {
    const human =
      !!turnstile_token &&
      (await verifyTurnstile(turnstile_token, c.env.TURNSTILE_SECRET_KEY, c.req.header("CF-Connecting-IP"), {
        action: "support",
        hostname: new URL(c.req.url).hostname,
      }));
    if (!human) return c.json({ error: "captcha_failed" }, 422);
  }

  const id = crypto.randomUUID();
  const messageId = crypto.randomUUID();
  const protocol = await nextUniqueProtocol(c.env.DB);
  const now = new Date().toISOString();
  const normEmail = email.trim().toLowerCase();
  const context = JSON.stringify({ public_form: true, locale: locale ?? null });

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO support_tickets
         (id, protocol, user_id, contact_email, contact_name, category, subject, message, status, app_context, created_at, updated_at)
       VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?6, ?7, 'open', ?8, ?9, ?9)`,
    ).bind(id, protocol, normEmail, name?.trim() || null, category, subject, message, context, now),
    c.env.DB.prepare(
      `INSERT INTO support_ticket_messages (id, ticket_id, author_role, author_user_id, body, created_at)
       VALUES (?1, ?2, 'user', NULL, ?3, ?4)`,
    ).bind(messageId, id, message, now),
  ]);

  return c.json({ protocol, status: "open" }, 201);
});
