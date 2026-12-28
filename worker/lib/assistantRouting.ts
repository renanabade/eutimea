// worker/lib/assistantRouting.ts: WHO HANDLES THE TURN, AND WHY.
//
// The defect this file exists to close: `mode` (read | write | ambiguous) was being used as a proxy for COMPLEXITY.
// "eu quero começar o hábito de correr" is not a write, so it was not "simple", so it inherited the advanced model
// in the preflight AND in the loop: two expensive inferences, with reasoning on, to arrive at a one-line question.
// Measured in production: ~40s.
//
// There are now four axes, and none is derived from another:
//
//   task_kind what the person wants to happen
//   complexity how much of the routine needs to be read
//   write_requested whether they asked for a change (never authority on its own, see assistantWritePolicy)
//   missing_fields what is missing for the intent to be executable
//
// Routing reads all four. AUTHORITY does not go through here: `hot_path` only signals that there is a complete
// proposal; what authorizes remains authorizeAssistantWrite, and what executes remains executeTool, with allowlist,
// schema and provenance.

import type { AssistantUserIntent } from "./assistantIntent";

export type AssistantRouteKind =
  /**
   * The compiler determined capability and arguments: the Worker executes and responds, without a second model.
   * Falls back to the agent if any validation refuses; never fails silently.
   */
  | "hot_path"
  /**
   * An essential piece of data is missing and the target is known: the question comes from the Worker, without a
   * model.
   */
  | "clarify"
  /** Normal agentic work: one structure, local read, the standard agent. */
  | "default_agent"
  /** Analysis spanning the routine, unclassifiable turn or recovery: the advanced model. */
  | "advanced_agent";

export type AssistantRoute = { kind: AssistantRouteKind; reason: string };

/**
 * Decides how to handle the turn from what the compiler has already established. No additional inference and no
 * database access: it is a pure function, which is why it is testable case by case.
 */
export function routeAssistantTurn(
  intent: AssistantUserIntent | undefined,
  options: { writeAuthorized: boolean },
): AssistantRoute {
  // Without a compiler (legacy harness) there is no axis to read: the fail-safe is the bigger brain.
  if (!intent) return { kind: "advanced_agent", reason: "unclassified" };

  // HOT PATH. The proposal only gets here complete (the parser discards incomplete ones), and only counts with a
  // write authorized by the Worker policy: the model's proposal is never the authorization.
  if (
    intent.proposal &&
    options.writeAuthorized &&
    intent.complexity === "local" &&
    intent.missing_fields.length === 0
  ) {
    return { kind: "hot_path", reason: `proposal:${intent.proposal.capability}` };
  }

  // LOCAL CLARIFICATION. The person expressed a wish and data is missing; the likely target is already known.
  // Nothing is saved, and the question costs no inference.
  //
  // An authorized WRITE intent never lands here: if they asked for the change and a parameter is missing, the agent
  // resolves it (it can search for the item, look at the routine and conclude).
  if (
    !options.writeAuthorized &&
    intent.complexity === "local" &&
    intent.missing_fields.length > 0 &&
    (intent.task_kind === "clarify" || intent.task_kind === "organize" || intent.task_kind === "suggest") &&
    intent.concept !== "other"
  ) {
    return { kind: "clarify", reason: `missing:${intent.missing_fields.join("+")}` };
  }

  // READ REACH decides the brain, not the write power. A turn that spans the whole routine is analysis work; a
  // specific request is execution work.
  if (intent.complexity === "cross_domain" || intent.scope === "broad" || intent.task_kind === "analyze") {
    return { kind: "advanced_agent", reason: "cross_domain" };
  }
  // A concept outside the map is semantic uncertainty: the turn gets the broad read surface (registry) and deserves
  // the bigger brain so as not to deform the intent into something executable.
  if (intent.concept === "other") return { kind: "advanced_agent", reason: "concept_other" };

  return { kind: "default_agent", reason: `local:${intent.concept}` };
}
