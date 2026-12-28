import { useEffect } from "react";
import type { ProductMetricEvent } from "@shared/productMetrics";
import { ASSISTANT_MUTATION_CONFIRMED_EVENT } from "./assistant";
import { api } from "./api";
import { useAuth } from "./auth";
import { useLocalSession } from "./sessionMode";

export async function recordProductMetric(event: ProductMetricEvent, occurrenceId?: string): Promise<void> {
  if (!navigator.onLine) return;
  await api.post("/metrics/event", { event, ...(occurrenceId ? { occurrence_id: occurrenceId } : {}) }).catch(() => {});
}

/** Paywall seen (#74): one per mount; the Worker deduplicates per day and respects the opt-out. */
export function usePaywallView(): void {
  useEffect(() => {
    void recordProductMetric("paywall_view");
  }, []);
}

/** Return and receipt events; no listeners when the person turns collection off. */
export function ProductMetricsBridge({ enabled }: { enabled: boolean }) {
  useEffect(() => {
    if (!enabled) return;
    const resume = () => {
      void recordProductMetric("resume");
    };
    const visible = () => {
      if (document.visibilityState === "visible") resume();
    };
    const receipt = (event: Event) => {
      const occurrenceId = (event as Event & { occurrenceId?: string }).occurrenceId;
      if (occurrenceId) void recordProductMetric("receipt", occurrenceId);
    };
    window.addEventListener("online", resume);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener(ASSISTANT_MUTATION_CONFIRMED_EVENT, receipt);
    return () => {
      window.removeEventListener("online", resume);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener(ASSISTANT_MUTATION_CONFIRMED_EVENT, receipt);
    };
  }, [enabled]);
  return null;
}

/** Today with content is the observable proof of first value, return and useful comeback. */
export function ProductValueMetrics() {
  const { data: user } = useAuth();
  const local = useLocalSession();
  useEffect(() => {
    if (!user?.product_metrics_enabled || local) return;
    void recordProductMetric("first_value");
    void recordProductMetric("rediscovery");
    void recordProductMetric("meaningful_return");
  }, [local, user?.id, user?.product_metrics_enabled]);
  return null;
}
