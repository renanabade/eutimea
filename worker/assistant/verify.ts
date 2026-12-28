import type { Env } from "../env";
import { decryptRowsForExport } from "../lib/exportCrypto";
import { readAccountPreferences } from "../account/preferences";
/** Readback for receipts from operations predating the sync protocols. */
export async function verifyResource(env: Env, userId: string, resource: unknown) {
  if (!resource || typeof resource !== "object") return null;
  const value = resource as Record<string, unknown>;
  if (
    value.kind === "account_preferences" &&
    value.id === userId &&
    value.expected &&
    typeof value.expected === "object"
  ) {
    const current = await readAccountPreferences(env, userId);
    const expected = value.expected as Record<string, unknown>;
    return current &&
      Object.entries(expected).every(([key, val]) => (current as unknown as Record<string, unknown>)[key] === val)
      ? current
      : null;
  }
  const ids = [
    ...new Set(
      [
        value.id,
        value.source_id,
        value.sourceId,
        ...(Array.isArray(value.ids) ? value.ids : []),
        ...(Array.isArray(value.considered) ? value.considered : []),
      ].filter((x): x is string => typeof x === "string"),
    ),
  ];
  if (!ids.length) return null;
  const tables = [
    "sources",
    "source_items",
    "agenda_events",
    "finance_books",
    "finance_accounts",
    "finance_transactions",
    "finance_subscriptions",
    "assistant_project_contexts",
    "assistant_attachments",
  ] as const;
  const documents: unknown[] = [];
  for (const id of ids) {
    let found = false;
    for (const table of tables) {
      const row = await env.DB.prepare("SELECT * FROM " + table + " WHERE id=?1 AND user_id=?2")
        .bind(id, userId)
        .first();
      if (row) {
        documents.push({ table, ...(await decryptRowsForExport(env.DB, env, userId, table, [row]))[0] });
        found = true;
        break;
      }
    }
    if (!found && value.deleted !== true) return null;
    if (!found) documents.push({ id, deleted: true });
  }
  return documents;
}
