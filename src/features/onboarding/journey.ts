import { useSyncExternalStore } from "react";

export type JourneyStep = 0 | 1 | 2 | 3;
export type Journey = {
  version: 3;
  step: JourneyStep;
  scene: 0 | 1;
  state: "active" | "paused" | "completed";
  destination?: string;
  actionPath?: string;
  checkoutPending?: boolean;
};
const event = "eut:onboarding-journey";
const memory = new Map<string, string>();
const key = (owner: string) => `eut:onboarding:v3:${owner}`;
// This record contains navigation metadata only. Personal drafts keep their encrypted stores.
export function safeJourneyDestination(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  if (["/", "/rhythm", "/tasks", "/calendar", "/writing", "/areas", "/now", "/finance", "/statistics"].includes(value))
    return value;
  if (/^\/source\/[a-zA-Z0-9_-]{1,100}$/.test(value)) return value;
}
function snapshot(owner: string): string {
  try {
    return localStorage.getItem(key(owner)) ?? memory.get(owner) ?? "";
  } catch {
    return memory.get(owner) ?? "";
  }
}
export function readJourney(owner: string): Journey | null {
  try {
    const value = JSON.parse(snapshot(owner));
    if (
      value.version !== 3 ||
      ![0, 1, 2, 3].includes(value.step) ||
      !["active", "paused", "completed"].includes(value.state)
    )
      return null;
    return {
      version: 3,
      step: value.step,
      scene: value.scene === 1 ? 1 : 0,
      state: value.state,
      destination: safeJourneyDestination(value.destination),
      actionPath: safeJourneyDestination(value.actionPath),
      checkoutPending: value.checkoutPending === true,
    };
  } catch {
    return null;
  }
}
export function saveJourney(owner: string, update: Partial<Omit<Journey, "version">>): Journey {
  const previous = readJourney(owner) ?? { version: 3, step: 0, scene: 0, state: "active" };
  const value: Journey = {
    ...previous,
    ...update,
    version: 3,
    destination: safeJourneyDestination(update.destination ?? previous.destination),
    actionPath: safeJourneyDestination(Object.hasOwn(update, "actionPath") ? update.actionPath : previous.actionPath),
  };
  const json = JSON.stringify(value);
  memory.set(owner, json);
  try {
    localStorage.setItem(key(owner), json);
  } catch {
    /* Session fallback. */
  }
  window.dispatchEvent(new Event(event));
  return value;
}
function subscribe(callback: () => void) {
  window.addEventListener(event, callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener(event, callback);
    window.removeEventListener("storage", callback);
  };
}
export function useJourney(owner: string) {
  useSyncExternalStore(
    subscribe,
    () => snapshot(owner),
    () => "",
  );
  return owner ? readJourney(owner) : null;
}

/** An unfinished introduction never exposes the application's general navigation. */
export function onboardingRouteMode(path: string, journey: Journey | null): "app" | "journey" | "action" | "redirect" {
  if (path === "/onboarding") return "journey";
  if (!journey || journey.state === "completed") return "app";
  const action = journey.actionPath;
  if (action && path === action) return "action";
  // Creating a habit or a tool opens its real receipt in the same guided action.
  if ((action === "/rhythm" || action === "/areas") && /^\/source\/[a-zA-Z0-9_-]{1,100}$/.test(path)) return "action";
  if (action === "/areas" && /^\/areas\/[a-zA-Z0-9_-]{1,100}$/.test(path)) return "action";
  return "redirect";
}
