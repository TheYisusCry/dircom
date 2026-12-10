import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { normalizeCelebrationImage } from "../src/lib/celebrations/normalize-image.ts";
import {
  celebrationImagePath, celebrationImageUrl, MAX_CELEBRATION_IMAGE_BYTES,
} from "../src/lib/celebrations/image-config.ts";

const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const version = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

test("la imagen solo se resuelve para la celebración propietaria", () => {
  const url = celebrationImageUrl(id, version);
  assert.equal(celebrationImagePath(id, url), `${id}/${version}.webp`);
  for (const invalid of [null, "", "/images/celebration.jpg", "https://example.com/image.webp",
    `/api/celebrations/${id}/image?v=../../other`, `${url}&extra=1`, celebrationImageUrl(version, id),
  ]) assert.equal(celebrationImagePath(id, invalid), null);
});

test("sin archivo no se reemplaza la imagen existente", async () => {
  assert.equal(await normalizeCelebrationImage(null), null);
  assert.equal(await normalizeCelebrationImage(new File([], "")), null);
});

test("JPEG, PNG y WebP se convierten a WebP sin recortar ni agrandar", async () => {
  for (const [format, mime] of [["jpeg", "image/jpeg"], ["png", "image/png"], ["webp", "image/webp"]]) {
    const buffer = await sharp({ create: { width: 80, height: 40, channels: 3, background: "green" } })
      .toFormat(format).withMetadata({ exif: { IFD0: { Artist: "Private metadata" } } }).toBuffer();
    const output = await normalizeCelebrationImage(new File([buffer], `image.${format}`, { type: mime }));
    const metadata = await sharp(output).metadata();
    assert.equal(metadata.format, "webp");
    assert.equal(metadata.width, 80);
    assert.equal(metadata.height, 40);
    assert.equal(metadata.exif, undefined);
  }
});

test("imágenes grandes conservan la proporción y respetan el tamaño de presentación", async () => {
  const buffer = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: "green" } }).png().toBuffer();
  const output = await normalizeCelebrationImage(new File([buffer], "large.png", { type: "image/png" }));
  const metadata = await sharp(output).metadata();
  assert.equal(metadata.width, 1600);
  assert.equal(metadata.height, 800);
});

test("rechaza archivos que exceden el límite, tipos no admitidos y contenido falso", async () => {
  await assert.rejects(normalizeCelebrationImage(new File([new Uint8Array(MAX_CELEBRATION_IMAGE_BYTES + 1)], "large.png", { type: "image/png" })), /hasta 3 MB/);
  await assert.rejects(normalizeCelebrationImage(new File(["<svg/>"], "image.svg", { type: "image/svg+xml" })), /JPEG, PNG o WebP/);
  await assert.rejects(normalizeCelebrationImage(new File(["not an image"], "fake.jpg", { type: "image/jpeg" })), /archivo JPEG, PNG o WebP válido/);
});
