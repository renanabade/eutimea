import type { TaskSection } from "./sectionId";

export const PRINCIPAL_TASK_SECTION_ID = "principal";

/**
 * The factory names of the initial section, in any language: stored like this, they follow the reader's language.
 */
const DEFAULT_LABELS = new Set(["Principal", "Main", "Hauptbereich", "Principale"]);

export function withPrincipalTaskSection(sections: readonly TaskSection[], label: string): TaskSection[] {
  if (!sections.some((section) => section.id === PRINCIPAL_TASK_SECTION_ID))
    return [{ id: PRINCIPAL_TASK_SECTION_ID, label }, ...sections];
  // The person can rename the initial section; only a name that is still the factory one is translated.
  return sections.map((section) =>
    section.id === PRINCIPAL_TASK_SECTION_ID && DEFAULT_LABELS.has(section.label) ? { ...section, label } : section,
  );
}

export function taskSectionId(value: unknown, knownSectionIds: readonly string[]): string {
  return typeof value === "string" && knownSectionIds.includes(value) ? value : PRINCIPAL_TASK_SECTION_ID;
}
