import { z } from "zod";
import type { Env } from "../env";
import { privateFields } from "./store";
import { decryptRowsForExport } from "../lib/exportCrypto";
export const projectSchema = z
  .object({
    area_id: z.string().uuid(),
    revision: z.number().int().nonnegative(),
    goal: z.string().max(4000),
    constraints: z.array(z.string().max(1000)).max(100),
    decisions: z.array(z.string().max(2000)).max(100),
    stages: z.array(z.string().max(1000)).max(100),
    resources: z.array(z.object({ id: z.string().max(80), kind: z.string().max(40) })).max(200),
  })
  .strict();
export async function readProjects(env: Env, userId: string, areaId?: string) {
  const rows = await env.DB.prepare(
    "SELECT * FROM assistant_project_contexts WHERE user_id=?1 AND (?2 IS NULL OR area_id=?2) ORDER BY updated_at DESC LIMIT 80",
  )
    .bind(userId, areaId ?? null)
    .all();
  const decoded = await decryptRowsForExport(env.DB, env, userId, "assistant_project_contexts", rows.results);
  return decoded.map((row) => ({
    id: row.id,
    area_id: row.area_id,
    revision: row.revision,
    ...JSON.parse(String(row.content)),
  }));
}
export async function writeProject(env: Env, userId: string, raw: unknown) {
  const data = projectSchema.parse(raw);
  if (
    !(await env.DB.prepare("SELECT id FROM categories WHERE id=?1 AND user_id=?2").bind(data.area_id, userId).first())
  )
    return { ok: false, error: "not_found" };
  const id = data.area_id;
  const { area_id: _, revision, ...content } = data;
  const v = await privateFields(env, userId, "assistant_project_contexts", id, "content", content);
  const result = await env.DB.prepare(
    `INSERT INTO assistant_project_contexts(id,user_id,area_id,revision,content,content_enc,enc,updated_at)
    SELECT ?1,?2,?1,1,?3,?4,?5,?6 WHERE ?7=0
    ON CONFLICT(user_id,area_id) DO UPDATE SET content=excluded.content,content_enc=excluded.content_enc,enc=excluded.enc,revision=assistant_project_contexts.revision+1,updated_at=excluded.updated_at WHERE assistant_project_contexts.revision=?7`,
  )
    .bind(id, userId, v.plain, v.encrypted, v.enc, new Date().toISOString(), revision)
    .run();
  // SQLite's INSERT SELECT WHERE also gates the update, so existing revisions use an explicit CAS.
  if (revision > 0) {
    const updated = await env.DB.prepare(
      "UPDATE assistant_project_contexts SET content=?1,content_enc=?2,enc=?3,revision=revision+1,updated_at=?4 WHERE id=?5 AND user_id=?6 AND revision=?7",
    )
      .bind(v.plain, v.encrypted, v.enc, new Date().toISOString(), id, userId, revision)
      .run();
    if (updated.meta.changes !== 1) return { ok: false, error: "conflict" };
  } else if (result.meta.changes !== 1) return { ok: false, error: "conflict" };
  return { ok: true, data: (await readProjects(env, userId, id))[0] };
}
