// Ferramentas internas do eutimea.
import { Hono } from "hono";
import type { AppBindings } from "../env";
import { getModDashboard } from "../lib/modDashboard";
import { zValidator } from "../lib/validator";
import { sendEmail, supportTicketReplyEmail } from "../lib/email";
import {
  modReplySupportTicketSchema,
  modUpdateTicketStatusSchema,
  supportStatusSchema,
  type ModSupportTicketCounts,
  type ModSupportTicketDetail,
  type ModSupportTicketSummary,
  type SupportTicketMessage,
} from "../../shared/support";

export const modRoutes = new Hono<AppBindings>();

modRoutes.get("/dashboard", async (c) => {
  return c.json(await getModDashboard(c.env));
});

// Conta interna (#74): o mod liga ou desliga por user_id; a mudança fica no log, sem e-mail.
modRoutes.put("/users/:id/internal", async (c) => {
  let body: { internal?: unknown };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "invalid_body" }, 400);
  }
  if (typeof body.internal !== "boolean") return c.json({ error: "invalid_body" }, 400);
  const target = c.req.param("id");
  const result = await c.env.DB.prepare("UPDATE users SET is_internal=?2 WHERE id=?1")
    .bind(target, body.internal ? 1 : 0)
    .run();
  if (result.meta.changes !== 1) return c.json({ error: "not_found" }, 404);
  console.log(JSON.stringify({ event: "mod_internal_flag", actor: c.var.userId, target, internal: body.internal }));
  return c.json({ id: target, internal: body.internal });
});

modRoutes.get("/suggestions", async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT s.id, s.text, s.created_at, u.display_name
       FROM suggestions s
       LEFT JOIN users u ON u.id = s.user_id
       ORDER BY s.created_at DESC, s.id DESC
       LIMIT 200`,
  ).all<{ id: string; text: string; created_at: string; display_name: string | null }>();

  return c.json({ suggestions: rows.results ?? [] });
});

// Lista de espera do app de celular (worker/routes/waitlist.ts grava; aqui só lê). O painel do
// mod é o ÚNICO lugar do produto que enxerga esses contatos — é ele que faz a lista existir de
// verdade em vez de virar dado que só o console do D1 alcança.
modRoutes.get("/waitlist", async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT id, email, contact_channel, contact, platform, locale, created_at
       FROM app_waitlist
       ORDER BY created_at DESC, id DESC
       LIMIT 500`,
  ).all<{
    id: string;
    email: string;
    contact_channel: string;
    contact: string | null;
    platform: string;
    locale: string | null;
    created_at: number;
  }>();

  return c.json({ waitlist: rows.results ?? [] });
});

