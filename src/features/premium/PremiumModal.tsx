// src/features/premium/PremiumModal.tsx — o plano premium aberto em contexto (Progresso, Estatísticas,
// marco da sequência), sem levar a pessoa aos Ajustes. Na web é a oferta dos Ajustes com o anual
// marcado; no app nativo a mesma janela mostra só a compra da loja (NativePremiumCheckout).
import { useState, type ReactNode } from "react";
import { SettingsPremiumOffer } from "@/features/settings/SettingsPlan";
import type { BillingCycle } from "@/lib/assistant";

export function PremiumModal({
  onClose,
  initialCycle = "annual",
}: {
  onClose: () => void;
  initialCycle?: BillingCycle;
}) {
  return <SettingsPremiumOffer inline initialCycle={initialCycle} onClose={onClose} />;
}

/** Estado de abertura do modal: `open()` no botão e `modal` no fim do componente. */
export function usePremiumModal(): { open: () => void; modal: ReactNode } {
  const [shown, setShown] = useState(false);
  return { open: () => setShown(true), modal: shown ? <PremiumModal onClose={() => setShown(false)} /> : null };
}
