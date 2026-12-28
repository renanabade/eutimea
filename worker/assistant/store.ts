import type { Env } from "../env";
import type { AssistantRun } from "../../shared/assistant";
import { encryptField, getOrCreateDek, ContentCryptoUnavailableError } from "../lib/contentCrypto";
import { decryptRowsForExport } from "../lib/exportCrypto";
import type { PromptDocument } from "./promptFile";

export type Message = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: unknown[];
  tool_call_id?: string;
  name?: string;
};
export type Checkpoint = Omit<
  AssistantRun,
  "id" | "conversation_id" | "revision" | "status" | "updated_at" | "effects"
> & {
  /** The resource is kept for verification; publicRun sends only the receipt. */
  effects: (AssistantRun["effects"][number] & { resource: unknown })[];
  messages: Message[];
  discovered: string[];
  authorization: "auto" | "analyze" | "organize";
  requested_authorization?: "auto" | "analyze" | "organize";
  authorization_evidence?: string;
  /** An answer may supply missing details for an already authorized goal. */
  prior_authorization?: "organize";
  continuation_goal?: string;
  /** A corrected user turn must reconcile pending steps before another write. */
  plan_revision_required?: boolean;
  /** Superseded steps retain their IDs without being presented as completed work. */
  superseded_steps?: { id: string; description: string; status: "pending" | "blocked"; revision: number }[];
  /** Batch operations already attempted, and the one being applied right now, for safe recovery. */
  batch_attempted?: string[];
  batch_inflight?: string;
  /** Set once the quick acknowledgement was attempted (empty when there was nothing to say). */
  ack_done?: boolean;
  /** The model was already asked once to account for plan steps it left unmarked. */
  finish_reminded?: boolean;
  /** The model was told once to record the revised plan before asking for approval. */
  question_plan_reminded?: boolean;
  /** The model was told once that none of this turn's writes were applied. */
  unapplied_reminded?: boolean;
  authorization_turn?: string;
  turns?: { id: string; role: "user" | "assistant"; content: string }[];
  pending_prompt?: { id: string; question: string; proposal: string; revision: number };
  response_context?: {
    prompt_id: string;
    question: string;
    proposal: string;
    prompt_revision: number;
    answer_id: string;
  };
  continuations?: { message_id: string; input_hash: string; accepted_revision: number }[];
  locale: string;
  timezone: string;
  /** Current Today evidence, refreshed for a new turn, local day, or applied effect. */
  routine_context?: {
    turn_id: string;
    date: string;
    effects: number;
    snapshot: unknown;
    map?: unknown;
    name?: string | null;
  };
  /** Links the person wrote earlier in this conversation, before this run. */
  conversation_urls?: string[];
  provider_retries?: number;
  rounds: number;
  documents?: PromptDocument[];
  document_hash?: string;
  verified_effects?: string[];
  confirmed_effects?: string[];
  awaiting?: { name: string; args: unknown; id: string };
  /** When the person names a single existing Studies source, this request's Studies writes go to it. */
  destination_source_id?: string;
  /** The person's turn in which the target has already been read. */
  destination_turn?: string;
  /** After an overflow of the full model, the following rounds use the fast one until this instant. */
  deep_disabled_until?: string;
  /** New items created in this turn without the card (the fourth asks for it). */
  direct_creations?: number;
  /** Exact inverses of this turn's direct creations, for Undo. */
  undo_ops?: { name: string; args: unknown }[];
  /** How many of them Undo removed. */
  undone?: number;
  /** What this turn's writes really used; the answer may cite only these dates. */
  turn_receipt?: { title?: string; dates: string[] }[];
  receipt_reminded?: boolean;
  /** A confirmed write that is not replayable, marked before it runs, so a crash pauses for review. */
  awaiting_inflight?: string;
};
export type RunRow = {
  id: string;
  user_id: string;
  conversation_id: string;
  request_id: string;
  status: AssistantRun["status"];
  revision: number;
  generation: number;
  checkpoint: string;
  updated_at: string;
};