modRoutes.get("/metrics", async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT occurred_on, event, COUNT(*) AS count
       FROM (SELECT occurred_on,event FROM product_metric_events
         UNION ALL SELECT substr(created_at,1,10) AS occurred_on,'onboarding.' || event AS event FROM onboarding_metric_events
         UNION ALL SELECT occurred_on,'onboarding-v2.' || event AS event FROM onboarding_action_events)
      GROUP BY occurred_on, event
      ORDER BY occurred_on DESC, event`,
  ).all<{ occurred_on: string; event: string; count: number }>();
  return c.json({ metrics: rows.results ?? [] });
});

// --- Central de suporte (/mod): fila de chamados, resposta e status ------------------------
modRoutes.get("/tickets", async (c) => {
  const statusQuery = c.req.query("status");
  const parsedStatus = statusQuery && statusQuery !== "all" ? supportStatusSchema.safeParse(statusQuery) : null;
  if (parsedStatus && !parsedStatus.success) {
    return c.json({ error: "invalid_status" }, 400);
  }
  const filterStatus = parsedStatus?.data ?? null;

  const listQuery = filterStatus
    ? c.env.DB.prepare(
        `SELECT t.id, t.protocol, t.user_id, t.contact_email, t.contact_name,
                u.display_name AS user_display_name, u.locale AS user_locale,
                t.category, t.subject, t.status, t.created_at, t.updated_at, t.resolved_at,
                (SELECT COUNT(*) FROM support_ticket_messages m WHERE m.ticket_id = t.id) AS message_count,
                (SELECT m.author_role FROM support_ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) AS last_author_role
           FROM support_tickets t
           LEFT JOIN users u ON u.id = t.user_id
          WHERE t.status = ?1
          ORDER BY t.updated_at DESC, t.id DESC
          LIMIT 200`,
      ).bind(filterStatus)
    : c.env.DB.prepare(
        `SELECT t.id, t.protocol, t.user_id, t.contact_email, t.contact_name,
                u.display_name AS user_display_name, u.locale AS user_locale,
                t.category, t.subject, t.status, t.created_at, t.updated_at, t.resolved_at,
                (SELECT COUNT(*) FROM support_ticket_messages m WHERE m.ticket_id = t.id) AS message_count,
                (SELECT m.author_role FROM support_ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) AS last_author_role
           FROM support_tickets t
           LEFT JOIN users u ON u.id = t.user_id
          ORDER BY CASE WHEN t.status IN ('open', 'in_progress', 'waiting_user') THEN 0 ELSE 1 END,
                   t.updated_at DESC, t.id DESC
          LIMIT 200`,
      );

  const [ticketsResult, countsResult] = await Promise.all([
    listQuery.all<ModSupportTicketSummary>(),
    c.env.DB.prepare("SELECT status, COUNT(*) AS n FROM support_tickets GROUP BY status").all<{
      status: string;
      n: number;
    }>(),
  ]);

  const counts: ModSupportTicketCounts = {
    open: 0,
    in_progress: 0,
    waiting_user: 0,
    resolved: 0,
    closed: 0,
    all: 0,
  };
  for (const row of countsResult.results ?? []) {
    if (row.status in counts) {
      counts[row.status as keyof Omit<ModSupportTicketCounts, "all">] = row.n;
      counts.all += row.n;
    }
  }

  return c.json({ tickets: ticketsResult.results ?? [], counts });
});

modRoutes.get("/tickets/:id", async (c) => {
  const ticketId = c.req.param("id");
  const ticket = await c.env.DB.prepare(
    `SELECT t.id, t.protocol, t.user_id, t.contact_email, t.contact_name,
            u.display_name AS user_display_name, u.locale AS user_locale,
            t.category, t.subject, t.status, t.app_context, t.created_at, t.updated_at, t.resolved_at,
            (SELECT COUNT(*) FROM support_ticket_messages m WHERE m.ticket_id = t.id) AS message_count,
            (SELECT m.author_role FROM support_ticket_messages m WHERE m.ticket_id = t.id ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) AS last_author_role
       FROM support_tickets t
       LEFT JOIN users u ON u.id = t.user_id
      WHERE t.id = ?1`,
  )
    .bind(ticketId)
    .first<ModSupportTicketDetail>();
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

modRoutes.post("/tickets/:id/reply", zValidator("json", modReplySupportTicketSchema), async (c) => {
  const ticketId = c.req.param("id");
  const { body, status, notify_email } = c.req.valid("json");

  const ticket = await c.env.DB.prepare(
    `SELECT t.id, t.protocol, t.user_id, t.contact_email, t.subject, t.app_context, u.locale AS user_locale
       FROM support_tickets t
       LEFT JOIN users u ON u.id = t.user_id
      WHERE t.id = ?1`,
  )
    .bind(ticketId)
    .first<{
      id: string;
      protocol: string;
      user_id: string | null;
      contact_email: string | null;
      subject: string;
      app_context: string | null;
      user_locale: string | null;
    }>();
  if (!ticket) return c.json({ error: "not_found" }, 404);

  const nextStatus = status ?? "waiting_user";
  const now = new Date().toISOString();
  const resolvedAt = nextStatus === "resolved" || nextStatus === "closed" ? now : null;
  const messageId = crypto.randomUUID();

  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO support_ticket_messages (id, ticket_id, author_role, author_user_id, body, created_at)
       VALUES (?1, ?2, 'support', ?3, ?4, ?5)`,
    ).bind(messageId, ticketId, c.var.userId, body, now),
    c.env.DB.prepare(`UPDATE support_tickets SET status = ?2, resolved_at = ?3, updated_at = ?4 WHERE id = ?1`).bind(
      ticketId,
      nextStatus,
      resolvedAt,
      now,
    ),
  ]);

  let emailed = false;
  if (notify_email && ticket.contact_email) {
    let contextLocale: string | null = null;
    if (ticket.app_context) {
      try {
        const parsed = JSON.parse(ticket.app_context) as { locale?: unknown };
        if (typeof parsed.locale === "string") contextLocale = parsed.locale;
      } catch {
        // contexto legado ou texto simples
      }
    }
    const mail = supportTicketReplyEmail(ticket.user_locale ?? contextLocale, {
      protocol: ticket.protocol,
      subject: ticket.subject,
      reply: body,
      isPublic: !ticket.user_id,
    });
    emailed = await sendEmail(c.env, { to: ticket.contact_email, ...mail });
  }

  const message: SupportTicketMessage = {
    id: messageId,
    ticket_id: ticketId,
    author_role: "support",
    body,
    created_at: now,
  };
  return c.json({ message, status: nextStatus, resolved_at: resolvedAt, emailed }, 201);
});

modRoutes.patch("/tickets/:id/status", zValidator("json", modUpdateTicketStatusSchema), async (c) => {
  const ticketId = c.req.param("id");
  const { status } = c.req.valid("json");
  const now = new Date().toISOString();
  const resolvedAt = status === "resolved" || status === "closed" ? now : null;
  const res = await c.env.DB.prepare(
    "UPDATE support_tickets SET status = ?2, resolved_at = ?3, updated_at = ?4 WHERE id = ?1",
  )
    .bind(ticketId, status, resolvedAt, now)
    .run();
  if (res.meta.changes !== 1) return c.json({ error: "not_found" }, 404);
  return c.json({ id: ticketId, status, resolved_at: resolvedAt });
});
