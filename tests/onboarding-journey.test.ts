import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  onboardingRouteMode,
  readJourney,
  safeJourneyDestination,
  saveJourney,
} from "../src/features/onboarding/journey";

describe("account-scoped onboarding navigation", () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    vi.stubGlobal("window", new EventTarget());
  });
  afterEach(() => vi.unstubAllGlobals());
  it("resumes one account without exposing another account's state", () => {
    saveJourney("alice-test", { step: 2, state: "paused", destination: "/calendar" });
    expect(readJourney("alice-test")?.destination).toBe("/calendar");
    expect(readJourney("bob-test")).toBeNull();
  });
  it("only retains internal, content-free destinations", () => {
    for (const path of [
      "https://example.com",
      "//example.com",
      "/tasks?title=private",
      "/source/../../settings",
      "/writing#private",
    ])
      expect(safeJourneyDestination(path)).toBeUndefined();
    expect(safeJourneyDestination("/source/source-123")).toBe("/source/source-123");
  });
  it("rejects malformed or future state and never stores payment entitlement", () => {
    localStorage.setItem("eut:onboarding:v3:invalid-test", JSON.stringify({ version: 3, step: 9, state: "active" }));
    expect(readJourney("invalid-test")).toBeNull();
    saveJourney("payment-test", { step: 3, checkoutPending: true });
    expect(readJourney("payment-test")).not.toHaveProperty("premium");
  });
  it("retains the optional action separately from the destination after onboarding", () => {
    saveJourney("action-test", { step: 2, destination: "/tasks", actionPath: "/tasks" });
    expect(readJourney("action-test")?.actionPath).toBe("/tasks");
    saveJourney("action-test", { actionPath: undefined });
    expect(readJourney("action-test")?.actionPath).toBeUndefined();
    expect(readJourney("action-test")?.destination).toBe("/tasks");
  });
  it("does not restore external or content-bearing action paths", () => {
    localStorage.setItem(
      "eut:onboarding:v3:unsafe-action",
      JSON.stringify({ version: 3, step: 2, state: "active", actionPath: "/tasks?title=private" }),
    );
    expect(readJourney("unsafe-action")?.actionPath).toBeUndefined();
  });
  it("keeps unfinished and legacy paused introductions out of the app", () => {
    for (const state of ["active", "paused"] as const) {
      const journey = saveJourney(`route-${state}`, { state, destination: "/tasks" });
      expect(onboardingRouteMode("/onboarding", journey)).toBe("journey");
      for (const path of ["/", "/settings", "/tasks", "/statistics"])
        expect(onboardingRouteMode(path, journey)).toBe("redirect");
    }
  });
  it("allows the chosen action and its receipt without opening unrelated app areas", () => {
    const journey = saveJourney("route-action", { state: "active", actionPath: "/rhythm" });
    expect(onboardingRouteMode("/rhythm", journey)).toBe("action");
    expect(onboardingRouteMode("/source/new-habit", journey)).toBe("action");
    expect(onboardingRouteMode("/settings", journey)).toBe("redirect");
    expect(onboardingRouteMode("/tasks", journey)).toBe("redirect");
    const returned = saveJourney("route-action", { actionPath: undefined });
    expect(onboardingRouteMode("/source/new-habit", returned)).toBe("redirect");
  });
  it("releases navigation only after completion and preserves existing accounts", () => {
    const completed = saveJourney("route-completed", { state: "completed", actionPath: "/tasks" });
    expect(onboardingRouteMode("/tasks", completed)).toBe("app");
    expect(onboardingRouteMode("/settings", completed)).toBe("app");
    expect(onboardingRouteMode("/onboarding", completed)).toBe("journey");
    expect(onboardingRouteMode("/settings", null)).toBe("app");
  });
});
