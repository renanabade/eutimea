import { z } from "zod";

export const ONBOARDING_METRIC_EVENTS = [
  "started",
  "areas_viewed",
  "rhythm_viewed",
  "tasks_viewed",
  "setup_started",
  "setup_completed",
  "first_interaction",
  "offer_viewed",
  "checkout_started",
  "checkout_failed",
  "finished",
  "skipped",
] as const;
export type OnboardingMetricEvent = (typeof ONBOARDING_METRIC_EVENTS)[number];
export const onboardingMetricSchema = z.object({ event: z.enum(ONBOARDING_METRIC_EVENTS) }).strict();
