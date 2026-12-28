import { api } from "@/lib/api";
import type { OnboardingJourneyMetric } from "@shared/onboardingJourneyMetrics";
import type { User } from "@shared/types";

const inFlight = new Map<string, Set<string>>();

/** Best effort, owner-scoped, no offline queue. Server authorization and opt-out remain authoritative. */
export async function recordOnboardingJourney(
  user: Pick<User, "id" | "product_metrics_enabled"> | null | undefined,
  event: OnboardingJourneyMetric,
) {
  if (!user?.id) return;
  if (!user.product_metrics_enabled) {
    inFlight.delete(user.id);
    return;
  }
  if (!navigator.onLine) return;
  const identity = `${event.event}:${"action_kind" in event ? event.action_kind : "none"}`;
  const pending = inFlight.get(user.id) ?? new Set<string>();
  if (pending.has(identity)) return;
  pending.add(identity);
  inFlight.set(user.id, pending);
  try {
    await api.post("/metrics/onboarding-journey", event);
  } catch {
    /* metrics never interrupt the domain action */
  } finally {
    pending.delete(identity);
    if (!pending.size) inFlight.delete(user.id);
  }
}
