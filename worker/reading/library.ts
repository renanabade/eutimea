import type { Env } from "../env";
import {
  currentLibraryTrack,
  type LibraryBook,
  type LibraryOperation,
  type LibraryResult,
  type ReadingLibrary,
} from "../../shared/reading/library";
import { decryptTitle, encryptTitle, encryptItemFields } from "../lib/sourceCrypto";
import { decryptField, encryptField, getOrCreateDek } from "../lib/contentCrypto";

export class ReadingLibraryError extends Error {
  constructor(readonly code: "not_found" | "invalid_reference" | "idempotency_conflict") {
    super(code);
  }
}
const parse = (raw: string | null) => {
  try {
    return JSON.parse(raw ?? "{}");
  } catch {
    return {};
  }
};
const unique = (values: string[]) => [...new Set(values)];
type Row = Record<string, any>;
const bookAccess =
  "(b.user_id=?1 OR EXISTS(SELECT 1 FROM reading_book_members m WHERE m.book_id=b.id AND m.user_id=?1))";
const shelfAccess =
  "(s.user_id=?1 OR EXISTS(SELECT 1 FROM reading_shelf_members m WHERE m.shelf_id=s.id AND m.user_id=?1))";

/** Reads ONLY the independent domain. Legacy locations are provenance, never prerequisites. */
export async function readReadingLibrary(env: Env, userId: string): Promise<ReadingLibrary> {
  const db = env.DB;
  const [books, shelves, memberships, areas, sessions, days, versions, queue] = await db.batch<Row>([
    db
      .prepare(`SELECT b.* FROM reading_books b WHERE b.deleted=0 AND ${bookAccess} ORDER BY b.position,b.id`)
      .bind(userId),
    db.prepare(`SELECT s.* FROM reading_shelves s WHERE ${shelfAccess} ORDER BY s.rowid`).bind(userId),
    db
      .prepare(
        `SELECT r.* FROM reading_shelf_books r JOIN reading_books b ON b.id=r.book_id JOIN reading_shelves s ON s.id=r.shelf_id WHERE b.deleted=0 AND s.deleted=0 AND s.internal=0 AND ${bookAccess} AND ${shelfAccess}`,
      )
      .bind(userId),
    db
      .prepare(`SELECT a.* FROM reading_shelf_areas a JOIN reading_shelves s ON s.id=a.shelf_id WHERE ${shelfAccess}`)
      .bind(userId),
    db
      .prepare(
        `SELECT t.* FROM reading_sessions t JOIN reading_books b ON b.id=t.book_id WHERE t.user_id=?1 AND b.deleted=0 AND ${bookAccess} ORDER BY t.created_at DESC,t.rowid DESC`,
      )
      .bind(userId),
    db.prepare("SELECT * FROM reading_days WHERE user_id=?1").bind(userId),
    db.prepare("SELECT * FROM reading_activity_versions WHERE user_id=?1").bind(userId),
    db.prepare("SELECT * FROM reading_queue WHERE user_id=?1").bind(userId),
  ]);
  const plainBooks: LibraryBook[] = [];
  for (const b of books.results) {
    const dek = b.enc ? await getOrCreateDek(db, env, b.user_id) : null;
    const payload = {
      ...parse(b.payload_json),
      ...(dek && b.payload_enc ? parse(await decryptField(b.payload_enc, dek, b.crypto_table, b.id, "payload")) : {}),
    };
    const legacy = shelves.results.find((s) => s.id === b.legacy_source_id);
    const tags = [...(Array.isArray(payload.reading_tags) ? payload.reading_tags : [])];
    for (const shelf of parse(legacy?.legacy_config).shelves ?? [])
      if (payload.shelves?.includes(shelf.id) && typeof shelf.label === "string") tags.push(shelf.label);
    const seen = new Set<string>();
    payload.reading_tags = tags
      .filter((tag: unknown): tag is string => typeof tag === "string")
      .map((tag: string) => tag.trim())
      .filter((tag: string) => {
        const key = tag.toLocaleLowerCase();
        if (!tag || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    plainBooks.push({
      id: b.id,
      user_id: b.user_id,
      title: await decryptTitle(db, env, b.crypto_table, b as any),
      payload,
      position: b.position,
      hidden: !!b.hidden,
      version: b.version,
      legacy_source_id: b.legacy_source_id,
      legacy_done: !!b.legacy_done,
      legacy_highlighted: !!b.legacy_highlighted,
      shelf_ids: memberships.results.filter((r) => r.book_id === b.id).map((r) => r.shelf_id),
    });
  }
  return {
    books: plainBooks,
    shelves: await Promise.all(
      shelves.results
        .filter((s) => !s.deleted && !s.internal)
        .map(async (s) => ({
          id: s.id,
          user_id: s.user_id,
          title: await decryptTitle(db, env, s.crypto_table, s as any),
          area_ids: areas.results.filter((a) => a.shelf_id === s.id).map((a) => a.area_id),
          version: s.version,
          shared: s.user_id !== userId,
        })),
    ),
    activities: unique(sessions.results.map((t) => t.book_id)).map((id) => ({
      id,
      version: versions.results.find((v) => v.book_id === id)!.version,
      tracks: sessions.results
        .filter((t) => t.book_id === id)
        .map((t) => ({
          id: t.id,
          status: t.status,
          progress_page: t.progress_page,
          progress_percent: t.progress_percent,
          started_at: t.started_at,
          finished_at: t.finished_at,
          created_at: t.created_at,
          updated_at: t.updated_at,
          days: days.results
            .filter((d) => d.track_id === t.id)
            .map((d) => ({
              local_date: d.local_date,
              page: d.page,
              percent: d.percent,
              created_at: d.created_at,
              updated_at: d.updated_at,
            })),
        })),
    })),
    queue: {
      id: userId,
      version: queue.results[0]?.version ?? null,
      book_ids: queue.results[0]
        ? (parse(queue.results[0].book_ids_json) as string[]).filter((id) => plainBooks.some((b) => b.id === id))
        : [],
    },
  };
}
export async function readReadingLibraryDocuments(env: Env, userId: string) {
  const library = await readReadingLibrary(env, userId);
  const deleted = await env.DB.prepare(
    `SELECT 'book' AS resource,b.id,b.version FROM reading_books b WHERE b.deleted=1 AND ${bookAccess} UNION ALL SELECT 'shelf',s.id,s.version FROM reading_shelves s WHERE s.deleted=1 AND ${shelfAccess}`,
  )
    .bind(userId)
    .all<{ resource: string; id: string; version: number }>();
  return {
    ...library,
    has_more: false,
    documents: [
      ...library.books.map((data) => ({ resource: "book", id: data.id, version: data.version, deleted: false, data })),
      ...library.shelves.map((data) => ({
        resource: "shelf",
        id: data.id,
        version: data.version,
        deleted: false,
        data,
      })),
      ...library.activities.map((data) => ({
        resource: "activity",
        id: data.id,
        version: data.version,
        deleted: false,
        data,
      })),
      { resource: "queue", id: library.queue.id, version: library.queue.version, deleted: false, data: library.queue },
      ...deleted.results.map((row) => ({ ...row, deleted: true })),
    ],
  };
}
async function digest(value: unknown) {
  const canonical = (v: any): any =>
    Array.isArray(v)
      ? v.map(canonical)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, canonical(v[k])]),
          )
        : v;
  return [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(canonical(value)))),
    ),
  ]
    .map((v) => v.toString(16).padStart(2, "0"))
    .join("");
}

