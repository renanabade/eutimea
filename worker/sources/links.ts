/**
 * Remaps the local section structure when cloning a Tasks board.
 *
 * `section_links` points to Areas and only needs to swap the section key here. `section_source_links`, however,
 * points to other sources: when the target was also included in the clone, the value must follow `sourceIdMap`. An
 * external target can only survive in a duplication within the same account; in a copy between accounts, omitting
 * the entry avoids persisting a foreign ID that the recipient will never resolve.
 */
export function remapClonedSectionLinks(
  config: Record<string, unknown>,
  sectionIdMap: ReadonlyMap<string, string>,
  sourceIdMap: ReadonlyMap<string, string>,
  preserveExternalSourceLinks: boolean,
): void {
  for (const linkKey of ["section_links", "section_source_links"] as const) {
    const raw = config[linkKey];
    if (!raw || typeof raw !== "object") continue;
    const remapped: Record<string, unknown> = {};
    for (const [oldKey, value] of Object.entries(raw as Record<string, unknown>)) {
      const newKey = sectionIdMap.get(oldKey) ?? oldKey;
      if (linkKey === "section_links") {
        remapped[newKey] = value;
        continue;
      }
      const clonedTarget = typeof value === "string" ? sourceIdMap.get(value) : undefined;
      if (clonedTarget) remapped[newKey] = clonedTarget;
      else if (preserveExternalSourceLinks) remapped[newKey] = value;
    }
    config[linkKey] = remapped;
  }
}
