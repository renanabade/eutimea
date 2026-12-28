// shared/types.ts: data shapes shared between worker and client. They mirror migrations/0001_init.sql. FUNCTIONAL
// and NEUTRAL names (no Dark Souls theme).

import type { OccurrenceGranularity } from "./occurrence";
import type { DateFormat, HourCycle } from "./region";

export type Locale = "pt" | "en" | "es" | "fr" | "it" | "de";
export type ColorMode = "light" | "dark" | "auto";
export type Plan = "free" | "contributor" | "paid";

/** sources.type: each one is an engine that preserves a proven behavior (ARCHITECTURE §5). */
export type SourceType =
  | "list"
  | "tasks"
  | "rhythm"
  | "cycle"
  | "planner"
  | "timetable"
  | "reading_list"
  | "calendar"
  | "picker"
  | "note"
  | "workout"
  | "shopping";

export interface User {
  id: string;
  display_name: string | null;
  avatar?: string | null;
  /**
   * e-mail of the 'password' identity: primary identity in the UI (Settings → Account). NEVER exposed between
   * members of a shared source (only display_name applies there).
   */
  email: string | null;
  /** email confirmation (double opt-in). false = pending: Settings offers to resend. */
  email_verified: boolean;
  /** false on an account created only with Google; avoids offering actions that ask for a nonexistent password. */
  has_password: boolean;
  locale: Locale;
  region: string | null;
  /** Premium pricing country (#67); null until the first /me. */
  price_country?: string | null;
  time_zone?: string | null;
  week_start: number | null;
  hour_cycle: HourCycle;
  date_format: DateFormat;
  theme: string;
  color_mode: ColorMode;
  plan: Plan;
  /** Operational role; mod never appears in the common navigation. */
  role: "user" | "mod";
  is_demo: boolean;
  /** ACTIVE routine (routine profiles). null = implicit "Routine 1" (sees what is NULL + the global). */
  active_scenario_id: string | null;
  /** DISPLAY currency of prices (ISO-4217, AJ1). null = legacy 'BRL'. Only the mask; the data is a pure number. */
  currency: string | null;
  /**
   * Themes UNLOCKED by this account (N23, theme rescue). The future paywall reads from here to know what the person
   * can already use: whoever adopted a theme before charging keeps it forever.
   */
  theme_claims: string[];
  /**
   * When the account was born (server ISO). Whoever decides "this person is new" asks HERE, never infers it from
   * having content: arriving with sources (invitation, adopted routine) is not having been through here.
   */
  created_at: string;
  /**
   * When the account completed (or skipped) onboarding. null = new account, still without it. Lives on the account:
   * a new browser never repeats the introduction for someone who already went through it.
   */
  onboarded_at: string | null;
  /** First-visit tips already dismissed on this account (stable keys, e.g. "today"). */
  hints_seen: string[];
  /** Our own functional metrics, enumerated and without personal content. */
  product_metrics_enabled: boolean;
  rhythm_progress_hidden: boolean;
  rhythm_celebrations_hidden: boolean;
  /** Do not show streak, level or the day to friends. */
  friends_hidden: boolean;
  /** Do not receive a friend's nudge by web push. */
  nudge_push_off: boolean;
}

/** A ROUTINE (routine profile): "Home", "Travel". Switching the active routine switches the lens of Today. */
export interface Scenario {
  id: string;
  user_id: string;
  name: string; // user data, never i18n
  position: number;
}

/**
 * Types GLOBAL to routines (never stamped with scenario_id → they appear in every routine): calendar/note by
 * decision (absolute dates / writing is not a routine). SHARED sources are also global (separate rule, via
 * source_members). The other types switch with the routine.
 */
export const GLOBAL_SCENARIO_TYPES: SourceType[] = ["calendar", "note", "timetable"];

export interface Category {
  id: string;
  user_id: string;
  parent_id: string | null; // null = top level; set = "folder"
  name: string; // user data, never i18n
  icon: string | null;
  color: string | null;
  position: number;
  hidden: boolean;
}

/** "Writing": node of the folder→page tree (migrations/0004). folder groups; page has `body`. */
export interface NotePage {
  id: string;
  user_id: string; // for a branch SHARED with me, it is the OWNER (not me)
  parent_id: string | null; // null = workspace root
  kind: "folder" | "page";
  title: string; // user data, never i18n
  body: string; // page text; empty on a folder
  position: number;
  updated_at: string;
  /**
   * present only on a SHARED node (migrations/0012): 'owner' = mine, with guests; 'member' = from another account,
   * I am a guest (I edit content, not the owner's structure).
   */
  shared_role?: "owner" | "member";
  /**
   * true on the NODE that was directly shared with me (the root of the branch I see): the client shows it under
   * "Compartilhado"; descendants come along, without the flag.
   */
  shared_root?: boolean;
  /**
   * true on a page that I created inside another account's branch (migrations/0042). The row belongs to the owner
   * (user_id is theirs), but I wrote it, and that is what lets me delete it. Appears only together with
   * shared_role='member'.
   */
  shared_mine?: boolean;
  /**
   * Encryption at rest (migrations/0019, CHECKLIST_CIFRA): fields PARALLEL to the plaintext: the worker only stores
   * and returns them, never decrypts. `enc` is the flag that rules the reader (never guess from content): true →
   * decrypt title_enc/body_enc; false → use title/body directly. Optional because the worker always sends the three
   * together, but nothing on the client should BREAK if they are missing (e.g. a test fixture that does not know
   * them).
   */
  title_enc?: string | null;
  body_enc?: string | null;
  enc?: boolean;
}

