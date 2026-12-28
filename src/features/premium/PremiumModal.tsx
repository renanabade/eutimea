// src/features/premium/PremiumModal.tsx: the premium plan opened in context (Progress, Statistics, streak
// milestone), without taking the person to Settings. On the web it is the Settings offer with annual preselected;
// in the native app the same window shows only the store purchase (NativePremiumCheckout).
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

/** Modal open state: `open()` on the button and `modal` at the end of the component. */
export function usePremiumModal(): { open: () => void; modal: ReactNode } {
  const [shown, setShown] = useState(false);
  return { open: () => setShown(true), modal: shown ? <PremiumModal onClose={() => setShown(false)} /> : null };
}
