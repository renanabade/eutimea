// src/features/assistant/AssistantOffer.tsx: the Assistant offered in context, quietly.
//
// The Assistant is paid; what is paid does not take the prime spot of those who do not pay. So the offer:
//   • appears only where it saves real work (the caller passes the request for that moment);
//   • opens the Assistant with the request ALREADY WRITTEN, without sending: the person reviews it before spending
//     a use;
//   • goes away for good with the ×, per account and per offer (the "no" is respected);
//   • does not appear for those who have used up the free uses and do not subscribe: advertising the payment screen
//     in the middle of work would be charging them. The fixed Assistant icon is still there for whoever wants it.

import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth";
import { useAssistantStatus } from "@/lib/assistant";
import { useUIStore } from "@/lib/store";
import { AssistantNavIcon } from "@/components/NavIcons";
import { useAssistantRuntime } from "./assistantRuntime";
import "./assistant-offer.css";

const listeners = new Set<() => void>();
const keyOf = (uid: string, id: string) => `eut:assistant_offer_off:${uid}:${id}`;
const isOff = (uid: string, id: string) => {
  try {
    return localStorage.getItem(keyOf(uid, id)) === "1";
  } catch {
    return false;
  }
};

export function AssistantOffer({ id, label, prompt }: { id: string; label: string; prompt: string }) {
  const { t } = useTranslation();
  const { data: user } = useAuth();
  const { data: status } = useAssistantStatus();
  const { runtime } = useAssistantRuntime();
  const openAssistant = useUIStore((s) => s.openAssistant);
  const uid = user?.id ?? "";
  const off = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => isOff(uid, id),
    () => true,
  );

  if (!uid || !status || off) return null;
  if (!status.entitlement) return null;

  const open = () => {
    runtime.newConversation();
    runtime.setDraft(prompt);
    openAssistant();
  };
  const dismiss = () => {
    try {
      localStorage.setItem(keyOf(uid, id), "1");
    } catch {
      /* disappears for this session only */
    }
    listeners.forEach((listener) => listener());
  };

  return (
    <p className="eut-assistant-offer">
      <button type="button" className="eut-assistant-offer-go" onClick={open}>
        <AssistantNavIcon size={16} />
        <span>{label}</span>
      </button>
      <button
        type="button"
        className="eut-assistant-offer-off"
        aria-label={t("assistant.offer.dismiss")}
        title={t("assistant.offer.dismiss")}
        onClick={dismiss}
      >
        ×
      </button>
    </p>
  );
}
