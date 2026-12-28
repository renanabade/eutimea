import { z } from "zod";

/**
 * `.partial()` for PATCH. In zod 4 `.partial()` keeps the `.default()`s: an omitted field
 *  would revert to the default and erase the saved value (e.g. category_ids: [] removes all Areas).
 */
export function patchSchema<T extends z.ZodRawShape, C extends z.core.$ZodObjectConfig>(schema: z.ZodObject<T, C>) {
  const shape = Object.fromEntries(
    Object.entries(schema.shape).map(([key, value]) => [key, value instanceof z.ZodDefault ? value.unwrap() : value]),
  );
  return schema.extend(shape).partial() as unknown as ReturnType<z.ZodObject<T, C>["partial"]>;
}
