// worker/lib/internalAccounts.ts: team accounts kept out of product metrics (#74). Domain-based rule
// (INTERNAL_EMAIL_DOMAINS, including subdomains); never personal emails in the code. It only turns the flag on:
// turning it off is the mod's decision, and the domain rule applies again on the next check.
import type { Env } from "../env";

export function internalDomains(env: Pick<Env, "INTERNAL_EMAIL_DOMAINS">): string[] {
  return (env.INTERNAL_EMAIL_DOMAINS ?? "")
    .split(",")
    .map((domain) => domain.trim().toLowerCase())
    .filter(Boolean);
}

export function isInternalEmail(email: string, domains: string[]): boolean {
  const host = email.trim().toLowerCase().split("@")[1] ?? "";
  return !!host && domains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

export async function markInternalByDomain(env: Env, userId: string): Promise<void> {
  const domains = internalDomains(env);
  if (!domains.length) return;
  const rows = await env.DB.prepare("SELECT email FROM auth_identities WHERE user_id=?1 AND email IS NOT NULL")
    .bind(userId)
    .all<{ email: string }>();
  if (!(rows.results ?? []).some((row) => isInternalEmail(row.email, domains))) return;
  await env.DB.prepare("UPDATE users SET is_internal=1 WHERE id=?1 AND is_internal=0").bind(userId).run();
}
