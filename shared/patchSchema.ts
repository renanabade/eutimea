import { z } from "zod";

/** `.partial()` para PATCH. No zod 4 o `.partial()` mantém os `.default()`: um campo omitido
 *  voltaria ao padrão e apagaria o valor salvo (ex.: category_ids: [] tira todas as Áreas). */
export function patchSchema<T extends z.ZodRawShape, C extends z.core.$ZodObjectConfig>(schema: z.ZodObject<T, C>) {
  const shape = Object.fromEntries(
    Object.entries(schema.shape).map(([key, value]) => [key, value instanceof z.ZodDefault ? value.unwrap() : value]),
  );
  return schema.extend(shape).partial() as unknown as ReturnType<z.ZodObject<T, C>["partial"]>;
}
