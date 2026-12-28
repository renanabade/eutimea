// src/features/assistant/AssistantOffer.tsx — o Assistente oferecido no contexto, em voz baixa.
//
// O Assistente é pago; o que é pago não ocupa o lugar nobre de quem não paga. Por isso a oferta:
//   • aparece só onde ele poupa trabalho real (quem chama passa o pedido daquele momento);
//   • abre o Assistente com o pedido JÁ ESCRITO, sem enviar: a pessoa revisa antes de gastar um uso;
//   • some de vez com o ×, por conta e por oferta (o "não" é respeitado);
//   • não aparece para quem já gastou os usos grátis e não assina: anunciar a tela de pagamento no
//     meio do trabalho seria cobrança. O ícone fixo do Assistente continua lá para quem quiser.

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
      /* some só nesta sessão */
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
