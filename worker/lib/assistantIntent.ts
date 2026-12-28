// worker/lib/assistantIntent.ts: WHAT THE SEMANTIC COMPILER RETURNS.
//
// It was moved out of worker/lib/assistant.ts so routing (assistantRouting.ts) can read it without dragging in D1,
// encryption and the tool loop, and so the compiler contract has a single place, next to the JSON schema that
// describes it to the model.
//
// RULE THAT DOES NOT CHANGE: nothing here is authority. `explicit_write`, `proposal` and `write_request_quote` are
// the model's INTERPRETATION; what authorizes is worker/lib/assistantWritePolicy.ts, in the Worker.

import { z } from "zod";
import {
  ASSISTANT_COMPLEXITIES,
  ASSISTANT_MISSING_FIELDS,
  ASSISTANT_PROPOSABLE_CAPABILITIES,
  ASSISTANT_TASK_KINDS,
  conceptById,
  domainOfConcept,
} from "./assistantProductMap";
import type { AssistantCapabilityDomain } from "./assistantCapabilityRegistry";
import { parseProviderJson } from "./assistantProvider";
import { WEEKDAY_NAMES, weekdayIndex } from "../../shared/weekday";

export type AssistantTaskKind = (typeof ASSISTANT_TASK_KINDS)[number];
export type AssistantComplexity = (typeof ASSISTANT_COMPLEXITIES)[number];

/**
 * Proposal already NORMALIZED to the capability format (days as internal index). Only exists when the compiler
 * delivered everything the capability requires; an incomplete one is discarded.
 */
export type AssistantProposal =
  | {
      capability: "add_rhythm_items";
      items: Array<{ title: string; moment: "manha" | "tarde" | "noite"; days?: number[] }>;
    }
  | { capability: "create_task"; title: string; date?: string };

export type AssistantUserIntent = {
  mode: "read" | "write" | "ambiguous";
  /**
   * Native eutimea structure the intent belongs to (worker/lib/assistantProductMap.ts). It is what the model
   * classifies; `domain` below is DERIVED from it, never a second classification.
   */
  concept: string;
  domain: AssistantCapabilityDomain;
  /** WHAT the person wants to happen, regardless of whether it is a write. */
  task_kind: AssistantTaskKind;
  /**
   * HOW MUCH of the routine needs to be read. This is the axis that decides the turn's brain; `mode` is no longer a
   * proxy for complexity (see worker/lib/assistantRouting.ts).
   */
  complexity: AssistantComplexity;
  /** What is missing for the intent to become execution. Feeds the deterministic clarification. */
  missing_fields: string[];
  explicit_write: boolean;
  operation_hints: string[];
  /**
   * `broad` = the turn spans the whole routine (analyze the week, find overload, reorganize), cross-domain by
   * nature. It gets the whole product surface. `focused` = a specific request, in a single domain.
   */
  scope: "focused" | "broad";
  /**
   * Whether generic external knowledge would help THIS turn. Never an authorization of anything: only decides
   * whether the enrichment capability is attached to the toolset.
   */
  enrichment_useful: boolean;
  availability?: {
    horizon?: "today" | "tomorrow" | "this_week" | "next_7" | "next_30";
    duration_minutes?: number;
    preferred_period?: "manha" | "tarde" | "noite";
  };
  /**
   * Excerpt of the current turn that the classifier points to as the change request. `undefined` means "the
   * provider did not send the field" and falls back to the lexical net; an empty string means "there is no request
   * in the text" and authorizes NOTHING (see worker/lib/assistantWritePolicy.ts).
   */
  write_request_quote?: string;
  /** Whose data it is. "other" never authorizes writing to the sender's account. */
  subject?: "self" | "other" | "unknown";
  /** The intents the turn breaks down into. Empty (or absent) = a single intent, that of `concept`. */
  intents?: Array<{ concept: string; write: boolean }>;
  /** Executable proposal of the hot path, when it exists and is complete. */
  proposal?: AssistantProposal;
};

export const AMBIGUOUS_USER_INTENT: AssistantUserIntent = {
  mode: "ambiguous",
  concept: "other",
  domain: "other",
  task_kind: "clarify",
  complexity: "cross_domain",
  missing_fields: [],
  explicit_write: false,
  operation_hints: [],
  scope: "broad",
  enrichment_useful: false,
};

// `scope`, `enrichment_useful`, `task_kind` and `complexity` are REQUIRED in the contract shown to the model (so it
// always emits them) but OPTIONAL here on purpose: if the model forgets one of them, the good classification of the
// rest cannot be thrown away with it. The fail-closed default covers the absence.
const proposalSchema = z
  .object({
    capability: z.enum(ASSISTANT_PROPOSABLE_CAPABILITIES),
    rhythm_items: z
      .array(
        z
          .object({
            title: z.string().min(1).max(120),
            period: z.enum(["manha", "tarde", "noite"]),
            days: z.array(z.enum(WEEKDAY_NAMES)).max(7),
          })
          .strict(),
      )
      .max(12),
    task_title: z.string().max(200),
    task_date: z.string().max(10),
  })
  .strict();

