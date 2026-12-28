// src/features/today/useFriendInvite.ts — convidar um amigo: a folha de compartilhar do aparelho
// quando existe; senão copia o link. Usado no Hoje e no Progresso.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useCreateFriendInvite } from "@/lib/friends";

export function useFriendInvite(onShared?: () => void) {
  const { t } = useTranslation();
  const invite = useCreateFriendInvite();
  const [copied, setCopied] = useState(false);
  // Sem folha de compartilhar e sem área de transferência, o link vai para a tela.
  const [link, setLink] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  async function share(rotate = false) {
    setFailed(false);
    let url: string;
    try {
      url = await invite.mutateAsync({ rotate });
    } catch {
      setFailed(true);
      return;
    }
    if (rotate) setLink(null);
    const text = t("friends.shareText");
    try {
      if (navigator.share) {
        await navigator.share({ title: "eutimea", text, url });
        onShared?.();
        return;
      }
    } catch {
      /* cancelado: cai para copiar */
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => {
        setCopied(false);
        onShared?.();
      }, 2500);
    } catch {
      setLink(url);
    }
  }

  return { share: () => void share(), renew: () => void share(true), copied, pending: invite.isPending, link, failed };
}
