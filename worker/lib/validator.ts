// worker/lib/validator.ts: the routes' zValidator, with the usual 400 body. In zod 4 `issues` is no longer
// enumerable, so the serialized ZodError would arrive without it. The client (including installed apps) reads the
// code in error.issues[0].message (src/lib/api.ts).
import { zValidator as honoZodValidator } from "@hono/zod-validator";
import type { ValidationTargets } from "hono";
import type { z } from "zod";

export const zValidator = <T extends z.ZodType, Target extends keyof ValidationTargets>(target: Target, schema: T) =>
  honoZodValidator(target, schema, (result, c) => {
    if (!result.success)
      return c.json({ success: false, error: { issues: result.error.issues, name: "ZodError" } }, 400);
  });
