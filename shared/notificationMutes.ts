// "Do not notify" per item (#73). The key is the item's identity, never a day's: muting a
// recurring bill applies to the whole series.
export const MUTE_KEY = /^(task|bill|statement|study):[A-Za-z0-9_-]{1,80}$/;
export type MuteKind = "task" | "bill" | "statement" | "study";
export const muteKey = (kind: MuteKind, id: string) => `${kind}:${id}`;

/** The mute key of a dated notice: `bill:<id>:<day>` → `bill:<id>`; `exam-eve:<id>:<day>` → `study:<id>`. */
export function muteKeyOfNotice(noticeKey: string): string | null {
  const [kind, id] = noticeKey.split(":");
  if (!id) return null;
  if (kind === "bill" || kind === "statement") return `${kind}:${id}`;
  if (kind === "exam-eve" || kind === "exam-day") return `study:${id}`;
  return null;
}
