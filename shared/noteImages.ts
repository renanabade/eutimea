// shared/noteImages.ts: private Notebook images (CONTRACTS.md §20). Common contract.
import { z } from "zod";

export const NOTE_IMAGE_MIMES = ["image/webp", "image/jpeg", "image/png"] as const;
/** Bytes of an image after being reduced on the device. */
export const NOTE_IMAGE_MAX_BYTES = 1_200_000;
/** Total images per notebook owner account. */
export const NOTE_IMAGE_QUOTA_BYTES = 100_000_000;
/** Size of each base64 chunk before encryption (D1 rejects statements above ~100 KB). */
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