export async function privateFields(
  env: Env,
  userId: string,
  table: string,
  id: string,
  field: string,
  value: unknown,
) {
  const dek = await getOrCreateDek(env.DB, env, userId);
  if (!dek && env.APP_ENV !== "test") throw new ContentCryptoUnavailableError();
  const text = JSON.stringify(value);
  return {
    plain: dek ? "{}" : text,
    encrypted: dek ? await encryptField(text, dek, table, id, field) : null,
    enc: dek ? 1 : 0,
  };
}
export async function loadRun(
  env: Env,
  userId: string,
  id: string,
): Promise<{ row: RunRow; checkpoint: Checkpoint } | null> {
  const raw = await env.DB.prepare("SELECT * FROM assistant_runs WHERE id=?1 AND user_id=?2").bind(id, userId).first();
  if (!raw) return null;
  const [row] = await decryptRowsForExport(env.DB, env, userId, "assistant_runs", [raw]);
  return { row: row as RunRow, checkpoint: JSON.parse(String(row!.checkpoint)) as Checkpoint };
}
/** What the card lists: the visible names in the pending operations, never ids. */
function confirmationItems(awaiting: { name: string; args: unknown }): string[] {
  const record = (value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const list = (value: unknown) => (Array.isArray(value) ? value : []);
  const ops =
    awaiting.name === "batch"
      ? list(record(awaiting.args).operations).map((op) => record(op).arguments)
      : [awaiting.args];
  const labels: string[] = [];
  const label = (value: unknown) => {
    const item = record(value),
      data = record(item.data);
    const text = [item.title, item.name, data.title, data.name, item.party].find(
      (x) => typeof x === "string" && x.trim(),
    );
    if (typeof text === "string") labels.push(text.trim().slice(0, 120));
  };
  for (const args of ops) {
    const nested = [...list(record(args).items), ...list(record(args).slots)];
    if (nested.length) nested.forEach(label);
    else label(args);
  }
  return labels.slice(0, 30);
}
/**
 * If nothing has been written for longer than this, the execution is probably stuck in a Workflow step: the screen
 * offers to retry or interrupt instead of an endless "Entendendo o pedido…".
 */
export const RUN_STALL_NOTICE_MS = 90_000;
const isStalled = (row: RunRow, now: number) =>
  (row.status === "queued" || row.status === "running") && now - Date.parse(row.updated_at) > RUN_STALL_NOTICE_MS;
export function publicRun(row: RunRow, checkpoint: Checkpoint, now = Date.now()): AssistantRun {
  const { objective, steps, pending, message, evidence, effects, pause_reason, turns, ack, progress } = checkpoint;
  return {
    id: row.id,
    conversation_id: row.conversation_id,
    revision: row.revision,
    status: row.status,
    updated_at: row.updated_at,
    objective,
    steps,
    pending,
    message,
    evidence,
    effects: effects.map(({ id, capability, origin }) => ({ id, capability, origin })),
    authorization: checkpoint.authorization,
    ...(turns ? { turns } : {}),
    ...(pause_reason ? { pause_reason } : {}),
    ...(ack ? { ack } : {}),
    ...(progress && row.status === "running" ? { progress } : {}),
    ...(isStalled(row, now) ? { stalled: true } : {}),
    // A confirmation card is valid only while the execution is waiting for it; once interrupted, it creates
    // nothing.
    ...(row.status === "waiting" && pause_reason === "confirmation_required" && checkpoint.awaiting
      ? {
          confirmation: {
            effect_id: checkpoint.awaiting.id,
            capability: checkpoint.awaiting.name,
            ...(checkpoint.awaiting.name === "batch"
              ? { operations: (checkpoint.awaiting.args as { operations: unknown[] }).operations.length }
              : {}),
            ...(confirmationItems(checkpoint.awaiting).length ? { items: confirmationItems(checkpoint.awaiting) } : {}),
          },
        }
      : {}),
    // Undo stays offered until the person sends something new or uses it.
    ...(checkpoint.undo_ops?.length && !["queued", "running"].includes(row.status)
      ? { undo: checkpoint.undo_ops.length }
      : {}),
    ...(checkpoint.undone ? { undone: checkpoint.undone } : {}),
  };
}
/**
 * Watchdog: a queued or running execution that has written nothing for this long is stuck (Workflow lost, Worker
 * recycled). Without this the conversation stayed "busy" forever. Only the routes the person queries call it; the
 * execution never ends itself from here. Ten minutes cover the longest legitimate wait without writing (provider
 * and Workflow retries).
 */
export const RUN_STALL_MS = 10 * 60_000;
export async function failIfStalled(env: Env, run: { row: RunRow; checkpoint: Checkpoint }, now = Date.now()) {
  if (run.row.status !== "queued" && run.row.status !== "running") return run;
  if (now - Date.parse(run.row.updated_at) < RUN_STALL_MS) return run;
  try {
    await saveRun(env, run.row, run.checkpoint, "failed");
  } catch {
    return (await loadRun(env, run.row.user_id, run.row.id)) ?? run;
  } // another invocation wrote first: theirs stands
  return run;
}
/** Compare-and-swap prevents a cancelled/resumed run being overwritten by an old invocation. */
export async function saveRun(env: Env, row: RunRow, checkpoint: Checkpoint, status: AssistantRun["status"]) {
  // The extracted prompt context is needed for retries/resume, never for the finished archive.
  if (["completed", "cancelled", "failed"].includes(status)) {
    delete checkpoint.documents;
    delete checkpoint.routine_context;
    checkpoint.messages = [];
  }
  const value = await privateFields(env, row.user_id, "assistant_runs", row.id, "checkpoint", checkpoint);
  const date = new Date().toISOString();
  const generation = row.generation + (status === "queued" && row.status !== "queued" ? 1 : 0);
  const result = await env.DB.prepare(
    "UPDATE assistant_runs SET checkpoint=?1,checkpoint_enc=?2,enc=?3,status=?4,revision=revision+1,generation=?9,updated_at=?5 WHERE id=?6 AND user_id=?7 AND revision=?8",
  )
    .bind(value.plain, value.encrypted, value.enc, status, date, row.id, row.user_id, row.revision, generation)
    .run();
  if (result.meta.changes !== 1) throw new Error("assistant_run_conflict");
  // Only the reason code: the conversation text never goes to the log.
  if ((status === "paused" || status === "waiting") && row.status !== status)
    console.info("assistant_run_paused", { status, pause_reason: checkpoint.pause_reason ?? null });
  row.generation = generation;
  row.revision++;
  row.status = status;
  row.updated_at = date;
}
