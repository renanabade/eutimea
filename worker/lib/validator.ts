// worker/lib/validator.ts — o zValidator das rotas, com o corpo de 400 de sempre.
// No zod 4 `issues` deixou de ser enumerável, então o ZodError serializado chegaria sem ele. O
// cliente (inclusive apps instalados) lê o código em error.issues[0].message (src/lib/api.ts).
import { zValidator as honoZodValidator } from "@hono/zod-validator";
import type { ValidationTargets } from "hono";
import type { z } from "zod";

export const zValidator = <T extends z.ZodType, Target extends keyof ValidationTargets>(target: Target, schema: T) =>
  honoZodValidator(target, schema, (result, c) => {
    if (!result.success)
      return c.json({ success: false, error: { issues: result.error.issues, name: "ZodError" } }, 400);
  });
