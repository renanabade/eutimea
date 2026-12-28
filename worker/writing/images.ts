// worker/writing/images.ts: storing and serving Notebook images (shared/noteImages.ts). Access through the page
// (owner or branch member), identity from the session; the encryption is that of the owning account.
import type { Env } from "../env";
import { NOTE_IMAGE_CHUNK, NOTE_IMAGE_QUOTA_BYTES, type NoteImageUpload } from "../../shared/noteImages";
import { noteAccess } from "../lib/access";
import { decryptField, encryptField, getOrCreateDek } from "../lib/contentCrypto";

const bytesOf = (b64: string) =>
  Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);

export async function saveNoteImage(
  env: Env,
  userId: string,
  pageId: string,
  input: NoteImageUpload,
): Promise<{ ok: true; id: string } | { ok: false; error: "not_found" | "quota_exceeded"; status: 404 | 413 }> {
  const access = await noteAccess(env.DB, pageId, userId);
  if (!access) return { ok: false, error: "not_found", status: 404 };
  const bytes = bytesOf(input.data);
  const used = await env.DB.prepare("SELECT COALESCE(SUM(bytes),0) AS n FROM note_images WHERE user_id=?1")
    .bind(access.ownerId)
    .first<{ n: number }>();
  if ((used?.n ?? 0) + bytes > NOTE_IMAGE_QUOTA_BYTES) return { ok: false, error: "quota_exceeded", status: 413 };
  const id = crypto.randomUUID();
  const dek = await getOrCreateDek(env.DB, env, access.ownerId);
  const parts: string[] = [];
  for (let i = 0; i < input.data.length; i += NOTE_IMAGE_CHUNK) parts.push(input.data.slice(i, i + NOTE_IMAGE_CHUNK));
  const chunks = await Promise.all(
    parts.map(async (part, n) => (dek ? encryptField(part, dek, "note_image_chunks", id, `chunk:${n}`) : part)),
  );
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO note_images(id,user_id,page_id,created_by,mime,bytes,chunks,enc) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
    ).bind(id, access.ownerId, pageId, userId, input.mime, bytes, chunks.length, dek ? 1 : 0),
    ...chunks.map((data, n) =>
      env.DB.prepare("INSERT INTO note_image_chunks(image_id,n,data) VALUES (?1,?2,?3)").bind(id, n, data),
    ),
  ]);
  return { ok: true, id };
}

export async function readNoteImage(
  env: Env,
  userId: string,
  imageId: string,
): Promise<{ mime: string; body: Uint8Array } | null> {
  const image = await env.DB.prepare("SELECT id,user_id,page_id,mime,chunks,enc FROM note_images WHERE id=?1")
    .bind(imageId)
    .first<{ id: string; user_id: string; page_id: string; mime: string; chunks: number; enc: number }>();
  if (!image || !(await noteAccess(env.DB, image.page_id, userId))) return null;
  const rows = (
    await env.DB.prepare("SELECT n,data FROM note_image_chunks WHERE image_id=?1 ORDER BY n")
      .bind(imageId)
      .all<{ n: number; data: string }>()
  ).results;
  if (rows.length !== image.chunks) return null;
  const dek = image.enc ? await getOrCreateDek(env.DB, env, image.user_id) : null;
  if (image.enc && !dek) return null;
  const b64 = (
    await Promise.all(
      rows.map((row) => (dek ? decryptField(row.data, dek, "note_image_chunks", imageId, `chunk:${row.n}`) : row.data)),
    )
  ).join("");
  const raw = atob(b64);
  const body = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) body[i] = raw.charCodeAt(i);
  return { mime: image.mime, body };
}
