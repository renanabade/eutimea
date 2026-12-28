import type { TaskSection } from "./sectionId";

export const PRINCIPAL_TASK_SECTION_ID = "principal";

/** Os nomes de fábrica da seção inicial, em qualquer idioma: gravados assim, seguem o idioma de quem lê. */
const DEFAULT_LABELS = new Set(["Principal", "Main", "Hauptbereich", "Principale"]);

export function withPrincipalTaskSection(sections: readonly TaskSection[], label: string): TaskSection[] {
  if (!sections.some((section) => section.id === PRINCIPAL_TASK_SECTION_ID))
    return [{ id: PRINCIPAL_TASK_SECTION_ID, label }, ...sections];
  // A pessoa pode renomear a seção inicial; só o nome que ainda é o de fábrica é traduzido.
  return sections.map((section) =>
    section.id === PRINCIPAL_TASK_SECTION_ID && DEFAULT_LABELS.has(section.label) ? { ...section, label } : section,
  );
}

export function taskSectionId(value: unknown, knownSectionIds: readonly string[]): string {
  return typeof value === "string" && knownSectionIds.includes(value) ? value : PRINCIPAL_TASK_SECTION_ID;
}
