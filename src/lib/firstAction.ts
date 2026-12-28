import { api } from "./api";
import type { User } from "@shared/types";
import type { OnboardingActionEvent } from "@shared/onboardingActions";
import { readJourney } from "@/features/onboarding/journey";
import { recordOnboardingJourney } from "@/features/onboarding/journeyMetrics";

export type FirstActionKind = "task" | "rhythm" | "note";
export type FirstAction = { kind: FirstActionKind; createdOn?: string; dismissed?: boolean };
const key = (id: string) => `eut:first-action:${id}`;
const memory = new Map<string, string>();
export function firstActionSnapshot(id: string) {
  try {
    return localStorage.getItem(key(id)) ?? memory.get(id) ?? "";
  } catch {
    return memory.get(id) ?? "";
  }
}
export function readFirstAction(id: string): FirstAction | null {
  try {
    const value = JSON.parse(firstActionSnapshot(id));
    return ["task", "rhythm", "note"].includes(value?.kind) ? value : null;
  } catch {
    return null;
  }
}
function save(id: string, value: FirstAction) {
  const json = JSON.stringify(value);
  memory.set(id, json);
  try {
    localStorage.setItem(key(id), json);
  } catch {
    /* guidance also works for this session */
  }
  window.dispatchEvent(new Event("eut:first-action"));
}
export function subscribeFirstAction(callback: () => void) {
  window.addEventListener("eut:first-action", callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener("eut:first-action", callback);
    window.removeEventListener("storage", callback);
  };
}
export function actionMetric(
  user: Pick<User, "product_metrics_enabled"> | null | undefined,
  event: OnboardingActionEvent,
) {
  if (user?.product_metrics_enabled && navigator.onLine)
    void api.post("/metrics/onboarding-action", { event }).catch(() => {});
}
export function chooseFirstAction(user: User, kind: FirstActionKind) {
  save(user.id, { kind });
  actionMetric(user, `chosen_${kind}`);
}
export function dismissFirstAction(id: string) {
  const value = readFirstAction(id);
  if (value) save(id, { ...value, dismissed: true });
}
/** Called only after a domain write succeeds, never from visiting a page or creating a container. */
export function firstActionWritten(user: User | undefined, kind: FirstActionKind, createsContent = true) {
  if (!user) return;
  const value = readFirstAction(user.id);
  if (!value) return;
  const today = new Date().toISOString().slice(0, 10);
  if (value.createdOn) {
    if (value.createdOn < today) actionMetric(user, "meaningful_return");
  } else if (value.kind === kind && createsContent) {
    save(user.id, { ...value, createdOn: today, dismissed: false });
    actionMetric(user, `created_${kind}`);
    const journey = readJourney(user.id);
    if (journey && journey.state !== "completed") {
      void recordOnboardingJourney(user, { event: "first_action_completed", action_kind: kind });
    }
  }
}

export function clearFirstAction(id: string) {
  memory.delete(id);
  try {
    localStorage.removeItem(key(id));
  } catch {
    /* optional metadata */
  }
}
