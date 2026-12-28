import { z } from "zod";

// Separate v2 contract: a visited screen or an empty container is not a creation.
export const ONBOARDING_ACTION_EVENTS = [
  "started",
  "chosen_task",
  "chosen_rhythm",
  "chosen_note",
  "chosen_tools",
  "skipped",
  "created_task",
  "created_rhythm",
  "created_note",
  "meaningful_return",
] as const;
export type OnboardingActionEvent = (typeof ONBOARDING_ACTION_EVENTS)[number];
export const onboardingActionSchema = z.object({ event: z.enum(ONBOARDING_ACTION_EVENTS) }).strict();
