import type { SourceWithItems } from "./sources";

/** Coleção da Agenda: propriedade muda permissões, não presença na grade. */
export function calendarSourcesForAgenda(sources: SourceWithItems[]): SourceWithItems[] {
  return sources.filter((source) => source.type === "calendar").sort((a, b) => a.position - b.position);
}

/** Assento único do Hoje agrega calendários próprios e compartilhados que prometeram aparecer. */
export function calendarSourcesForToday(
  sources: SourceWithItems[],
  include: (source: SourceWithItems) => boolean = () => true,
): SourceWithItems[] {
  return sources
    .filter((source) => source.type === "calendar" && !source.hidden && !source.hide_today && include(source))
    .sort((a, b) => a.position - b.position);
}
