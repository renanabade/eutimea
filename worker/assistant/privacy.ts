import type { Env } from "../env";
import { decryptRowsForExport } from "../lib/exportCrypto";
import { attachmentBytes } from "./attachments";
import { toB64 } from "../../shared/fieldCrypto";
export async function exportAssistant(env: Env, userId: string) {
  const tables = ["assistant_runs", "assistant_project_contexts", "assistant_attachments"] as const;
  const entries = await Promise.all(
    tables.map(async (table) => {
      const rows = await env.DB.prepare("SELECT * FROM " + table + " WHERE user_id=?1")
        .bind(userId)
        .all();
      return [table, await decryptRowsForExport(env.DB, env, userId, table, rows.results)];
    }),
  );
  return Object.fromEntries(entries);
}
export async function removeAssistantFiles(env: Env, userId: string, conversationId?: string) {
  const files = await env.DB.prepare(
    "SELECT object_key FROM assistant_attachments WHERE user_id=?1 AND (?2 IS NULL OR conversation_id=?2)",
  )
    .bind(userId, conversationId ?? null)
    .all<{ object_key: string }>();
  if (files.results.length && !env.ASSISTANT_FILES) throw new Error("attachment_storage_unavailable");
  for (let i = 0; i < files.results.length; i += 100)
    await env.ASSISTANT_FILES!.delete(files.results.slice(i, i + 100).map((x) => x.object_key));
}
/** Stream file contents so exporting the full attachment library does not accumulate blobs. */
export function exportAssistantFiles(env: Env, userId: string) {
  let cursor = "";
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const row = await env.DB.prepare(
        "SELECT id FROM assistant_attachments WHERE user_id=?1 AND id>?2 ORDER BY id LIMIT 1",
      )
        .bind(userId, cursor)
        .first<{ id: string }>();
      if (!row) {
        controller.close();
        return;
      }
      const file = await attachmentBytes(env, userId, row.id);
      if (!file) throw new Error("attachment_unavailable");
      cursor = row.id;
      controller.enqueue(
        new TextEncoder().encode(JSON.stringify({ id: row.id, mime: file.mime, base64: toB64(file.bytes) }) + "\n"),
      );
    },
  });
}
