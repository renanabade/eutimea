// src/features/writing/imageUpload.ts: prepares the image on the device before uploading (CONTRACTS §20): reduces
// it to at most 1600 px on the longer side and re-encodes it as WebP (or JPEG, if the browser cannot do WebP),
// stripping EXIF and location along the way. The server receives only the already reduced bytes.
import { NOTE_IMAGE_MAX_BYTES, type NoteImageUpload } from "@shared/noteImages";

const MAX_SIDE = 1600;

async function encode(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), type, quality));
}

export async function prepareNoteImage(file: File): Promise<NoteImageUpload> {
  if (!file.type.startsWith("image/")) throw new Error("not_image");
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  let blob: Blob | null = null;
  for (const quality of [0.82, 0.7, 0.55]) {
    blob = await encode(canvas, "image/webp", quality);
    if (!blob || blob.type !== "image/webp") blob = await encode(canvas, "image/jpeg", quality);
    if (blob && blob.size <= NOTE_IMAGE_MAX_BYTES) break;
  }
  if (!blob || blob.size > NOTE_IMAGE_MAX_BYTES) throw new Error("too_large");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { mime: blob.type === "image/webp" ? "image/webp" : "image/jpeg", data: btoa(binary) };
}
