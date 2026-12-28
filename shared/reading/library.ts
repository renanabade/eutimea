import { z } from "zod";
import { patchSchema } from "../patchSchema";

export interface LibraryBook {
  id: string;
  user_id: string;
  title: string;
  payload: Record<string, unknown>;
  hidden: boolean;
  position: number;
  shelf_ids: string[];
  version: number;
  legacy_source_id: string | null;
  legacy_done: boolean;
  legacy_highlighted: boolean;
}
export interface LibraryShelf {
  id: string;
  user_id: string;
  title: string;
  area_ids: string[];
  version: number;
  shared: boolean;
}
export interface LibraryDay {
  local_date: string;
  page: number | null;
  percent: number | null;
  created_at: string;
  updated_at: string;
}
export interface LibraryTrack {
  id: string;
  status: "want_to_read" | "reading" | "paused" | "finished" | "abandoned";
  progress_page: number | null;
  progress_percent: number | null;
  started_at: string;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
  days: LibraryDay[];
}
export interface LibraryActivity {
  id: string;
  version: number;
  tracks: LibraryTrack[];
}
export interface ReadingLibrary {
  books: LibraryBook[];
  shelves: LibraryShelf[];
  activities: LibraryActivity[];
  queue: { id: string; version: number | null; book_ids: string[] };
}
const identity = {
  id: z.string().uuid(),
  operation_id: z.string().uuid(),
  base_version: z.number().int().positive().nullable(),
};
const book = z
  .object({
    title: z.string().trim().min(1).max(280),
    payload: z.record(z.string(), z.unknown()).default({}),
    shelf_ids: z.array(z.string().uuid()).max(200).default([]),
  })
  .strict();
const shelf = z
  .object({ title: z.string().trim().min(1).max(120), area_ids: z.array(z.string().uuid()).max(200).default([]) })
  .strict();
const progress = z
  .object({
    page: z.number().int().min(0).nullable().optional(),
    percent: z.number().min(0).max(100).nullable().optional(),
    status: z.enum(["want_to_read", "reading", "paused", "abandoned"]).optional(),
  })
  .strict();
export const libraryOperationSchema = z.discriminatedUnion("type", [
  z.object({ ...identity, type: z.literal("book.create"), data: book }).strict(),
  z
    .object({
      ...identity,
      type: z.literal("book.update"),
      data: patchSchema(book).extend({ hidden: z.boolean().optional() }).strict(),
    })
    .strict(),
  z.object({ ...identity, type: z.literal("book.delete") }).strict(),
  z.object({ ...identity, type: z.literal("shelf.create"), data: shelf }).strict(),
  z.object({ ...identity, type: z.literal("shelf.update"), data: shelf }).strict(),
  z.object({ ...identity, type: z.literal("shelf.delete") }).strict(),
  z
    .object({
      ...identity,
      type: z.literal("queue.set"),
      data: z.object({ book_ids: z.array(z.string().uuid()).max(10000) }).strict(),
    })
    .strict(),
  z
    .object({
      ...identity,
      type: z.literal("activity.start"),
      data: z.object({ track_id: z.string().uuid() }).strict(),
    })
    .strict(),
  z.object({ ...identity, type: z.literal("activity.update"), data: progress }).strict(),
  z
    .object({
      ...identity,
      type: z.literal("activity.today"),
      data: progress
        .omit({ status: true })
        .extend({ local_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })
        .strict(),
    })
    .strict(),
  z.object({ ...identity, type: z.literal("activity.finish"), data: z.object({}).strict() }).strict(),
]);
export type LibraryOperation = z.infer<typeof libraryOperationSchema>;
export type LibraryChange = {
  [K in LibraryOperation["type"]]: Omit<Extract<LibraryOperation, { type: K }>, "operation_id" | "base_version">;
}[LibraryOperation["type"]];
export type LibraryResult =
  { status: "applied"; version: number; duplicate: boolean } | { status: "conflict"; version: number | null };
