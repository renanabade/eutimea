// shared/noteImages.ts — imagens privadas do Caderno (CONTRACTS.md §20). Contrato comum.
import { z } from "zod";

export const NOTE_IMAGE_MIMES = ["image/webp", "image/jpeg", "image/png"] as const;
/** Bytes de uma imagem depois de reduzida no aparelho. */
export const NOTE_IMAGE_MAX_BYTES = 1_200_000;
/** Total de imagens por conta dona do caderno. */
export const NOTE_IMAGE_QUOTA_BYTES = 100_000_000;
/** Tamanho de cada pedaço em base64 antes da cifra (o D1 recusa instruções acima de ~100 KB). */
export const NOTE_IMAGE_CHUNK = 48_000;

export const noteImageUploadSchema = z
  .object({
    mime: z.enum(NOTE_IMAGE_MIMES),
    data: z
      .string()
      .min(4)
      .max(Math.ceil(NOTE_IMAGE_MAX_BYTES / 3) * 4)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  })
  .strict();
export type NoteImageUpload = z.infer<typeof noteImageUploadSchema>;

export const noteImageUrl = (id: string) => `/api/writing/images/${encodeURIComponent(id)}`;