/** One mutation adapter for HTTP, encrypted offline outbox and the Assistant. */
export async function applyLibraryOperation(env: Env, userId: string, op: LibraryOperation): Promise<LibraryResult> {
  const db = env.DB,
    resource = op.type.split(".")[0],
    now = new Date().toISOString();
  const oldBook =
    resource === "book" || resource === "activity"
      ? await db
          .prepare(`SELECT b.* FROM reading_books b WHERE b.id=?2 AND ${bookAccess}`)
          .bind(userId, op.id)
          .first<Row>()
      : null;
  const oldShelf =
    resource === "shelf"
      ? await db.prepare("SELECT * FROM reading_shelves WHERE id=?1 AND user_id=?2").bind(op.id, userId).first<Row>()
      : null;
  if (resource === "queue" && op.id !== userId) throw new ReadingLibraryError("not_found");
  if (resource === "activity" && (!oldBook || oldBook.deleted)) throw new ReadingLibraryError("not_found");
  if (
    (resource === "book" && !oldBook && op.type !== "book.create") ||
    (resource === "shelf" && !oldShelf && op.type !== "shelf.create")
  )
    throw new ReadingLibraryError("not_found");
  if (
    (op.type === "book.create" &&
      (await db.prepare("SELECT id FROM reading_books WHERE id=?1 AND user_id!=?2").bind(op.id, userId).first())) ||
    (op.type === "shelf.create" &&
      (await db.prepare("SELECT id FROM reading_shelves WHERE id=?1 AND user_id!=?2").bind(op.id, userId).first()))
  )
    throw new ReadingLibraryError("not_found");
  const hash = await digest(op),
    receipt = await db
      .prepare("SELECT * FROM reading_library_receipts WHERE user_id=?1 AND operation_id=?2")
      .bind(userId, op.operation_id)
      .first<Row>();
  if (receipt) {
    if (receipt.input_hash !== hash) throw new ReadingLibraryError("idempotency_conflict");
    return { status: "applied", version: receipt.version, duplicate: true };
  }
  if (oldBook?.deleted || oldShelf?.deleted) throw new ReadingLibraryError("not_found");
  const versionSql =
    resource === "book"
      ? "SELECT version FROM reading_books WHERE id=?"
      : resource === "shelf"
        ? "SELECT version FROM reading_shelves WHERE id=?"
        : resource === "activity"
          ? "SELECT version FROM reading_activity_versions WHERE book_id=? AND user_id=?"
          : "SELECT version FROM reading_queue WHERE user_id=?";
  const versionArgs = resource === "activity" ? [op.id, userId] : [op.id];
  const current =
    (
      await db
        .prepare(versionSql)
        .bind(...versionArgs)
        .first<{ version: number }>()
    )?.version ?? null;
  if (current !== op.base_version || (op.type.endsWith(".create") && current !== null))
    return { status: "conflict", version: current };
  const attempt = crypto.randomUUID();
  const guard = "EXISTS(SELECT 1 FROM reading_library_receipts WHERE user_id=? AND operation_id=? AND attempt=?)";
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT OR IGNORE INTO reading_library_receipts(user_id,operation_id,input_hash,version,attempt) SELECT ?,?,?,0,? WHERE (${versionSql}) IS ?`,
      )
      .bind(userId, op.operation_id, hash, attempt, ...versionArgs, op.base_version),
  ];
  const add = (sql: string, args: any[] = []) =>
    statements.push(db.prepare(sql).bind(...args, userId, op.operation_id, attempt));
  const snapshot = await readReadingLibrary(env, userId);
  if (op.type === "book.create" || op.type === "book.update") {
    const previous = snapshot.books.find((b) => b.id === op.id);
    const title = op.data.title ?? previous!.title,
      payload = op.data.payload ?? previous?.payload ?? {},
      hidden = op.type === "book.update" ? Number(op.data.hidden ?? previous?.hidden ?? false) : 0;
    const owner = oldBook?.user_id ?? userId,
      table = oldBook?.crypto_table ?? "reading_books";
    if (oldBook?.legacy_source_id && Array.isArray(payload.reading_tags) && Array.isArray(payload.shelves)) {
      const legacy = await db
        .prepare("SELECT legacy_config FROM reading_shelves WHERE id=?1")
        .bind(oldBook.legacy_source_id)
        .first<{ legacy_config: string }>();
      const labels = parse(legacy?.legacy_config ?? null).shelves ?? [];
      payload.shelves = payload.shelves.filter((id) => {
        const name = labels.find((s: any) => s.id === id)?.label;
        return (
          !name ||
          (payload.reading_tags as unknown[]).some(
            (tag) => typeof tag === "string" && tag.toLocaleLowerCase() === name.toLocaleLowerCase(),
          )
        );
      });
    }
    const shelfIds = unique(op.data.shelf_ids ?? previous?.shelf_ids ?? []);
    for (const id of shelfIds)
      if (!snapshot.shelves.some((s) => s.id === id && (!s.shared || previous?.shelf_ids.includes(id))))
        throw new ReadingLibraryError("invalid_reference");
    let encrypted;
    if (table === "source_items") encrypted = await encryptItemFields(db, env, owner, op.id, title, payload);
    else {
      const dek = await getOrCreateDek(db, env, owner);
      const name = await encryptTitle(db, env, table, owner, op.id, title);
      encrypted = {
        ...name,
        payloadJson: dek ? "{}" : JSON.stringify(payload),
        payloadEnc: dek ? await encryptField(JSON.stringify(payload), dek, table, op.id, "payload") : null,
      };
    }
    if (op.type === "book.create")
      add(
        `INSERT INTO reading_books(id,user_id,title,title_enc,payload_json,payload_enc,enc,position) SELECT ?,?,?,?,?,?,?,? WHERE ${guard}`,
        [
          op.id,
          userId,
          encrypted.title,
          encrypted.titleEnc,
          encrypted.payloadJson,
          encrypted.payloadEnc,
          encrypted.enc,
          snapshot.books.length,
        ],
      );
    else if (
      oldBook?.legacy_source_id &&
      (await db.prepare("SELECT id FROM source_items WHERE id=?1").bind(op.id).first())
    )
      add(
        `UPDATE source_items SET title=?,title_enc=?,payload_json=?,payload_enc=?,enc=?,hidden=? WHERE id=? AND ${guard}`,
        [
          encrypted.title,
          encrypted.titleEnc,
          encrypted.payloadJson,
          encrypted.payloadEnc,
          encrypted.enc,
          hidden,
          op.id,
        ],
      );
    else
      add(
        `UPDATE reading_books SET title=?,title_enc=?,payload_json=?,payload_enc=?,enc=?,hidden=?,version=version+1 WHERE id=? AND ${guard}`,
        [
          encrypted.title,
          encrypted.titleEnc,
          encrypted.payloadJson,
          encrypted.payloadEnc,
          encrypted.enc,
          hidden,
          op.id,
        ],
      );
    if (op.data.shelf_ids !== undefined || op.type === "book.create") {
      add(
        `DELETE FROM reading_shelf_books WHERE book_id=? AND shelf_id IN(SELECT id FROM reading_shelves WHERE user_id=?) AND ${guard}`,
        [op.id, userId],
      );
      for (const id of shelfIds)
        add(`INSERT OR IGNORE INTO reading_shelf_books SELECT ?,? WHERE ${guard}`, [id, op.id]);
      // Compatibility mirror for an EXISTING old shelf. Never create a backing source.
      const oldShelves = await db
        .prepare("SELECT s.id,s.config_json FROM sources s WHERE s.user_id=?1 AND s.type='reading_list'")
        .bind(userId)
        .all<{ id: string; config_json: string }>();
      for (const shelf of oldShelves.results) {
        const config = parse(shelf.config_json),
          included = shelfIds.includes(shelf.id);
        const refs = (Array.isArray(config.reading_refs) ? config.reading_refs : []).filter(
          (id: string) => id !== op.id,
        );
        const excluded = (Array.isArray(config.reading_excluded) ? config.reading_excluded : []).filter(
          (id: string) => id !== op.id,
        );
        if (included && oldBook?.legacy_source_id !== shelf.id) refs.push(op.id);
        if (!included && oldBook?.legacy_source_id === shelf.id) excluded.push(op.id);
        if (included || previous?.shelf_ids.includes(shelf.id))
          add(
            `UPDATE sources SET config_json=json_set(config_json,'$.reading_refs',json(?),'$.reading_excluded',json(?)) WHERE id=? AND ${guard}`,
            [JSON.stringify(refs), JSON.stringify(excluded), shelf.id],
          );
      }
    }
  } else if (op.type === "book.delete") {
    add(
      `UPDATE reading_books SET deleted=1,title='',title_enc=NULL,payload_json='{}',payload_enc=NULL,version=version+1 WHERE id=? AND ${guard}`,
      [op.id],
    );
    add(`DELETE FROM reading_sessions WHERE book_id=? AND ${guard}`, [op.id]);
    if (oldBook?.legacy_source_id) add(`DELETE FROM source_items WHERE id=? AND ${guard}`, [op.id]);
  } else if (op.type === "shelf.create" || op.type === "shelf.update") {
    for (const id of op.data.area_ids)
      if (!(await db.prepare("SELECT id FROM categories WHERE id=?1 AND user_id=?2").bind(id, userId).first()))
        throw new ReadingLibraryError("invalid_reference");
    const table = oldShelf?.crypto_table ?? "reading_shelves",
      encrypted = await encryptTitle(db, env, table, userId, op.id, op.data.title);
    if (op.type === "shelf.create")
      add(`INSERT INTO reading_shelves(id,user_id,title,title_enc,enc) SELECT ?,?,?,?,? WHERE ${guard}`, [
        op.id,
        userId,
        encrypted.title,
        encrypted.titleEnc,
        encrypted.enc,
      ]);
    else if (oldShelf?.legacy_source_id && (await db.prepare("SELECT id FROM sources WHERE id=?1").bind(op.id).first()))
      add(`UPDATE sources SET title=?,title_enc=?,enc=? WHERE id=? AND ${guard}`, [
        encrypted.title,
        encrypted.titleEnc,
        encrypted.enc,
        op.id,
      ]);
    else
      add(`UPDATE reading_shelves SET title=?,title_enc=?,enc=?,version=version+1 WHERE id=? AND ${guard}`, [
        encrypted.title,
        encrypted.titleEnc,
        encrypted.enc,
        op.id,
      ]);
    add(`DELETE FROM reading_shelf_areas WHERE shelf_id=? AND ${guard}`, [op.id]);
    for (const id of unique(op.data.area_ids))
      add(`INSERT INTO reading_shelf_areas SELECT ?,? WHERE ${guard}`, [op.id, id]);
    if (oldShelf?.legacy_source_id && (await db.prepare("SELECT id FROM sources WHERE id=?1").bind(op.id).first())) {
      add(`DELETE FROM source_categories WHERE source_id=? AND ${guard}`, [op.id]);
      for (const id of unique(op.data.area_ids))
        add(`INSERT INTO source_categories(source_id,category_id) SELECT ?,? WHERE ${guard}`, [op.id, id]);
    }
  } else if (op.type === "shelf.delete") {
    add(`UPDATE reading_shelves SET deleted=1,version=version+1 WHERE id=? AND ${guard}`, [op.id]);
    add(`DELETE FROM reading_shelf_books WHERE shelf_id=? AND ${guard}`, [op.id]);
    add(`DELETE FROM reading_shelf_areas WHERE shelf_id=? AND ${guard}`, [op.id]);
    if (oldShelf?.legacy_source_id) {
      add(
        `UPDATE sources SET config_json=json_set(config_json,'$.reading_shelf_archived',json('true')) WHERE id=? AND ${guard}`,
        [op.id],
      );
      add(`DELETE FROM source_categories WHERE source_id=? AND ${guard}`, [op.id]);
    }
  } else if (op.type === "queue.set") {
    for (const id of op.data.book_ids)
      if (!snapshot.books.some((b) => b.id === id)) throw new ReadingLibraryError("invalid_reference");
    add(
      `INSERT INTO reading_queue(user_id,book_ids_json) SELECT ?,? WHERE ${guard} ON CONFLICT(user_id) DO UPDATE SET book_ids_json=excluded.book_ids_json,version=version+1`,
      [userId, JSON.stringify(unique(op.data.book_ids))],
    );
    add(
      `UPDATE sources SET config_json=json_set(config_json,'$.reading_queue',json(?)) WHERE user_id=? AND type='reading_list' AND json_extract(config_json,'$.reading_library')=1 AND ${guard}`,
      [JSON.stringify(unique(op.data.book_ids)), userId],
    );
  } else {
    const activity = snapshot.activities.find((a) => a.id === op.id),
      track = currentLibraryTrack(activity);
    if (op.type === "activity.start" && (!track || track.status === "finished")) {
      if (await db.prepare("SELECT id FROM reading_sessions WHERE id=?1").bind(op.data.track_id).first())
        throw new ReadingLibraryError("invalid_reference");
      add(
        `INSERT INTO reading_sessions(id,user_id,book_id,status,started_at,created_at,updated_at) SELECT ?,?,?,'reading',?,?,? WHERE ${guard}`,
        [op.data.track_id, userId, op.id, now, now, now],
      );
    } else {
      if (!track || (track.status === "finished" && op.type !== "activity.today"))
        throw new ReadingLibraryError("invalid_reference");
      const status =
        op.type === "activity.finish"
          ? "finished"
          : op.type === "activity.start"
            ? "reading"
            : op.type === "activity.update"
              ? (op.data.status ?? track.status)
              : track.status;
      const page =
        (op.type === "activity.update" || op.type === "activity.today") && op.data.page !== undefined
          ? op.data.page
          : track.progress_page;
      const percent =
        (op.type === "activity.update" || op.type === "activity.today") && op.data.percent !== undefined
          ? op.data.percent
          : track.progress_percent;
      const finished = op.type === "activity.finish" ? now : track.finished_at;
      const legacy = await db
        .prepare("SELECT id FROM reading_tracks WHERE id=?1 AND user_id=?2")
        .bind(track.id, userId)
        .first();
      add(
        `UPDATE ${legacy ? "reading_tracks" : "reading_sessions"} SET status=?,progress_page=?,progress_percent=?,finished_at=?,updated_at=? WHERE id=? AND user_id=? AND ${guard}`,
        [status, page, percent, finished, now, track.id, userId],
      );
      if (op.type === "activity.today")
        add(
          `INSERT INTO ${legacy ? "reading_daily_entries" : "reading_days"}(user_id,track_id,local_date,page,percent,created_at,updated_at) SELECT ?,?,?,?,?,?,? WHERE ${guard} ON CONFLICT(user_id,track_id,local_date) DO UPDATE SET page=excluded.page,percent=excluded.percent,updated_at=excluded.updated_at`,
          [userId, track.id, op.data.local_date, page, percent, now, now],
        );
    }
  }
  statements.push(
    db
      .prepare(
        `UPDATE reading_library_receipts SET version=COALESCE((${versionSql}),1) WHERE user_id=? AND operation_id=? AND attempt=?`,
      )
      .bind(...versionArgs, userId, op.operation_id, attempt),
  );
  await db.batch(statements);
  const saved = await db
    .prepare("SELECT version,input_hash,attempt FROM reading_library_receipts WHERE user_id=?1 AND operation_id=?2")
    .bind(userId, op.operation_id)
    .first<{ version: number; input_hash: string; attempt: string }>();
  if (saved && saved.input_hash !== hash) throw new ReadingLibraryError("idempotency_conflict");
  return saved
    ? { status: "applied", version: saved.version, duplicate: saved.attempt !== attempt }
    : {
        status: "conflict",
        version:
          (
            await db
              .prepare(versionSql)
              .bind(...versionArgs)
              .first<{ version: number }>()
          )?.version ?? null,
      };
}
