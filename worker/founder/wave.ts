// worker/founder/wave.ts: recipients and sending of the Founder Batch email waves.
//
// One message per account, confirmed email only. Excluded: demo account, internal account (flag or team domain),
// anyone who unsubscribed (any email of the account) and anyone who already has lifetime. The send reserves the row
// in founder_email_sends BEFORE sending: never sends twice; 'failed' can be retried; a reservation without a result
// (the Worker crashed midway) is not resent on its own.

import type { Env } from "../env";
import { internalDomains, isInternalEmail } from "../lib/internalAccounts";
import { sendEmail } from "../lib/email";
import { founderLang, founderWaveEmail, type FounderLang, type FounderWave } from "./emails";
import { unsubscribeLink } from "./unsubscribe";

export const FOUNDER_FROM = "no-reply@eutimea.com";

export type ExclusionReason = "unverified" | "no_email" | "demo" | "internal" | "opted_out" | "lifetime";

export interface Recipient {
  userId: string;
  email: string;
  lang: FounderLang;
}

interface Candidate {
  id: string;
  locale: string | null;
  is_demo: number;
  is_internal: number;
  email_verified_at: string | null;
  lifetime: number;
}

export async function waveAudience(
  env: Env,
): Promise<{ recipients: Recipient[]; excluded: Record<ExclusionReason, number> }> {
  const db = env.DB;
  const [users, identities, optOuts] = await Promise.all([
    db
      .prepare(
        `SELECT u.id, u.locale, u.is_demo, COALESCE(u.is_internal, 0) AS is_internal, u.email_verified_at,
              EXISTS(SELECT 1 FROM entitlements e WHERE e.user_id = u.id AND e.key = 'ai:assistant'
                     AND e.source = 'billing_lifetime' AND e.expires_at IS NULL) AS lifetime
       FROM users u
       WHERE NOT EXISTS (SELECT 1 FROM billing_lifecycle b WHERE b.user_id = u.id AND b.deleting = 1)
       ORDER BY u.created_at, u.id`,
      )
      .all<Candidate>(),
    db
      .prepare(
        `SELECT user_id, provider, lower(COALESCE(email, CASE WHEN provider = 'password' THEN provider_uid END)) AS email
       FROM auth_identities ORDER BY CASE provider WHEN 'password' THEN 0 ELSE 1 END, created_at`,
      )
      .all<{ user_id: string; provider: string; email: string | null }>(),
    db.prepare("SELECT email FROM marketing_opt_outs").all<{ email: string }>(),
  ]);
  const emailsByUser = new Map<string, string[]>();
  for (const row of identities.results ?? []) {
    if (!row.email || !row.email.includes("@")) continue;
    const list = emailsByUser.get(row.user_id) ?? [];
    if (!list.includes(row.email)) list.push(row.email);
    emailsByUser.set(row.user_id, list);
  }
  const optedOut = new Set((optOuts.results ?? []).map((r) => r.email.toLowerCase()));
  const domains = internalDomains(env);
  const excluded: Record<ExclusionReason, number> = {
    unverified: 0,
    no_email: 0,
    demo: 0,
    internal: 0,
    opted_out: 0,
    lifetime: 0,
  };
  const recipients: Recipient[] = [];
  for (const user of users.results ?? []) {
    const emails = emailsByUser.get(user.id) ?? [];
    const reason: ExclusionReason | null =
      user.is_demo === 1
        ? "demo"
        : user.is_internal === 1 || emails.some((e) => isInternalEmail(e, domains))
          ? "internal"
          : !user.email_verified_at
            ? "unverified"
            : emails.length === 0
              ? "no_email"
              : emails.some((e) => optedOut.has(e))
                ? "opted_out"
                : user.lifetime === 1
                  ? "lifetime"
                  : null;
    if (reason) {
      excluded[reason]++;
      continue;
    }
    recipients.push({ userId: user.id, email: emails[0]!, lang: founderLang(user.locale) });
  }
  return { recipients, excluded };
}

