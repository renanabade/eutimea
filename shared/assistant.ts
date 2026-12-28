/** Public contracts for durable assistant runs. No provider-specific state crosses this boundary. */
export type AssistantRunStatus = "queued" | "running" | "waiting" | "paused" | "completed" | "cancelled" | "failed";
export type AssistantStep = {
  id: string;
  description: string;
  status: "pending" | "done" | "blocked";
  evidence?: string;
};
export type AssistantEvidence = {
  url: string;
  title: string;
  accessed_at: string;
  kind: "search_result" | "page";
  page?: number;
};
/** Extracted only for the active prompt; the original file is not stored. */
export type AssistantPromptDocument = { name: string; mime: string; text: string; partial: boolean };
export interface AssistantRun {
  id: string;
  conversation_id: string;
  status: AssistantRunStatus;
  revision: number;
  objective: string;
  /** Optional for compatibility with older run responses. This is server state, not model prose. */
  authorization?: "auto" | "analyze" | "organize";
  steps: AssistantStep[];
  pending: string[];
  message: string;
  evidence: AssistantEvidence[];
  /** Receipts only. The resource stays in the server checkpoint: a batch of 88 writes would otherwise
   *  resend every resource on each poll of every run in the conversation. */
  effects: { id: string; capability: string; origin: "assistant" | "user" }[];
  pause_reason?: string;
  /** What waits for the person's button. The run's message explains it; arguments stay on the server. */
  confirmation?: { effect_id: string; capability: string; operations?: number; items?: string[] };
  /** New items this turn created without the card; Undo removes exactly these. */
  undo?: number;
  /** How many of them Undo removed. */
  undone?: number;
  turns?: { id: string; role: "user" | "assistant"; content: string }[];
  /** One sentence restating the request, produced in seconds before planning starts. */
  ack?: string;
  /** Live count while a batch of writes is being applied. */
  progress?: { done: number; total: number };
  /** Em andamento, mas sem gravar nada há mais de 90 s: a tela oferece tentar de novo ou interromper. */
  stalled?: boolean;
  updated_at: string;
}
export interface AssistantAttachment {
  id: string;
  conversation_id: string;
  area_id: string | null;
  name: string;
  mime: string;
  size: number;
  status: "uploaded" | "ready" | "partial" | "failed";
  text: string;
  pages: { page: number; text: string }[];
}
export interface AssistantProjectContext {
  id: string;
  area_id: string;
  revision: number;
  goal: string;
  constraints: string[];
  decisions: string[];
  stages: string[];
  resources: { id: string; kind: string }[];
}
export interface AssistantCapability {
  name: string;
  description: string;
  parameters: unknown;
  risk: "read" | "common_write" | "destructive_write" | "external_read";
  source_types: string[];
}
