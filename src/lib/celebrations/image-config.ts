export const CELEBRATION_IMAGE_BUCKET = "imagenes-cumpleanos";
export const MAX_CELEBRATION_IMAGE_BYTES = 3 * 1024 * 1024;
export const CELEBRATION_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const imageUrlPattern = new RegExp(`^/api/celebrations/(${UUID})/image\\?v=(${UUID})$`, "i");

export function celebrationImageUrl(id: string, version: string): string {
  return `/api/celebrations/${id}/image?v=${version}`;
}

/** Only resolve files owned by this celebration; never accept arbitrary storage paths. */
export function celebrationImagePath(id: string, url: string | null): string | null {
  const match = url?.match(imageUrlPattern);
  return match && match[1] === id ? `${id}/${match[2]}.webp` : null;
}
