// src/features/tasks/sectionId.ts: opaque id of a Tasks section, generated on the CLIENT (0025,
// docs/ENCRYPTION.md). Same pattern as ShelfManager (src/features/source/SourcePage.tsx) for Books shelves: the
// client creates the id, the server reuses it as it came and never swaps it. That is what makes "rename" safe (the
// id does not change, only the label) and avoids orphans (the item points to the id, which survives any edit of the
// name).
//
// Shared between TasksBoard.tsx (creates/deletes a section on the board) and SourceLinks.tsx (creates the "tray"
// section when linking a source to Tasks): both need to generate the SAME id format.

export interface TaskSection {
  id: string;
  label: string;
}

export function newClientSectionId(): string {
  return `sec${Math.random().toString(36).slice(2, 10)}`;
}
