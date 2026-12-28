import { z } from "zod";

export const PRODUCT_METRIC_EVENTS = [
  "first_value",
  "rediscovery",
  "meaningful_return",
  "resume",
  "receipt",
  "reminder_delivery",
  // Funnel and retention (#74). app_open and first_item_created are written by the Worker.
  "app_open",
  "first_item_created",
  "paywall_view",
  "checkout_start",
  "reminder_opt_in",
] as const;

export type ProductMetricEvent = (typeof PRODUCT_METRIC_EVENTS)[number];

export const productMetricEventSchema = z
  .object({
    event: z.enum(PRODUCT_METRIC_EVENTS),
    occurrence_id: z.string().uuid().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.event === "receipt" && !value.occurrence_id) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["occurrence_id"], message: "required" });
    }
  });
