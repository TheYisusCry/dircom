import sharp from "sharp";
import { CELEBRATION_IMAGE_TYPES, MAX_CELEBRATION_IMAGE_BYTES } from "./image-config.ts";

export async function normalizeCelebrationImage(file: File | null): Promise<Buffer | null> {
  if (!file || file.size === 0) return null;
  if (file.size > MAX_CELEBRATION_IMAGE_BYTES || !CELEBRATION_IMAGE_TYPES.includes(file.type)) {
    throw new Error("La imagen debe ser JPEG, PNG o WebP y pesar hasta 3 MB.");
  }
  try {
    const image = sharp(Buffer.from(await file.arrayBuffer()), {
      limitInputPixels: 20_000_000,
      animated: false,
    });
    const metadata = await image.metadata();
    if (!["jpeg", "png", "webp"].includes(metadata.format ?? "") || (metadata.pages ?? 1) > 1) {
      throw new Error("Invalid image");
    }
    return await image
      .rotate()
      .resize(1600, 1200, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: 85 })
      .toBuffer();
  } catch {
    throw new Error("No se pudo leer la imagen. Usa un archivo JPEG, PNG o WebP válido.");
  }
}
