import { Hono } from "hono";
import { assistantRunRoutes } from "../assistant/routes";
import { durableAssistantEnabled } from "../assistant/rollout";
import { z } from "zod";
import { zValidator } from "../lib/validator";
import { assistantChatSchema } from "../../shared/schemas";
import type { AppBindings } from "../env";
import { assistantConversationRoutes, persistentAssistantChat } from "../lib/assistantConversations";
import { assistantAccessStatus, assistantQuotaExceeded, assistantTrialLimit } from "../lib/billing";
import {
  AssistantCancelledError,
  AssistantRuntimeError,
  type AssistantProgress,
  type AssistantTelemetry,
  classifyAssistantScope,
  runAssistant,
  signAssistantHistory,
  verifyAssistantHistory,
} from "../lib/assistant";

export const assistantRoutes = new Hono<AppBindings>();
assistantRoutes.route("/", assistantRunRoutes);
assistantRoutes.route("/conversations", assistantConversationRoutes);

function sse(event: string, data: unknown): Uint8Array {
  return new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * Internal observability: only shape and numbers (requestId/model/timings/finishReason/usage), never the person's
 * message or what the routine stores (CONTRACTS §8). It is what replaces "assistant_request_failed unknown" with a
 * real reason in the Worker logs. The response the UI receives remains the same generic message as always.
 */
function logAssistantTelemetry(telemetry: AssistantTelemetry): void {
  console.log("assistant_telemetry", JSON.stringify(telemetry));
}

function recordAssistantError(telemetry: AssistantTelemetry, error: unknown): void {
  if (error instanceof AssistantRuntimeError) {
    telemetry.errorCode = error.code;
    telemetry.errorName = error.name;
  } else if (error instanceof AssistantCancelledError) {
    telemetry.errorCode = "CANCELLED";
    telemetry.errorName = error.name;
  } else telemetry.errorName = error instanceof Error ? error.name : "unknown";
}

assistantRoutes.get("/status", async (c) =>
  c.json({
    ...(await assistantAccessStatus(c.env.DB, c.var.userId, assistantTrialLimit(c.env))),
    durable: durableAssistantEnabled(c.env, c.var.userId),
  }),
);

assistantRoutes.get("/preferences", async (c) => {
  const row = await c.env.DB.prepare("SELECT background_web_enabled FROM assistant_preferences WHERE user_id=?1")
    .bind(c.var.userId)
    .first<{ background_web_enabled: number }>();
  return c.json({ background_web_enabled: row?.background_web_enabled !== 0 });
});

assistantRoutes.put(
  "/preferences",
  zValidator("json", z.object({ background_web_enabled: z.boolean() })),
  async (c) => {
    const { background_web_enabled } = c.req.valid("json");
    await c.env.DB.prepare(
      `INSERT INTO assistant_preferences (user_id, background_web_enabled, updated_at) VALUES (?1,?2,datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET background_web_enabled=excluded.background_web_enabled, updated_at=excluded.updated_at`,
    )
      .bind(c.var.userId, background_web_enabled ? 1 : 0)
      .run();
    return c.json({ background_web_enabled });
  },
);

assistantRoutes.post("/onboarding", async (c) => {
  await c.env.DB.prepare("INSERT OR IGNORE INTO assistant_onboarding (user_id) VALUES (?1)").bind(c.var.userId).run();
  return c.body(null, 204);
});

assistantRoutes.post("/chat", zValidator("json", assistantChatSchema), async (c) => {
  const input = c.req.valid("json");
  if (input.conversation_id) return persistentAssistantChat(c, input, false);
  if (!(await verifyAssistantHistory(c.env, c.var.userId, input.history)))
    return c.json({ error: "assistant_history_unverified" }, 400);
  // Without a conversation there is no quota to count: only subscribers use the standalone chat.
  const access = await assistantAccessStatus(c.env.DB, c.var.userId, assistantTrialLimit(c.env));
  if (!access.entitlement) return c.json(assistantQuotaExceeded(access.quota!.reset_at), 402);
  const scope = classifyAssistantScope(input.message, input.locale);
  if (!scope.allowed)
    return c.json({
      message: scope.reply,
      tool_calls: 0,
      history_signature: await signAssistantHistory(c.env, c.var.userId, scope.reply),
      mutation_confirmed: false,
    });
  const telemetry: AssistantTelemetry = { requestId: input.request_id };
  const started = Date.now();
  try {
    const result = await runAssistant(c.env, c.var.userId, input, { signal: c.req.raw.signal, telemetry });
    return c.json(result);
  } catch (err) {
    recordAssistantError(telemetry, err);
    return c.json({ error: "assistant_unavailable" }, 503);
  } finally {
    logAssistantTelemetry({ ...telemetry, totalMs: Date.now() - started } as AssistantTelemetry & { totalMs: number });
  }
});

assistantRoutes.post("/chat/stream", zValidator("json", assistantChatSchema), async (c) => {
  const input = c.req.valid("json");
  if (input.conversation_id) return persistentAssistantChat(c, input, true);
  if (!(await verifyAssistantHistory(c.env, c.var.userId, input.history)))
    return c.json({ error: "assistant_history_unverified" }, 400);
  // Without a conversation there is no quota to count: only subscribers use the standalone chat.
  const access = await assistantAccessStatus(c.env.DB, c.var.userId, assistantTrialLimit(c.env));
  if (!access.entitlement) return c.json(assistantQuotaExceeded(access.quota!.reset_at), 402);
  const scope = classifyAssistantScope(input.message, input.locale);
  if (!scope.allowed) {
    const signature = await signAssistantHistory(c.env, c.var.userId, scope.reply);
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(
            sse("result", {
              message: scope.reply,
              tool_calls: 0,
              history_signature: signature,
              mutation_confirmed: false,
            }),
          );
          controller.close();
        },
      }),
      { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } },
    );
  }

  const requestSignal = c.req.raw.signal;
  const telemetry: AssistantTelemetry = { requestId: input.request_id };
  const started = Date.now();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(sse(event, data));
        } catch {
          closed = true;
        }
      };
      const heartbeat = setInterval(() => send("heartbeat", {}), 10_000);
      const onProgress = (phase: AssistantProgress) => send("phase", { phase });
      // Tokens as the model generates them, not only after the whole response finishes: it is what takes the UI out
      // of the static "Pensando..." until the end (worker/lib/assistant.ts runModelStreamed).
      const onDelta = (text: string) => send("delta", { text });
      try {
        const result = await runAssistant(c.env, c.var.userId, input, {
          signal: requestSignal,
          onProgress,
          onDelta,
          telemetry,
        });
        send("result", result);
      } catch (error) {
        recordAssistantError(telemetry, error);
        // What was already written before the interruption travels along: stopping does not undo, and a silent
        // cancellation left the person not knowing whether something had been saved.
        if (error instanceof AssistantCancelledError)
          send("cancelled", error.receipt ? { receipt: error.receipt } : {});
        else if (requestSignal.aborted) send("cancelled", {});
        else send("error", { error: "assistant_unavailable" });
      } finally {
        clearInterval(heartbeat);
        if (!closed) controller.close();
        logAssistantTelemetry({ ...telemetry, totalMs: Date.now() - started } as AssistantTelemetry & {
          totalMs: number;
        });
      }
    },
    cancel() {
      /* runAssistant also sees c.req.raw.signal before every tool or write */
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache", "x-accel-buffering": "no" },
  });
});
