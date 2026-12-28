// "Não notificar" por item (#73). A chave é a identidade do item, nunca a de um dia: silenciar uma
// conta recorrente vale para a série inteira.
export const MUTE_KEY = /^(task|bill|statement|study):[A-Za-z0-9_-]{1,80}$/;
export type MuteKind = "task" | "bill" | "statement" | "study";
export const muteKey = (kind: MuteKind, id: string) => `${kind}:${id}`;

/** A chave de silêncio de um aviso datado: `bill:<id>:<dia>` → `bill:<id>`; `exam-eve:<id>:<dia>` → `study:<id>`. */
export function muteKeyOfNotice(noticeKey: string): string | null {
  const [kind, id] = noticeKey.split(":");
  if (!id) return null;
  if (kind === "bill" || kind === "statement") return `${kind}:${id}`;
  if (kind === "exam-eve" || kind === "exam-day") return `study:${id}`;
  return null;
}