const assistantUserIntentSchema = z
  .object({
    mode: z.enum(["read", "write", "ambiguous"]),
    // The model classifies the CONCEPT; the routing domain comes from it by a single translation. `domain` is still
    // accepted so as not to break an old response, but the concept wins when it exists.
    concept: z.string().min(1).max(40).optional(),
    domain: z
      .enum(["availability", "routine", "tasks", "agenda", "completion", "reading", "study", "other"])
      .optional(),
    task_kind: z.enum(ASSISTANT_TASK_KINDS).optional(),
    complexity: z.enum(ASSISTANT_COMPLEXITIES).optional(),
    missing_fields: z.array(z.enum(ASSISTANT_MISSING_FIELDS)).max(4).optional(),
    explicit_write: z.boolean(),
    operation_hints: z.array(z.string().min(1).max(80)).max(8),
    scope: z.enum(["focused", "broad"]).optional(),
    enrichment_useful: z.boolean().optional(),
    availability: z
      .object({
        horizon: z.enum(["today", "tomorrow", "this_week", "next_7", "next_30"]).optional(),
        duration_minutes: z.number().int().min(1).max(900).optional(),
        preferred_period: z.enum(["manha", "tarde", "noite"]).optional(),
      })
      .strict()
      .optional(),
    // Optional here for the same reason as `scope`: a provider that forgets the new field cannot make the good
    // classification of mode/concept be thrown away with it. Absence has its own semantics in the policy (lexical
    // net), different from an empty string (there is no request).
    write_request_quote: z.string().max(200).optional(),
    subject: z.enum(["self", "other", "unknown"]).optional(),
    intents: z
      .array(z.object({ concept: z.string().min(1).max(40), write: z.boolean() }).strict())
      .max(6)
      .optional(),
    proposal: proposalSchema.optional(),
  })
  .strict();

/**
 * NORMALIZES the compiler's raw proposal to the capability format, or discards it.
 *
 * Discarding is the normal path, not the exception: an incomplete proposal, with an invalid day or with a
 * capability that does not match the classified concept, simply does not exist, and the turn goes through the agent
 * as it always did. It is never half executed.
 */
function normalizeProposal(
  raw: z.infer<typeof proposalSchema> | undefined,
  concept: string,
): AssistantProposal | undefined {
  if (!raw || raw.capability === "") return undefined;
  if (raw.capability === "add_rhythm_items") {
    // The capability belongs to Rhythm: proposing it for another concept would be exactly the target corruption the
    // concept boundary closes. The execution allowlist would reject it later; rejecting here avoids wasting the
    // attempt.
    if (concept !== "rhythm") return undefined;
    const items = raw.rhythm_items
      .filter((item) => item.title.trim().length > 0)
      .map((item) => ({
        title: item.title.trim(),
        moment: item.period,
        ...(item.days.length > 0 ? { days: [...new Set(item.days.map(weekdayIndex))].sort((a, b) => a - b) } : {}),
      }));
    return items.length > 0 ? { capability: "add_rhythm_items", items } : undefined;
  }
  if (concept !== "tasks") return undefined;
  const title = raw.task_title.trim();
  if (!title) return undefined;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw.task_date) ? raw.task_date : undefined;
  return { capability: "create_task", title, ...(date ? { date } : {}) };
}

export function parseAssistantUserIntent(content: string | null): AssistantUserIntent {
  const parsed = assistantUserIntentSchema.safeParse(parseProviderJson(content));
  if (!parsed.success) return AMBIGUOUS_USER_INTENT;
  // Fail-closed in both directions: without `scope`, the turn is treated as broad and gets the whole surface (never
  // narrow when in doubt); without `enrichment_useful`, there is no external knowledge. Without `complexity`, the
  // turn is treated as cross-domain: uncertainty never earns the cheap path.
  //
  // The domain is DERIVED from the concept when it came: a single truth. If the concept did not come (or does not
  // exist in the map), it falls back to the raw `domain` and, lacking both, to "other", which widens.
  const concept = parsed.data.concept && conceptById(parsed.data.concept) ? parsed.data.concept : undefined;
  // An invented concept is discarded from the breakdown by the same criterion as the main one: the map is the
  // source of truth about what exists in the product.
  const intents = (parsed.data.intents ?? []).filter((entry) => conceptById(entry.concept));
  const value: AssistantUserIntent = {
    ...parsed.data,
    intents,
    concept: concept ?? "other",
    domain: concept ? domainOfConcept(concept) : (parsed.data.domain ?? "other"),
    task_kind: parsed.data.task_kind ?? "clarify",
    complexity: parsed.data.complexity ?? "cross_domain",
    missing_fields: parsed.data.missing_fields ?? [],
    scope: parsed.data.scope ?? "broad",
    enrichment_useful: parsed.data.enrichment_useful ?? false,
    proposal: normalizeProposal(parsed.data.proposal, concept ?? "other"),
  };
  // A write mode without explicit confirmation is never an authorization signal.
  if (value.mode !== "write" || !value.explicit_write) {
    return {
      ...value,
      explicit_write: false,
      mode: value.mode === "write" ? "ambiguous" : value.mode,
      proposal: undefined,
    };
  }
  return value;
}
