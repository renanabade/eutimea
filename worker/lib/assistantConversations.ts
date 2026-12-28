import { failIfStalled, loadRun } from "../assistant/store";
import { Hono, type Context } from "hono";
import { removeAssistantFiles } from "../assistant/privacy";
import { z } from "zod";
import { zValidator } from "./validator";
import type { AppBindings, Env } from "../env";
import type { AssistantChatInput } from "../../shared/schemas";
import { decryptRowsForExport } from "./exportCrypto";
import { encryptField, getOrCreateDek } from "./contentCrypto";
import {
  AssistantCancelledError,
  AssistantRuntimeError,
  classifyAssistantScope,
  runAssistant,
  signAssistantHistory,
  verifyAssistantHistory,
} from "./assistant";
import {
  assistantAccessStatus,
  assistantConversationAccess,
  assistantQuotaExceeded,
  assistantTrialLimit,
  prepareAssistantFreeConversation,
} from "./billing";

type Row = Record<string, unknown>;
type Message = Row & {
  id: string;
  conversation_id: string;
  request_id: string;
  role: "user" | "assistant";
  content: string;
  result_json: string;
  state: string;
  position: number;
};
const conversations = "assistant_conversations";
const messages = "assistant_messages";
const now = () => new Date().toISOString();
const pageSchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(30),
  cursor: z.string().max(300).optional(),
});

