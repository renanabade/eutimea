import { z } from "zod";
import type { AssistantTextPolicy } from "./assistantProvenance";

/**
 * The same domains the semantic preflight returns (AssistantUserIntent.domain). A single list: toolset routing
 * reads exactly what the classifier writes, with no translation in between.
 */
export type AssistantCapabilityDomain =
  "availability" | "routine" | "tasks" | "agenda" | "completion" | "reading" | "study" | "finance" | "other";

export const ASSISTANT_CAPABILITY_DOMAINS = [
  "availability",
  "routine",
  "tasks",
  "agenda",
  "completion",
  "reading",
  "study",
  "finance",
  "other",
] as const satisfies readonly AssistantCapabilityDomain[];

/**
 * `gate` is HOW a capability enters a round, the only thing routing needs to know:
 *
 * - `core` referent resolution. Goes in every turn: overview/search is how the model finds out WHICH item the
 *   person meant before mutating (RESOLUÇÃO in the prompt).
 * - `domain` product operation; enters only when the domain bucket enters.
 * - `availability` expensive read of free slots; enters by relevance, not by reflex.
 * - `routine_map` re-read of the source map. The map already arrives ready in the prompt, so this tool only makes
 *   sense when the turn itself may make it stale.
 * - `source_admin` source administration (rename); applies to any write, not to one domain.
 * - `enrichment` external knowledge. Never competes with a product operation (see `tier`).
 */
export type AssistantCapabilityGate =
  "core" | "domain" | "availability" | "routine_map" | "source_admin" | "enrichment";

export type AssistantCapabilityMetadata = {
  mutates: boolean;
  sourceTypes: string[];
  risk: "read" | "common_write" | "destructive_write" | "external_read";
  authorization: "account" | "explicit_write" | "preference";
  /**
   * `operation` = executable surface of eutimea. `enrichment` = external knowledge, attached separately and never a
   * member of PRODUCT_FULL. This line is what separates CRUD from background research.
   */
  tier: "operation" | "enrichment";
  gate: AssistantCapabilityGate;
  /** Filled in if and only if `gate === "domain"`. */
  domains: readonly AssistantCapabilityDomain[];
  /**
   * Creating or renaming a source leaves the preloaded map stale, and only then does get_routine_map have a
   * purpose. Derives the tool's presence instead of keeping it on as a precaution.
   */
  invalidatesRoutineMap?: boolean;
  /**
   * Which fields of this capability are THE PERSON'S TEXT and cannot reach the database rewritten by the model (see
   * worker/lib/assistantProvenance.ts). Declared here, next to the rest of the capability contract, so a new
   * capability cannot forget to declare it without this being visible.
   */
  textPolicy?: AssistantTextPolicy;
};

export type AssistantToolDefinition = {
  type: "function";
  function: { name: string; description: string; parameters: unknown };
};
type ToolDefinition = AssistantToolDefinition;

/**
 * What the preflight already knows about the turn, reduced to what changes the toolset. Nothing here is
 * authorization: what authorizes writes remains executeTool.
 */