/** Member of a shared Notebook node (route GET /writing/:id/members). */
export interface NotePageMember {
  user_id: string;
  name: string | null; // display_name, NEVER email (privacy between members)
  role: "owner" | "editor";
  me: boolean;
}

/** deserialized config_json. occurrence_granularity is the load-bearing field (CONTRACTS §3). */
export interface SourceConfig {
  occurrence_granularity?: OccurrenceGranularity;
  slots_per_day?: number;
  [k: string]: unknown;
}

/**
 * Types that can be shared between accounts. The access layer is generic (sourceAccess/source_members, §9-tested):
 * the member sees and checks (completion) and edits items; the flags (reading "relendo", workout load) are also
 * common state via sourceAccess (0010). Only the owner reconfigures the source. All PER-ITEM types are in; missing
 * are calendar (the calendar has its own table, scope to be rewritten) and note (Notebook, needs source_id), for
 * later waves.
 */
export const SHAREABLE_TYPES: SourceType[] = [
  "list",
  "shopping",
  "cycle",
  "planner",
  "timetable",
  "reading_list",
  "workout",
  "calendar",
  "tasks",
  "note",
];
// `note` (the single-page Notebook source) keeps its body in source_items → already goes through sourceAccess.
// (/writing, table note_pages, is ANOTHER resource: not even a source, not part of this.) OUT by product decision:
// `rhythm` and `picker` are PERSONAL singletons woven into Today (the rhythm is the skeleton of the day; the picker
// is the NOW pool), and sharing them would put two rhythms/pools on Today.

export interface Source {
  archived_at?: string | null;
  id: string;
  user_id: string;
  type: SourceType;
  title: string; // user data, never i18n
  icon: string | null;
  color: string | null;
  config: SourceConfig;
  position: number;
  hidden: boolean;
  category_ids: string[]; // via source_categories (M:N)
  /** The Routine the source belongs to (routine profiles). null = implicit "Routine 1" (the base). */
  scenario_id: string | null;
  /**
   * present only when the source has sharing: 'owner' = mine and shared; 'member' = from another account, I am a
   * guest (category_ids comes empty for me).
   */
  shared_role?: "owner" | "member";
  /** who shared with me (display_name, never email), only with shared_role='member'. */
  owner_name?: string | null;
  /** MY preference (0013): true = this source does NOT mirror on my Today. Absent = mirrors. */
  hide_today?: boolean;
}

/** Member of a shared source (route GET /sources/:id/members). */
export interface SourceMember {
  user_id: string;
  name: string | null; // display_name, NEVER email (privacy between members)
  role: "owner" | "editor";
  me: boolean;
}

export interface SourceItem {
  id: string;
  source_id: string;
  user_id: string; // the source OWNER (denormalized for scope/limits)
  kind: string | null;
  title: string; // user data, never i18n
  payload: Record<string, unknown>;
  position: number;
  hidden: boolean;
  /**
   * who created the item; null = the owner. In a shared source, an item made by a member stores the member's id
   * here (authorship); user_id remains the owner.
   */
  created_by?: string | null;
  /** Optional assignee in a shared source. Absence does not imply the owner. */
  assignee_id?: string | null;
}

/** Beta tester suggestion (migrations/0006). `text` is user DATA: verbatim, never i18n. */
export interface Suggestion {
  id: string;
  user_id: string;
  text: string;
  created_at: string;
}

/** A crossable slice that Today/NOW render. The key is the truth; there is no local "done". */
export interface CompletionItem {
  source_key: string; // shared/keys.ts
  source_id: string;
  title: string;
  done: boolean;
}

/** Master calendar event (row in agenda_events). Recurrence lives in recurrence (JSON). */
export interface AgendaEvent {
  id: string;
  user_id: string;
  source_id: string;
  series_id: string;
  title: string; // user data, verbatim
  location: string | null; // user data, verbatim, encrypted on the server when available
  task_source_id: string | null; // task list linked to the event; structural, never a parallel completion
  event_kind?: "event" | "birthday";
  birth_year?: number | null;
  assignee_id?: string | null;
  date: string; // 'YYYY-MM-DD' (series start / single date)
  start_time: string | null; // 'HH:MM'
  end_time: string | null;
  /** Absent = legacy wall time. Present = time anchored in this IANA time zone. */
  time_zone?: string | null;
  all_day: boolean;
  tone: string | null;
  recurrence: Record<string, unknown> | null;
  /**
   * Email reminder: lead time in days (0 = on the day). null = no reminder, the normal case. ONE per event, on
   * purpose: see shared/reminder.ts.
   */
  remind_days: 0 | 1 | 2 | null;
}

/** An occurrence expanded in memory (CONTRACTS §7): what calendar/Today render. */
export interface AgendaOccurrence {
  event_id: string;
  series_id: string;
  source_id: string;
  date: string; // 'YYYY-MM-DD'
  /** Day the rule generated, when the occurrence was moved to `date`. The exception lives on it. */
  original_date?: string;
  title: string;
  location: string | null;
  task_source_id: string | null;
  event_kind?: "event" | "birthday";
  birth_year?: number | null;
  assignee_id?: string | null;
  start_time: string | null;
  end_time: string | null;
  time_zone: string | null;
  /** Projection in the reader's time zone; keys and editing remain on the original fields. */
  viewer_date?: string;
  viewer_start_time?: string | null;
  viewer_end_time?: string | null;
  all_day: boolean;
  tone: string | null;
  modified: boolean; // true if a 'modify' exception applies to this day
  source_key: string; // completion key of the occurrence
  recurrence: Record<string, unknown> | null; // master rule (for the dialog to edit the series)
  /** MASTER reminder (for the dialog): it is a property of the series, like recurrence. */
  remind_days: 0 | 1 | 2 | null;
}