async function fields(env: Env, userId: string, table: string, id: string, values: Record<string, string>) {
  const dek = await getOrCreateDek(env.DB, env, userId);
  const result: Record<string, string | number | null> = { enc: dek ? 1 : 0 };
  for (const [key, value] of Object.entries(values)) {
    result[key] = dek ? (key === "result_json" ? "{}" : "") : value;
    result[`${key}_enc`] = dek ? await encryptField(value, dek, table, id, key) : null;
  }
  return result;
}
export async function prepareConversationActivity(
  env: Env,
  userId: string,
  conversationId: string,
  message: string,
  date: string,
) {
  const title = await fields(env, userId, conversations, conversationId, {
    title: message.replace(/\s+/g, " ").slice(0, 80),
  });
  return env.DB.prepare(
    "UPDATE assistant_conversations SET title=CASE WHEN titled=0 THEN ?3 ELSE title END,title_enc=CASE WHEN titled=0 THEN ?4 ELSE title_enc END,enc=CASE WHEN titled=0 THEN ?5 ELSE enc END,titled=1,updated_at=?6 WHERE user_id=?1 AND id=?2",
  ).bind(userId, conversationId, title.title, title.title_enc, title.enc, date);
}
async function decode<T extends Row>(env: Env, userId: string, table: string, rows: Row[]): Promise<T[]> {
  const decoded = await decryptRowsForExport(env.DB, env, userId, table, rows);
  return decoded.map(
    (row) =>
      Object.fromEntries(
        Object.entries(row).filter(([key]) => !key.endsWith("_enc") && key !== "enc" && key !== "user_id"),
      ) as T,
  );
}
async function owned(env: Env, userId: string, id: string) {
  return env.DB.prepare("SELECT * FROM assistant_conversations WHERE user_id=?1 AND id=?2")
    .bind(userId, id)
    .first<Row>();
}
async function expireAbandoned(env: Env, userId: string, id: string) {
  const deadline = new Date(Date.now() - 300_000).toISOString();
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE assistant_messages SET state='interrupted',updated_at=?3 WHERE user_id=?1 AND conversation_id=?2 AND state='pending' AND updated_at<?4",
    ).bind(userId, id, now(), deadline),
  ]);
}
async function requestMessages(env: Env, userId: string, requestId: string) {
  const rows = await env.DB.prepare(
    "SELECT * FROM assistant_messages WHERE user_id=?1 AND request_id=?2 ORDER BY position",
  )
    .bind(userId, requestId)
    .all<Row>();
  return decode<Message>(env, userId, messages, rows.results);
}
function publicMessage(row: Message) {
  const result = JSON.parse(row.result_json) as Row;
  return {
    id: row.id,
    request_id: row.request_id,
    role: row.role,
    content: row.content,
    state: row.state,
    position: row.position,
    created_at: row.created_at,
    result,
  };
}
export const assistantConversationRoutes = new Hono<AppBindings>();
assistantConversationRoutes.get("/", zValidator("query", pageSchema), async (c) => {
  const { limit, cursor } = c.req.valid("query");
  let stamp = "";
  let id = "";
  if (cursor) {
    try {
      [stamp, id] = JSON.parse(atob(cursor)) as [string, string];
    } catch {
      return c.json({ error: "invalid_cursor" }, 400);
    }
    if (typeof stamp !== "string" || typeof id !== "string") return c.json({ error: "invalid_cursor" }, 400);
  }
  const rows = await c.env.DB.prepare(
    "SELECT * FROM assistant_conversations WHERE user_id=?1 AND (?2='' OR updated_at<?2 OR (updated_at=?2 AND id<?3)) ORDER BY updated_at DESC,id DESC LIMIT ?4",
  )
    .bind(c.var.userId, stamp, id, limit + 1)
    .all<Row>();
  const page = rows.results.slice(0, limit);
  const last = page.at(-1);
  return c.json({
    conversations: await decode(c.env, c.var.userId, conversations, page),
    next_cursor: rows.results.length > limit && last ? btoa(JSON.stringify([last.updated_at, last.id])) : null,
  });
});
assistantConversationRoutes.post("/", async (c) => {
  const userId = c.var.userId;
  const limit = assistantTrialLimit(c.env);
  const access = await assistantAccessStatus(c.env.DB, userId, limit);
  if (!access.access) return c.json(assistantQuotaExceeded(access.quota!.reset_at), 402);
  const id = crypto.randomUUID();
  const date = now();
  const value = await fields(c.env, userId, conversations, id, { title: "" });
  // On Free, a new conversation already counts against the month's quota, in the same write.
  await c.env.DB.batch([
    c.env.DB.prepare(
      "INSERT INTO assistant_conversations(id,user_id,title,title_enc,enc,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?6)",
    ).bind(id, userId, value.title, value.title_enc, value.enc, date),
    ...(access.entitlement ? [] : [prepareAssistantFreeConversation(c.env.DB, userId, id, limit)]),
  ]);
  if (!access.entitlement && !(await assistantConversationAccess(c.env, userId, id)).allowed) {
    // Another request took the last slot between the query and the write.
    await c.env.DB.prepare("DELETE FROM assistant_conversations WHERE user_id=?1 AND id=?2").bind(userId, id).run();
    return c.json(assistantQuotaExceeded(access.quota!.reset_at), 402);
  }
  return c.json({ conversation: { id, title: "", created_at: date, updated_at: date } }, 201);
});
assistantConversationRoutes.get(
  "/:id",
  zValidator(
    "query",
    z.object({
      before: z.coerce.number().int().positive().optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50),
    }),
  ),
  async (c) => {
    const row = await owned(c.env, c.var.userId, c.req.param("id"));
    if (!row) return c.json({ error: "not_found" }, 404);
    // A lost instance never leaves a conversation stuck forever. Does not repeat tools.
    await expireAbandoned(c.env, c.var.userId, c.req.param("id"));
    const { before, limit } = c.req.valid("query");
    const result = await c.env.DB.prepare(
      "SELECT * FROM assistant_messages WHERE user_id=?1 AND conversation_id=?2 AND position<?3 ORDER BY position DESC LIMIT ?4",
    )
      .bind(c.var.userId, row.id, before ?? Number.MAX_SAFE_INTEGER, limit + 1)
      .all<Row>();
    const page = (await decode<Message>(c.env, c.var.userId, messages, result.results.slice(0, limit))).reverse();
    return c.json({
      conversation: (await decode(c.env, c.var.userId, conversations, [row]))[0],
      messages: page.map(publicMessage),
      next_before: result.results.length > limit ? page[0]?.position : null,
    });
  },
);
assistantConversationRoutes.patch(
  "/:id",
  zValidator("json", z.object({ title: z.string().trim().min(1).max(120) })),
  async (c) => {
    const id = c.req.param("id");
    if (!(await owned(c.env, c.var.userId, id))) return c.json({ error: "not_found" }, 404);
    const access = await assistantAccessStatus(c.env.DB, c.var.userId, assistantTrialLimit(c.env));
    if (!access.access && !access.quota?.conversations.includes(id))
      return c.json(assistantQuotaExceeded(access.quota!.reset_at), 402);
    const { title } = c.req.valid("json");
    const value = await fields(c.env, c.var.userId, conversations, id, { title });
    await c.env.DB.prepare(
      "UPDATE assistant_conversations SET title=?3,title_enc=?4,enc=?5,titled=1 WHERE user_id=?1 AND id=?2",
    )
      .bind(c.var.userId, id, value.title, value.title_enc, value.enc)
      .run();
    return c.json({
      conversation: (await decode(c.env, c.var.userId, conversations, [(await owned(c.env, c.var.userId, id))!]))[0],
    });
  },
);
assistantConversationRoutes.delete("/:id", async (c) => {
  if (!(await owned(c.env, c.var.userId, c.req.param("id")))) return c.json({ error: "not_found" }, 404);
  const pending = await c.env.DB.prepare(
    "SELECT id FROM assistant_messages WHERE user_id=?1 AND conversation_id=?2 AND state='pending'",
  )
    .bind(c.var.userId, c.req.param("id"))
    .first();
  if (pending) return c.json({ error: "conversation_busy" }, 409);
  const active = await c.env.DB.prepare(
    "SELECT id FROM assistant_runs WHERE user_id=?1 AND conversation_id=?2 AND status IN ('queued','running')",
  )
    .bind(c.var.userId, c.req.param("id"))
    .all<{ id: string }>();
  for (const { id } of active.results) {
    const run = await loadRun(c.env, c.var.userId, id);
    if (run && ["queued", "running"].includes((await failIfStalled(c.env, run)).row.status))
      return c.json({ error: "conversation_busy" }, 409);
  }
  await removeAssistantFiles(c.env, c.var.userId, c.req.param("id"));
  await c.env.DB.prepare("DELETE FROM assistant_conversations WHERE user_id=?1 AND id=?2")
    .bind(c.var.userId, c.req.param("id"))
    .run();
  return c.body(null, 204);
});
assistantConversationRoutes.post("/:id/requests/:requestId/stop", async (c) => {
  const changed = await c.env.DB.prepare(
    "UPDATE assistant_messages SET cancel_requested=1 WHERE user_id=?1 AND conversation_id=?2 AND request_id=?3 AND role='assistant'",
  )
    .bind(c.var.userId, c.req.param("id"), c.req.param("requestId"))
    .run();
  return changed.meta.changes ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});