function baseUrl(env: Env): string {
  return (env.APP_URL ?? "https://eutimea.com").replace(/\/$/, "");
}

async function deliver(
  env: Env,
  wave: FounderWave,
  to: string,
  lang: FounderLang,
  userId: string | null,
): Promise<boolean> {
  const link =
    userId && env.MARKETING_UNSUB_SECRET
      ? await unsubscribeLink(baseUrl(env), env.MARKETING_UNSUB_SECRET, userId, lang)
      : null;
  const mail = founderWaveEmail(
    wave,
    lang,
    link ??
      (lang === "pt"
        ? "(link de descadastro entra aqui no envio real)"
        : "(unsubscribe link goes here in the real send)"),
  );
  return sendEmail(env, {
    to,
    subject: mail.subject,
    text: mail.text,
    from: FOUNDER_FROM,
    replyTo: env.FOUNDER_SUPPORT_EMAIL || "support@eutimea.com",
    headers: link
      ? { "List-Unsubscribe": `<${link}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }
      : undefined,
  });
}

/** Test mode: the PT and EN versions only to the author's address. */
export async function sendWaveTest(
  env: Env,
  wave: FounderWave,
  ownUserId: string | null,
): Promise<{ sent: number; failed: number }> {
  const to = env.MOD_EMAIL?.trim();
  let sent = 0,
    failed = 0;
  if (!to) return { sent, failed };
  for (const lang of ["pt", "en"] as const) {
    if (await deliver(env, wave, to, lang, ownUserId)) sent++;
    else failed++;
  }
  return { sent, failed };
}

/** Status of each recipient in this wave: no row (never attempted), failed, or already reserved/sent. */
async function waveRows(db: D1Database, wave: FounderWave): Promise<Map<string, string>> {
  const rows = await db
    .prepare("SELECT user_id, status FROM founder_email_sends WHERE wave = ?1")
    .bind(wave)
    .all<{ user_id: string; status: string }>();
  return new Map((rows.results ?? []).map((r) => [r.user_id, r.status]));
}

export async function wavePlan(env: Env, wave: FounderWave) {
  const { recipients, excluded } = await waveAudience(env);
  const rows = await waveRows(env.DB, wave);
  const fresh = recipients.filter((r) => !rows.has(r.userId));
  const retry = recipients.filter((r) => rows.get(r.userId) === "failed");
  const done = recipients.length - fresh.length - retry.length;
  return { recipients, excluded, fresh, retry, done };
}

export async function sendWave(env: Env, wave: FounderWave, limit: number) {
  const db = env.DB;
  const plan = await wavePlan(env, wave);
  const batch = [...plan.fresh, ...plan.retry].slice(0, limit);
  let sent = 0,
    failed = 0,
    skipped = 0;
  for (const r of batch) {
    const reserved = await db
      .prepare(
        `INSERT INTO founder_email_sends (wave, user_id, status, updated_at) VALUES (?1, ?2, 'reserved', datetime('now'))
       ON CONFLICT(wave, user_id) DO UPDATE SET status = 'reserved', updated_at = datetime('now')
       WHERE founder_email_sends.status = 'failed'
       RETURNING user_id`,
      )
      .bind(wave, r.userId)
      .first<{ user_id: string }>();
    if (!reserved) {
      skipped++;
      continue;
    }
    const ok = await deliver(env, wave, r.email, r.lang, r.userId);
    await db
      .prepare(
        "UPDATE founder_email_sends SET status = ?3, updated_at = datetime('now') WHERE wave = ?1 AND user_id = ?2",
      )
      .bind(wave, r.userId, ok ? "sent" : "failed")
      .run();
    if (ok) sent++;
    else failed++;
  }
  const after = await wavePlan(env, wave);
  return { sent, failed, skipped, remaining: after.fresh.length, failed_retryable: after.retry.length };
}
