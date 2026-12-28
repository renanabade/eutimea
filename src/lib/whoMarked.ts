// src/lib/whoMarked.ts: "who checked" in a SHARED source (BRIEF 2026-07-07; FC1 of the 2026-07-18 analysis: the
// hook lived inside SourcePage and Home/matrix never called it, so sharing's question no. 1, "did I already wash
// the dishes or was it you?", had no answer). A non-shared source always returns null (zero noise in solo use).

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useAuthors } from "@/lib/completion";
import { useMembers } from "@/lib/share";
import type { SourceWithItems } from "@/lib/sources";

export interface MarkAuthor {
  /** displayable name (t("share.you") when it was me) */
  name: string;
  isMe: boolean;
}

/** (key) → who checked that key, or null (not checked / source not shared). */
export function useMarkAuthor(source: SourceWithItems, scopePrefix: string) {
  const { t } = useTranslation();
  const isShared = !!source.shared_role;
  const { data: authors } = useAuthors(scopePrefix);
  const { data: members } = useMembers(source.id, isShared, source.type);

  const nameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const mem of members ?? []) m.set(mem.user_id, mem.name ?? "");
    return m;
  }, [members]);
  const meId = members?.find((x) => x.me)?.user_id ?? null;

  return (key: string): MarkAuthor | null => {
    if (!isShared) return null;
    const by = authors?.[key];
    if (!by) return null;
    if (by === meId) return { name: t("share.you"), isMe: true };
    return { name: nameById.get(by) || t("share.someone"), isMe: false };
  };
}

/** String form (compatible with the list/shopping call sites): (key) → name | null. */
export function useWhoMarked(source: SourceWithItems, scopePrefix: string) {
  const author = useMarkAuthor(source, scopePrefix);
  return (key: string): string | null => author(key)?.name ?? null;
}