export async function persistentAssistantChat(
  c: Context<AppBindings>,
  input: AssistantChatInput,
  streaming: boolean,
): Promise<Response> {
  const userId = c.var.userId;
  const conversationId = input.conversation_id!;
  if (!(await owned(c.env, userId, conversationId))) return c.json({ error: "not_found" }, 404);
  await expireAbandoned(c.env, userId, conversationId);
  const existing = await requestMessages(c.env, userId, input.request_id);
  const replay = (rows: Message[]) => {
    if (rows[0]?.conversation_id !== conversationId || rows[0]?.content !== input.message)
      return c.json({ error: "assistant_request_conflict" }, 409);
    const answer = rows.find((row) => row.role === "assistant");
    if (answer?.state === "completed") {
      const result = JSON.parse(answer.result_json);
      return streaming
        ? new Response(`event: result\ndata: ${JSON.stringify(result)}\n\n`, {
            headers: { "content-type": "text/event-stream" },
          })
        : c.json(result);
    }
    return c.json(
      {
        state: answer?.state ?? "interrupted",
        conversation_id: conversationId,
        request_id: input.request_id,
        message: answer ? publicMessage(answer) : null,
      },
      answer?.state === "pending" ? 202 : 200,
    );
  };
  if (existing.length) return replay(existing);
  const access = await assistantConversationAccess(c.env, userId, conversationId);
  if (!access.allowed) return c.json(assistantQuotaExceeded(access.reset_at), 402);
  // AAD authenticates the user's messages; replies also need the existing signature.
  const prior = await c.env.DB.prepare(
    "SELECT * FROM assistant_messages WHERE user_id=?1 AND conversation_id=?2 AND state='completed' ORDER BY position DESC LIMIT 16",
  )
    .bind(userId, conversationId)
    .all<Row>();
  const verified: AssistantChatInput["history"] = [];
  for (const row of (await decode<Message>(c.env, userId, messages, prior.results)).reverse()) {
    const signature = (JSON.parse(row.result_json) as { history_signature?: string }).history_signature;
    const turn = { role: row.role, content: row.content, ...(signature ? { signature } : {}) };
    if (row.role === "user" || (await verifyAssistantHistory(c.env, userId, [turn]))) verified.push(turn);
  }
  const runtimeInput = { ...input, history: verified.slice(-8) };
  const userMessageId = crypto.randomUUID();
  const answerId = crypto.randomUUID();
  const date = now();
  const userFields = await fields(c.env, userId, messages, userMessageId, {
    content: input.message,
    result_json: "{}",
  });
  const activity = await prepareConversationActivity(c.env, userId, conversationId, input.message, date);
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        "INSERT INTO assistant_messages(id,user_id,conversation_id,request_id,role,position,content,content_enc,result_json,result_json_enc,enc,state,created_at,updated_at) SELECT ?1,?2,?3,?4,'user',COALESCE(MAX(position),0)+1,?5,?6,?7,?8,?9,'completed',?10,?10 FROM assistant_messages WHERE user_id=?2 AND conversation_id=?3",
      ).bind(
        userMessageId,
        userId,
        conversationId,
        input.request_id,
        userFields.content,
        userFields.content_enc,
        userFields.result_json,
        userFields.result_json_enc,
        userFields.enc,
        date,
      ),
      c.env.DB.prepare(
        "INSERT INTO assistant_messages(id,user_id,conversation_id,request_id,role,position,state,created_at,updated_at) SELECT ?1,?2,?3,?4,'assistant',MAX(position)+1,'pending',?5,?5 FROM assistant_messages WHERE user_id=?2 AND conversation_id=?3",
      ).bind(answerId, userId, conversationId, input.request_id, date),
      activity,
    ]);
  } catch (error) {
    const raced = await requestMessages(c.env, userId, input.request_id);
    if (raced.length) return replay(raced);
    const busy = await c.env.DB.prepare(
      "SELECT id FROM assistant_messages WHERE user_id=?1 AND conversation_id=?2 AND state='pending'",
    )
      .bind(userId, conversationId)
      .first();
    if (busy) return c.json({ error: "conversation_busy" }, 409);
    throw error;
  }
  const scope = classifyAssistantScope(input.message, input.locale);
  const finish = async (state: string, content: string, result: Row) => {
    const value = await fields(c.env, userId, messages, answerId, { content, result_json: JSON.stringify(result) });
    await c.env.DB.batch([
      c.env.DB.prepare(
        "UPDATE assistant_messages SET content=?3,content_enc=?4,result_json=?5,result_json_enc=?6,enc=?7,state=?8,updated_at=?9 WHERE user_id=?1 AND id=?2 AND state='pending'",
      ).bind(
        userId,
        answerId,
        value.content,
        value.content_enc,
        value.result_json,
        value.result_json_enc,
        value.enc,
        state,
        now(),
      ),
      c.env.DB.prepare("UPDATE assistant_conversations SET updated_at=?3 WHERE user_id=?1 AND id=?2").bind(
        userId,
        conversationId,
        now(),
      ),
    ]);
  };
  const controller = new AbortController();
  const abort = () => controller.abort();
  c.req.raw.signal.addEventListener("abort", abort, { once: true });
  if (c.req.raw.signal.aborted) abort();
  const execute = async (send: (event: string, data: unknown) => void) => {
    let partial = "";
    const timer = setTimeout(abort, 120_000);
    const poll = setInterval(() => {
      void c.env.DB.prepare("SELECT cancel_requested FROM assistant_messages WHERE user_id=?1 AND id=?2")
        .bind(userId, answerId)
        .first<{ cancel_requested: number }>()
        .then((row) => {
          if (!row || row.cancel_requested) abort();
        })
        .catch(abort);
    }, 500);
    try {
      const result = scope.allowed
        ? await runAssistant(c.env, userId, runtimeInput, {
            signal: controller.signal,
            onProgress: (phase) => send("phase", { phase }),
            onDelta: (text) => {
              partial += text;
              send("delta", { text });
            },
          })
        : {
            message: scope.reply,
            tool_calls: 0,
            history_signature: await signAssistantHistory(c.env, userId, scope.reply),
            mutation_confirmed: false,
          };
      const final = { ...result, conversation_id: conversationId, request_id: input.request_id, state: "completed" };
      await finish("completed", result.message, final);
      send("result", final);
      return c.json(final);
    } catch (error) {
      const interrupted = controller.signal.aborted || error instanceof AssistantCancelledError;
      const receipt =
        error instanceof AssistantCancelledError || error instanceof AssistantRuntimeError ? error.receipt : undefined;
      await finish(interrupted ? "interrupted" : "failed", partial, receipt ? { receipt } : {});
      send(
        interrupted ? "cancelled" : "error",
        interrupted ? { ...(receipt ? { receipt } : {}), state: "interrupted" } : { error: "assistant_unavailable" },
      );
      return c.json(
        {
          error: interrupted ? "assistant_cancelled" : "assistant_unavailable",
          state: interrupted ? "interrupted" : "failed",
        },
        503,
      );
    } finally {
      clearInterval(poll);
      clearTimeout(timer);
      c.req.raw.signal.removeEventListener("abort", abort);
    }
  };
  if (!streaming) return execute(() => {});
  return new Response(
    new ReadableStream<Uint8Array>({
      async start(stream) {
        let closed = false;
        const send = (event: string, data: unknown) => {
          if (!closed)
            try {
              stream.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
            } catch {
              closed = true;
              abort();
            }
        };
        const heartbeat = setInterval(() => send("heartbeat", {}), 10_000);
        const work = execute(send);
        // When the connection drops, the Worker still needs to finish writing the interrupted state.
        c.executionCtx.waitUntil(work);
        try {
          await work;
        } finally {
          clearInterval(heartbeat);
          if (!closed)
            try {
              stream.close();
            } catch {
              /* disconnected */
            }
        }
      },
      cancel() {
        abort();
      },
    }),
    { headers: { "content-type": "text/event-stream", "cache-control": "no-cache", "x-accel-buffering": "no" } },
  );
}
