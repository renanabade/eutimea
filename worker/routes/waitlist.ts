// worker/routes/waitlist.ts: phone app waitlist (mounted at /api/waitlist).
//
// PUBLIC on purpose: someone arriving from social media who wants to know about the app has no account yet. Asking
// them to sign up to join a "notify me" list would trade the small ask for the big one.
//
// Defenses, in order: per-IP rate limit (worker/index.ts) → Turnstile (same regime as /register: required only when
// the secret exists in the environment) → UNIQUE on the email. The address is lowercased and stripped of spaces
// BEFORE saving; asking twice updates the row instead of duplicating it.
//
// No anti-enumeration here (a decision, not an oversight): the response is the SAME for a new and a repeated email
// ({ok:true}), so this endpoint does not answer "is this person on the list".

import { Hono } from "hono";
import { zValidator } from "../lib/validator";
import { waitlistSchema, waitlistPlatformSchema } from "../../shared/schemas";
import type { AppBindings } from "../env";
import { verifyTurnstile } from "../lib/turnstile";

export const waitlistRoutes = new Hono<AppBindings>();

waitlistRoutes.post("/", zValidator("json", waitlistSchema), async (c) => {
  const { email, platform, contact, contact_channel, locale, turnstile_token } = c.req.valid("json");

  if (c.env.TURNSTILE_SECRET_KEY) {
    const human =
      !!turnstile_token &&
      (await verifyTurnstile(turnstile_token, c.env.TURNSTILE_SECRET_KEY, c.req.header("CF-Connecting-IP"), {
        action: "waitlist",
        hostname: new URL(c.req.url).hostname,
      }));
    if (!human) return c.json({ error: "captcha_failed" }, 422);
  }

  const normEmail = email.trim().toLowerCase();
  const trimmedContact = contact?.trim() || null;
  // A channel without a number/profile is not a channel: choosing "WhatsApp" and leaving the field empty goes back
  // to 'email', so the list never says "reach out on WhatsApp" without having a WhatsApp to reach.
  const channel = trimmedContact ? (contact_channel ?? "email") : "email";

  // Coming back and submitting again (changed device, remembered Instagram) updates the SAME row: the list has one
  // person per address, and what counts is the last thing they said.
  await c.env.DB.prepare(
    `INSERT INTO app_waitlist (id, email, contact_channel, contact, platform, locale, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
     ON CONFLICT(email) DO UPDATE SET
       contact_channel = excluded.contact_channel,
       contact = excluded.contact,
       -- COALESCE, nunca sobrescrita cega: quem já tinha dito o sistema (na confirmação) não
       -- perde essa resposta só por mandar o formulário de novo sem ela.
       platform = COALESCE(excluded.platform, app_waitlist.platform),
       locale = excluded.locale`,
  )
    .bind(crypto.randomUUID(), normEmail, channel, trimmedContact, platform ?? null, locale ?? null, Date.now())
    .run();

  return c.json({ ok: true });
});

// POST /platform {email, platform}: the complement of the CONFIRMATION screen ("which phone do you use?"), asked
// after submission so as not to demand one more decision from someone who only wanted to leave a contact.
//
// No captcha on purpose, and that is fine: this is a pure UPDATE. An email that is not on the list does not become
// a row, so there is no path from here into the list without going through Turnstile. It always responds {ok:true},
// whether the address exists or not, so it does not become an oracle of "who is on the list?" either. The only
// power of someone guessing another person's email would be switching Android to iPhone in a row, and the per-IP
// cap already limits the prank.
waitlistRoutes.post("/platform", zValidator("json", waitlistPlatformSchema), async (c) => {
  const { email, platform } = c.req.valid("json");
  await c.env.DB.prepare("UPDATE app_waitlist SET platform = ?1 WHERE email = ?2")
    .bind(platform, email.trim().toLowerCase())
    .run();
  return c.json({ ok: true });
});
