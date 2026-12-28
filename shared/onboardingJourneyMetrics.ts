import { z } from "zod";

export const journeyActionKinds = [
  "task",
  "rhythm",
  "calendar_event",
  "calendar_import",
  "google_calendar",
  "note",
  "tool",
  "area",
] as const;
const action = z.enum(journeyActionKinds);
export const onboardingJourneyMetricSchema = z.discriminatedUnion("event", [
  z.object({ event: z.enum(["first_action_entered", "first_action_completed"]), action_kind: action }).strict(),
  z
    .object({
      event: z.enum([
        "journey_started",
        "step_known",
        "step_configure",
        "step_begin",
        "step_premium",
        "continued_free",
        "journey_finished",
        "checkout_started",
      ]),
    })
    .strict(),
]);
export type OnboardingJourneyMetric = z.infer<typeof onboardingJourneyMetricSchema>;
