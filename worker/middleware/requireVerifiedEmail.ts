// worker/middleware/requireVerifiedEmail.ts: gate for features that only open with a confirmed email.
//
// Why it exists: some routes are expensive or talk to the outside world on the account's behalf: fetching an
// arbitrary URL (`/agenda/ics/fetch`), talking to the Google API, building a full dump. On a disposable-email
// account that is a free server for someone who will never return. Confirming the email is the minimum cost that
// separates people from scripts, without asking for a document or a card.
//
// The gate lives HERE, on the server, not on the screen: hiding the button is a courtesy to the user, not security.
// Whoever wants to abuse calls the route directly. The screen only explains what the server decides.
//
// People who sign in with Google are born confirmed (worker/routes/auth.ts): Google only returns `email_verified`,
// so asking again would be asking for proof of what has already been proven.

import type { MiddlewareHandler } from "hono";
import type { AppBindings } from "../env";

/**
 * 403 with its OWN code: the client needs to tell this apart from "session expired" (401) to offer a resend instead
 * of telling the person to log in again.
 */
export const requireVerifiedEmail: MiddlewareHandler<AppBindings> = async (c, next) => {
  const row = await c.env.DB.prepare("SELECT email_verified_at FROM users WHERE id = ?1")
    .bind(c.var.userId)
    .first<{ email_verified_at: string | null }>();

  if (!row?.email_verified_at) return c.json({ error: "email_not_verified" }, 403);

  await next();
};
