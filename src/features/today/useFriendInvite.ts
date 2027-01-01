// src/features/today/useFriendInvite.ts: invite a friend: the device share sheet when there is one; otherwise copy
// the link. Used on Today and in Progress.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useCreateFriendInvite } from "@/lib/friends";

export function useFriendInvite(onShared?: () => void) {
  const { t } = useTranslation();
  const invite = useCreateFriendInvite();
  const [copied, setCopied] = useState(false);
  // With no share sheet and no clipboard, the link goes to the screen.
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
      /* cancelled: falls back to copying */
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

  return {
    share: () => void share(),
    created: invite.isSuccess,
    renew: () => void share(true),
    copied,
    pending: invite.isPending,
    link,
    failed,
  };
}
