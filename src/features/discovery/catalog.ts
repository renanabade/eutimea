import { GLOBAL_SCENARIO_TYPES, type SourceType } from "@shared/types";

// Discovery shows the entry points of the redesign. Home, Workout and Studies start from the templates on the
// Routine tab (src/features/routine); Reading, Finance and Assistant are retired (shared/retiredTools.ts).
export const DISCOVERY_GROUPS = [
  { id: "day", tools: ["calendar", "tasks", "today"] },
  { id: "routine", tools: ["rhythm", "daily-list"] },
  { id: "money", tools: ["shopping"] },
  { id: "choice", tools: ["now"] },
] as const;

export type DiscoveryId = (typeof DISCOVERY_GROUPS)[number]["tools"][number];

export interface DiscoverySource {
  id: string;
  type: SourceType;
  hidden?: boolean;
  shared_role?: "owner" | "member";
  scenario_id: string | null;
}

export type DiscoveryStart =
  | { kind: "route"; to: "/" | "/calendar" | "/rhythm" | "/tasks" | "/now" | "/areas"; intent?: "create-timetable" }
  | { kind: "source"; sourceId: string }
  | { kind: "gallery"; galleryId: "lista" | "compras" };

const sourceStart: Partial<
  Record<DiscoveryId, { type: SourceType; galleryId: Extract<DiscoveryStart, { kind: "gallery" }>["galleryId"] }>
> = {
  "daily-list": { type: "list", galleryId: "lista" },
  shopping: { type: "shopping", galleryId: "compras" },
};

const matchesScenario = (source: DiscoverySource, activeScenario: string | null) =>
  source.shared_role === "member" ||
  (GLOBAL_SCENARIO_TYPES as readonly string[]).includes(source.type) ||
  (source.scenario_id ?? null) === (activeScenario ?? null);

export function resolveDiscoveryStart(
  id: DiscoveryId,
  sources: readonly DiscoverySource[],
  activeScenario: string | null,
): DiscoveryStart {
  if (id === "today") return { kind: "route", to: "/" };
  if (id === "rhythm") {
    const existing = sources.find(
      (source) => source.type === "rhythm" && !source.hidden && matchesScenario(source, activeScenario),
    );
    return existing ? { kind: "source", sourceId: existing.id } : { kind: "route", to: "/rhythm" };
  }
  if (id === "calendar") return { kind: "route", to: "/calendar" };
  if (id === "tasks") return { kind: "route", to: "/tasks" };
  if (id === "now") return { kind: "route", to: "/now" };

  const requested = sourceStart[id];
  if (!requested) return { kind: "route", to: "/" };
  const existing = sources.find(
    (source) => source.type === requested.type && !source.hidden && matchesScenario(source, activeScenario),
  );
  return existing ? { kind: "source", sourceId: existing.id } : { kind: "gallery", galleryId: requested.galleryId };
}

export const discoveryIconType: Record<DiscoveryId, SourceType> = {
  calendar: "calendar",
  tasks: "tasks",
  today: "list",
  rhythm: "rhythm",
  "daily-list": "list",
  shopping: "shopping",
  now: "picker",
};

export const discoveryNameKey: Record<DiscoveryId, string> = {
  calendar: "nav.calendar",
  tasks: "nav.tasks",
  today: "nav.today",
  rhythm: "source.type.rhythm",
  "daily-list": "areas.gallery.lista.label",
  shopping: "areas.gallery.compras.label",
  now: "nav.now",
};
