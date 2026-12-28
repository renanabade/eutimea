import { describe, expect, it } from "vitest";
import { assistantStatusRefreshInterval, type AssistantStatus } from "../src/lib/assistant";

const legacy = {
  access: true,
  entitlement: true,
  trial_remaining: 0,
  onboarding_complete: true,
  email_verified: true,
  durable: false,
} satisfies AssistantStatus;

describe("assistant rollout status refresh", () => {
  it("keeps checking while the open panel still has the legacy rollout state", () => {
    expect(assistantStatusRefreshInterval(legacy)).toBe(10_000);
  });

  it("stops polling after the durable assistant is active", () => {
    expect(assistantStatusRefreshInterval({ ...legacy, durable: true })).toBe(false);
  });
});