export type AssistantToolsetSelection = {
  mode: "read" | "write" | "ambiguous";
  domain: AssistantCapabilityDomain;
  /** Domains of all the intents in the turn, including secondary queries. */
  readDomains?: readonly AssistantCapabilityDomain[];
  scope: "focused" | "broad";
  enrichment: boolean;
  /**
   * `operation_hints` from the preflight: capabilities it judged likely. A second signal, already computed and
   * until now discarded, which fixes exactly where `domain` is fragile: a recurrence order classified as "tasks"
   * still carries `cancel_event_occurrence` in the hint, and that is what pulls the calendar bucket back. Never
   * authorizes anything: in a read turn, a mutation hint is ignored.
   */
  hints?: readonly string[];
  /**
   * Capabilities that the identified product CONCEPT admits, derived from the registry based on its source type
   * (see worker/lib/assistantProductMap.ts). When present, it IS the turn's mutation ceiling, in ANY scope or mode.
   *
   * It is what prevents tool-menu behavior. Without this, "quero escrever sobre meu dia" falls into the "other"
   * domain, widens to the whole surface and puts `create_task` on the table, and the model picks the task because a
   * task is what it knows how to create. With this, a concept without a write capability (Notebook) gets an EMPTY
   * list and the turn is structurally unable to mutate: the right answer no longer depends on the model's goodwill.
   */
  conceptCapabilities?: readonly string[];
  /**
   * THERE WAS NO classification, which is not "the classification returned other". The distinction exists because
   * the two situations call for opposite things:
   *
   *   no classifier (legacy harness, preflight unavailable) -> fail-safe OPEN: the turn gets the whole product
   *   surface, because narrowing without knowing anything would block a legitimate request.
   *   classifier said "other" -> fail-safe CLOSED: "other" is an answer, and the product map defines it as "does
   *   not correspond to any native eutimea structure". Giving the whole surface to that turn is exactly the target
   *   corruption by affordance.
   */
  unclassified?: boolean;
  /**
   * THE STRUCTURES THIS TURN CAN MUTATE. A real message does not have a single subject:
   *
   *   "POOA segunda 19h. Prova dia 28. Dentista quarta 14h. Academia terça e quinta à noite."
   *
   * is four independent intents (Timetable, Studies, Calendar and Rhythm), and the previous architecture had a
   * singular `concept` field. It picked the dominant concept and deformed the rest to fit into it: the four
   * requests became four calendar events, or three were simply ignored.
   *
   * When present, this list replaces `domain`/`conceptCapabilities` in the authority calculation. The READ reach
   * remains a single one, because reading broadly was never the problem.
   */
  structures?: readonly AssistantAuthorizedStructure[];
};

/**
 * A product structure this turn can mutate: its bucket, or the concept's ceiling when the concept knows its own
 * capabilities.
 */
export type AssistantAuthorizedStructure = {
  domain: AssistantCapabilityDomain;
  conceptCapabilities?: readonly string[];
};

export type AssistantToolset<TName extends string> = {
  names: TName[];
  definitions: ToolDefinition[];
  /** Structure semantics that only make sense together with the chosen tools. */
  notes: string[];
  /**
   * When the turn received the whole MUTATION surface, that is, when there is nothing left to widen into on
   * recovery. Broad read reach does not count: it never granted any power.
   */
  widened: boolean;
};

function jsonSchemaShape(definition: ToolDefinition): { properties: string[]; required: string[] } {
  const parameters = (definition.function.parameters ?? {}) as {
    properties?: Record<string, unknown>;
    required?: unknown;
  };
  return {
    properties: Object.keys(parameters.properties ?? {}).sort(),
    required: [...(Array.isArray(parameters.required) ? (parameters.required as string[]) : [])].sort(),
  };
}

/**
 * Zod keys and requiredness, without a generic converter: just enough to prove that the contract shown to the model
 * and the contract validated in the Worker talk about the same object. Full zod→JSON-Schema derivation is another
 * round; here the goal is to lock down drift, not generate a schema.
 */
function zodShape(schema: z.ZodTypeAny): { properties: string[]; required: string[] } | null {
  if (!(schema instanceof z.ZodObject)) return null;
  const entries = Object.entries(schema.shape as Record<string, z.ZodTypeAny>);
  return {
    properties: entries.map(([key]) => key).sort(),
    required: entries
      .filter(([, value]) => !value.isOptional())
      .map(([key]) => key)
      .sort(),
  };
}

/**
 * A single runtime registry ties together provider contract, validation, metadata, routing and execution.
 * Construction fails early if one of these faces diverges: no capability can appear to the model without
 * schema/executor, nor be executable without appearing in the model's contract.
 *
 * Three sets, named so they are not confused:
 *   LEGACY_FULL = everything the runtime sent before this redesign (product + enrichment).
 *   PRODUCT_FULL = the executable surface of eutimea, WITHOUT external knowledge. It is the coverage ceiling and
 *   the widening target when the turn is uncertain.
 *   ENRICHMENT = external knowledge, attached separately and only when authorized.
 */
