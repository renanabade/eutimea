// src/lib/whoMarked.ts — "quem marcou" numa fonte COMPARTILHADA (BRIEF 2026-07-07; FC1 da
// análise 2026-07-18: o hook vivia dentro do SourcePage e a Casa/matriz nunca o chamou — a
// pergunta nº1 do compartilhamento, "já lavei a louça ou foi você?", ficava sem resposta).
// Fonte não-compartilhada devolve null sempre (zero ruído no uso solo).

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useAuthors } from "@/lib/completion";
import { useMembers } from "@/lib/share";
import type { SourceWithItems } from "@/lib/sources";

export interface MarkAuthor {
  /** nome exibível (t("share.you") quando fui eu) */
  name: string;
  isMe: boolean;
}

/** (key) → quem marcou aquela chave, ou null (não marcada / fonte não compartilhada). */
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

/** Forma string (compatível com os call sites de lista/compras): (key) → nome | null. */
export function useWhoMarked(source: SourceWithItems, scopePrefix: string) {
  const author = useMarkAuthor(source, scopePrefix);
  return (key: string): string | null => author(key)?.name ?? null;
}