export const libraryReadSchema = z.object({}).strict();
export function currentLibraryTrack(activity?: LibraryActivity) {
  return activity?.tracks.find((t) => t.status !== "finished") ?? activity?.tracks[0];
}
export function libraryBookState(book: LibraryBook, activity?: LibraryActivity) {
  return (
    currentLibraryTrack(activity)?.status ??
    (book.legacy_done ? "finished" : book.legacy_highlighted ? "reading" : "want_to_read")
  );
}
export function libraryResource(change: Pick<LibraryChange, "type" | "id">) {
  return change.type.split(".")[0] + ":" + change.id;
}
export function libraryVersion(snapshot: ReadingLibrary, change: Pick<LibraryChange, "type" | "id">): number | null {
  const resource = change.type.split(".")[0];
  return (
    (resource === "book"
      ? snapshot.books.find((b) => b.id === change.id)?.version
      : resource === "shelf"
        ? snapshot.shelves.find((s) => s.id === change.id)?.version
        : resource === "activity"
          ? snapshot.activities.find((a) => a.id === change.id)?.version
          : snapshot.queue.version) ?? null
  );
}
export function applyLibraryChange(
  snapshot: ReadingLibrary,
  change: LibraryChange,
  userId: string,
  at: string,
): ReadingLibrary {
  const next = structuredClone(snapshot),
    book = next.books.find((b) => b.id === change.id);
  if (change.type === "book.create" && !book)
    next.books.push({
      id: change.id,
      user_id: userId,
      ...change.data,
      hidden: false,
      position: next.books.length,
      version: 0,
      legacy_source_id: null,
      legacy_done: false,
      legacy_highlighted: false,
    });
  else if (change.type === "book.update" && book) Object.assign(book, change.data);
  else if (change.type === "book.delete") {
    next.books = next.books.filter((b) => b.id !== change.id);
    next.activities = next.activities.filter((a) => a.id !== change.id);
    next.queue.book_ids = next.queue.book_ids.filter((id) => id !== change.id);
  } else if (change.type === "shelf.create" && !next.shelves.some((s) => s.id === change.id))
    next.shelves.push({ id: change.id, user_id: userId, ...change.data, version: 0, shared: false });
  else if (change.type === "shelf.update") {
    const shelf = next.shelves.find((s) => s.id === change.id);
    if (shelf) Object.assign(shelf, change.data);
  } else if (change.type === "shelf.delete") {
    next.shelves = next.shelves.filter((s) => s.id !== change.id);
    next.books.forEach((b) => {
      b.shelf_ids = b.shelf_ids.filter((id) => id !== change.id);
    });
  } else if (change.type === "queue.set") next.queue.book_ids = [...new Set(change.data.book_ids)];
  else if (change.type.startsWith("activity.")) {
    let activity = next.activities.find((a) => a.id === change.id);
    if (!activity) {
      activity = { id: change.id, version: 0, tracks: [] };
      next.activities.push(activity);
    }
    let track = currentLibraryTrack(activity);
    if (change.type === "activity.start") {
      if (track && track.status !== "finished") track.status = "reading";
      else {
        track = {
          id: change.data.track_id,
          status: "reading",
          progress_page: null,
          progress_percent: null,
          started_at: at,
          finished_at: null,
          created_at: at,
          updated_at: at,
          days: [],
        };
        activity.tracks.unshift(track);
      }
    } else if (track) {
      if (change.type === "activity.finish") {
        track.status = "finished";
        track.finished_at = at;
      }
      if (change.type === "activity.update" || change.type === "activity.today") {
        if (change.data.page !== undefined) track.progress_page = change.data.page;
        if (change.data.percent !== undefined) track.progress_percent = change.data.percent;
        if (change.type === "activity.update" && change.data.status) track.status = change.data.status;
        if (change.type === "activity.today") {
          const day = track.days.find((d) => d.local_date === change.data.local_date);
          if (day) Object.assign(day, { page: track.progress_page, percent: track.progress_percent, updated_at: at });
          else
            track.days.push({
              local_date: change.data.local_date,
              page: track.progress_page,
              percent: track.progress_percent,
              created_at: at,
              updated_at: at,
            });
        }
      }
      track.updated_at = at;
    }
  }
  return next;
}