export function createAssistantCapabilityRegistry<TName extends string, TContext, TResult>(input: {
  definitions: readonly ToolDefinition[];
  schemas: Record<TName, z.ZodTypeAny>;
  metadata: Record<TName, AssistantCapabilityMetadata>;
  /**
   * Per-domain structure semantics, delivered along with the bucket. It is per DOMAIN and not per capability on
   * purpose: the recurrence disambiguation describes the relationship BETWEEN the six calendar tools, so per
   * capability it would be the same paragraph repeated six times in the round.
   */
  domainNotes?: Partial<Record<AssistantCapabilityDomain, string>>;
  dispatch: (name: TName, args: unknown, context: TContext) => Promise<TResult>;
}) {
  const definitions = new Map(input.definitions.map((definition) => [definition.function.name, definition]));
  const names = Object.keys(input.schemas) as TName[];
  for (const name of names) {
    if (!definitions.has(name) || !input.metadata[name]) throw new Error(`assistant_capability_incomplete:${name}`);
  }
  for (const name of definitions.keys()) {
    if (!(name in input.schemas) || !(name in input.metadata)) throw new Error(`assistant_capability_orphan:${name}`);
  }

  for (const name of names) {
    const meta = input.metadata[name];
    // `domains` exists exactly for the gate that consumes it; outside it, it is dead metadata that ages without
    // anyone noticing.
    if ((meta.gate === "domain") !== meta.domains.length > 0)
      throw new Error(`assistant_capability_domains_mismatch:${name}`);
    if ((meta.gate === "enrichment") !== (meta.tier === "enrichment"))
      throw new Error(`assistant_capability_tier_mismatch:${name}`);
    // Drift between what the model sees and what the Worker validates.
    const declared = jsonSchemaShape(definitions.get(name)!);
    const validated = zodShape(input.schemas[name]);
    if (!validated) throw new Error(`assistant_capability_schema_unreadable:${name}`);
    if (declared.properties.join(",") !== validated.properties.join(","))
      throw new Error(`assistant_capability_properties_drift:${name}`);
    if (declared.required.join(",") !== validated.required.join(","))
      throw new Error(`assistant_capability_required_drift:${name}`);
  }

  const productFull = names.filter((name) => input.metadata[name].tier === "operation");
  const enrichment = names.filter((name) => input.metadata[name].tier === "enrichment");
  const byGate = (gate: AssistantCapabilityGate) => names.filter((name) => input.metadata[name].gate === gate);
  const core = byGate("core");
  const readOnlyProduct = productFull.filter((name) => !input.metadata[name].mutates);

  const definitionsOf = (selected: readonly TName[]) => selected.map((name) => definitions.get(name)!);

  /**
   * READ REACH AND MUTATION AUTHORITY ARE TWO THINGS, and confusing them was the hole.
   *
   * Before, `broad` (the turn spans the whole routine), `ambiguous` and the "other" domain all fell into a single
   * `widened` that delivered PRODUCT_FULL, mutations included. Measured: `study/timetable + focused` got 4 tools
   * without `create_event`; the SAME concept with `scope=broad` got 21, with `create_event` among them. In other
   * words: asking for a broad analysis widened the power to write, and the concept boundary only held when the
   * preflight got the scope right.
   *
   * The new rule, in one line: widening is about REACH, never PERMISSION.
   *
   *   read widens on uncertainty (broad, ambiguous, domain outside the map): it is cheap and is what lets the model
   *   understand the routine before deciding.
   *   mutation never widens on uncertainty. It comes from the concept when known, from the domain bucket when not,
   *   and from nowhere when the classifier said "other".
   */
  function select(selection: AssistantToolsetSelection): AssistantToolset<TName> {
    const chosen = new Set<TName>(core);
    const mutating = new Set<TName>();
    const unclassified = selection.unclassified === true;

    // --- READ REACH ---
    // `routine_map` stays out even of the widening: it NEVER enters by reach, only through the invalidation rule
    // below. In a broad read turn there is no mutation able to make the map stale, so offering it would mean paying
    // a schema for a re-read with nothing to re-read.
    const readWide =
      unclassified || selection.scope === "broad" || selection.mode === "ambiguous" || selection.domain === "other";
    if (readWide) {
      for (const name of readOnlyProduct) if (input.metadata[name].gate !== "routine_map") chosen.add(name);
    } else if (
      [selection.domain, ...(selection.structures ?? []).map((structure) => structure.domain)].some(
        (domain) => domain === "availability" || domain === "agenda",
      )
    ) {
      // Free slots are an expensive read: it enters when the question is about availability or when scheduling a
      // time requires seeing what is already taken, in any of the turn's intents.
      for (const name of byGate("availability")) chosen.add(name);
    }

    // --- MUTATION AUTHORITY ---
    // One structure per intent: the same message may ask for Timetable, Studies, Calendar and Rhythm, and each
    // brings ITS OWN authority. Without `structures`, the turn has only one structure: the previous behavior,
    // written as a special case instead of a separate rule.
    const structures = selection.structures ?? [
      { domain: selection.domain, conceptCapabilities: selection.conceptCapabilities },
    ];
    const readDomains = new Set([
      selection.domain,
      ...(selection.readDomains ?? []),
      ...structures.map((structure) => structure.domain),
    ]);
    for (const name of readOnlyProduct) {
      if (input.metadata[name].domains.some((domain) => readDomains.has(domain))) chosen.add(name);
    }
    if (selection.mode !== "read") {
      if (unclassified) {
        // Without a classifier there is no boundary to respect; the gate remains executeTool.
        for (const name of productFull) if (input.metadata[name].mutates) mutating.add(name);
      } else {
        for (const structure of structures) {
          if (structure.conceptCapabilities !== undefined) {
            // Known concept: it is the CEILING, and holds in any scope. An empty list = structure with no door,
            // which is the right answer for Notebook. Only CONTENT WRITES come in through the concept. Renaming the
            // source comes in the same derivative (it is a capability of that source type) and would ride along: a
            // Timetable where you can only change the name is not an editable Timetable.
            for (const name of structure.conceptCapabilities) {
              const candidate = name as TName;
              const meta = input.metadata[candidate];
              if (names.includes(candidate) && meta?.tier === "operation" && meta.gate === "domain" && meta.mutates)
                mutating.add(candidate);
            }
            continue;
          }
          for (const name of byGate("domain")) {
            if (input.metadata[name].mutates && input.metadata[name].domains.includes(structure.domain))
              mutating.add(name);
          }
        }
        // THE HINT REPAIRS THE SIBLING STRUCTURE, and only it.
        //
        // Real defect, reproduced on 2026-09-04 with the production preflight: "cadastra a grade da faculdade:
        // segunda GEO 08:00, quarta POOA 10:00" comes back with `concept: "study"` and `operation_hints:
        // ["upsert_timetable_slots"]`. The coarse concept (Studies and Timetable are the SAME domain) became the
        // ceiling and dropped precisely the capability the classifier had named correctly: the person got "não
        // tenho permissão para gravar nessa fonte" for a request the Worker had already authorized.
        //
        // Why this does NOT reopen the boundary the previous round closed: the hint only enters when it names a
        // REGISTERED content-write capability OF THE SAME DOMAIN as a structure the turn could already mutate. A
        // Rhythm turn still does not reach the Calendar by hint: different domains, and that is the target
        // substitution that had to be blocked. What is fixed here is confusion between siblings in the same family,
        // which is the mistake the classifier actually makes.
        const structureDomains = new Set(structures.map((structure) => structure.domain));
        for (const hint of selection.hints ?? []) {
          const candidate = hint as TName;
          const meta = input.metadata[candidate];
          if (!names.includes(candidate) || !meta) continue;
          if (meta.tier !== "operation" || meta.gate !== "domain" || !meta.mutates) continue;
          if (meta.domains.some((domain) => structureDomains.has(domain))) mutating.add(candidate);
        }
      }
      for (const name of mutating) chosen.add(name);
      // SOURCE ADMINISTRATION IS AN INTENT OF ITS OWN, not a bonus for whoever writes content inside it. "adicione
      // GEO à Grade" is not a request to rename the Timetable; offering both together invites the swap. It enters
      // only when the preflight named the operation.
      const askedSourceAdmin = (selection.hints ?? []).some(
        (hint) => input.metadata[hint as TName]?.gate === "source_admin",
      );
      if (askedSourceAdmin || unclassified) for (const name of byGate("source_admin")) chosen.add(name);
    }

    // The source map already arrives ready in the prompt; re-reading only makes sense if this turn can make it
    // stale. Derives from the selection itself instead of staying on as a precaution.
    if ([...chosen].some((name) => input.metadata[name].invalidatesRoutineMap)) {
      for (const name of byGate("routine_map")) chosen.add(name);
    }
    // External knowledge never enters through a bucket or widening: only through its own gate, and never in a write
    // turn ("mova dentista pra sexta" has nothing to research).
    if (selection.enrichment && selection.mode !== "write") for (const name of enrichment) chosen.add(name);

    // Stable order: the canonical order of the definitions, never the Set insertion order.
    const ordered = names.filter((name) => chosen.has(name));
    // The domain note goes with the tools of that domain that ACTUALLY entered: derived from the result, not from a
    // hand-kept parallel that ages when the selection changes.
    const activeDomains = new Set<AssistantCapabilityDomain>();
    for (const name of chosen) for (const domain of input.metadata[name].domains) activeDomains.add(domain);
    const notes = ASSISTANT_CAPABILITY_DOMAINS.filter((domain) => activeDomains.has(domain))
      .map((domain) => input.domainNotes?.[domain])
      .filter((note): note is string => typeof note === "string" && note.length > 0);
    // `widened` means one thing only: the turn got the whole MUTATION surface. It is what the runtime consults to
    // know whether there is still somewhere to widen into on recovery.
    const widened =
      mutating.size > 0 && productFull.every((name) => !input.metadata[name].mutates || mutating.has(name));
    return { names: ordered, definitions: definitionsOf(ordered), notes, widened };
  }

  // No product capability can become unreachable by a routing accident. This runs at CONSTRUCTION, not only in
  // tests: a forgotten bucket brings down the Worker on first import instead of turning into a capability that is
  // silently never offered.
  //
  // The sweep deliberately EXCLUDES widening (broad / ambiguous / domain "other"). Including it would make the
  // check vacuous: it returns the whole productFull, so everything would "pass" even with all buckets empty. The
  // property of interest is stronger: every capability is reachable by a truly FOCUSED selection, not only by
  // accidental uncertainty.
  const reachable = new Set<TName>();
  for (const mode of ["read", "write"] as const) {
    for (const domain of ASSISTANT_CAPABILITY_DOMAINS.filter((entry) => entry !== "other")) {
      for (const name of select({ mode, domain, scope: "focused", enrichment: true }).names) reachable.add(name);
      // Source administration only enters when asked for: the sweep has to ask for it, otherwise the check would
      // report as "unreachable" precisely the capability that got its own gate.
      for (const admin of byGate("source_admin")) {
        for (const name of select({ mode, domain, scope: "focused", enrichment: true, hints: [admin] }).names)
          reachable.add(name);
      }
    }
  }
  for (const name of productFull) if (!reachable.has(name)) throw new Error(`assistant_capability_unreachable:${name}`);

  return {
    /**
     * LEGACY_FULL: the toolset from before the redesign (product + enrichment), in canonical order. Still exported
     * as a benchmark baseline and compatibility path.
     */
    definitions: input.definitions,
    productFull,
    enrichment,
    names,
    select,
    definitionsFor: (selected: readonly TName[]) => definitionsOf(selected),
    /**
     * Compact catalog: one line per capability. Used by the bench and by the explicit discovery arm, if it ever
     * gets measured.
     */
    catalog: (selected: readonly TName[] = names) =>
      selected.map((name) => `${name}: ${definitions.get(name)!.function.description}`),
    get(name: string) {
      if (!(name in input.schemas)) return null;
      const capabilityName = name as TName;
      return {
        name: capabilityName,
        schema: input.schemas[capabilityName],
        ...input.metadata[capabilityName],
        execute: (args: unknown, context: TContext) => input.dispatch(capabilityName, args, context),
      };
    },
    capabilitiesForSource(sourceType: string): TName[] {
      return names.filter((name) => input.metadata[name].sourceTypes.includes(sourceType));
    },
  };
}
