/**
 * Uploaded profile pictures and org logos (specs/005-orgs-users-teams-apps/research.md R13). The type is read from the
 * bytes, never from the upload's name or header, and SVG is refused because it can carry script. Images are served
 * only through signed links that expire, issued inside responses already authorized to show that person or org
 * (constitution Principle II).
 */
import "server-only";

import { eq } from "drizzle-orm";

import type { CorePlatformDatabase } from "../../db/migrate";
import type { IMAGE_KINDS, IMAGE_TYPES } from "../../db/schema/constants";
import { images } from "../../db/schema/directory";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const IMAGE_MAX_BYTES = 524_288;
/** How long a signed link works. */
export const IMAGE_LINK_SECONDS = 3600;
/** What users.image and orgs logos hold for an uploaded picture: a reference, never a URL (research R13). */
export const IMAGE_REF_PREFIX = "core-platform:image/";

export type ImageType = (typeof IMAGE_TYPES)[number];

const startsWith = (bytes: Uint8Array, prefix: number[], offset = 0) =>
  bytes.length >= offset + prefix.length && prefix.every((value, index) => bytes[offset + index] === value);
const ascii = (text: string) => [...text].map((character) => character.charCodeAt(0));

/** The image's type from its first bytes, or null for anything else, including files over 512 KB. */
export function sniffImage(bytes: Uint8Array): ImageType | null {
  if (bytes.length === 0 || bytes.length > IMAGE_MAX_BYTES) return null;
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) return "image/webp";
  return null;
}

/** Stores an image after sniffing it. Throws "invalid" through the caller when the bytes aren't an allowed image. */
export async function storeImage(
  tx: CorePlatformDatabase,
  input: { kind: (typeof IMAGE_KINDS)[number]; userId?: string; orgId?: string; bytes: Uint8Array },
): Promise<{ id: string; contentType: ImageType } | null> {
  const contentType = sniffImage(input.bytes);
  if (!contentType) return null;
  const [row] = await tx
    .insert(images)
    .values({
      kind: input.kind,
      userId: input.userId ?? null,
      orgId: input.orgId ?? null,
      contentType,
      bytes: input.bytes,
      sha256: createHash("sha256").update(input.bytes).digest("hex"),
    })
    .returning({ id: images.id });
  return row ? { id: row.id, contentType } : null;
}

export async function deleteImage(tx: CorePlatformDatabase, id: string | null | undefined) {
  if (id) await tx.delete(images).where(eq(images.id, id));
}

function signature(secret: string, id: string, exp: number): string {
  return createHmac("sha256", secret).update(`core-platform:image:${id}:${exp}`).digest("base64url");
}

/** A link to the image that works for IMAGE_LINK_SECONDS. */
export function signImageUrl(secret: string, baseURL: string, id: string, now = new Date()): string {
  const exp = Math.floor(now.getTime() / 1000) + IMAGE_LINK_SECONDS;
  const url = new URL(`/api/core-platform/v1/images/${encodeURIComponent(id)}`, baseURL);
  url.searchParams.set("exp", String(exp));
  url.searchParams.set("sig", signature(secret, id, exp));
  return url.toString();
}

export function verifyImageSignature(secret: string, id: string, exp: number, sig: string, now = new Date()): boolean {
  if (!Number.isInteger(exp) || exp * 1000 <= now.getTime()) return false;
  const expected = Buffer.from(signature(secret, id, exp));
  const actual = Buffer.from(sig);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** users.image as a browser can use it: a signed link for an uploaded picture, other URLs unchanged. */
export function pictureUrl(secret: string, baseURL: string, image: string | null | undefined): string | null {
  if (!image) return null;
  if (image.startsWith(IMAGE_REF_PREFIX)) return signImageUrl(secret, baseURL, image.slice(IMAGE_REF_PREFIX.length));
  return /^https?:\/\//.test(image) ? image : null;
}

/** GET /images/{id}?exp=&sig=: the bytes, or 404 for an expired, tampered or unknown link. */
export async function serveImage(db: CorePlatformDatabase, secret: string, id: string, url: URL): Promise<Response> {
  const exp = Number(url.searchParams.get("exp"));
  const sig = url.searchParams.get("sig") ?? "";
  const notFound = () =>
    Response.json({ error: "not_found" }, { status: 404, headers: { "cache-control": "no-store" } });
  if (!/^[0-9a-f-]{36}$/.test(id) || !verifyImageSignature(secret, id, exp, sig)) return notFound();
  const [row] = await db
    .select({ bytes: images.bytes, contentType: images.contentType })
    .from(images)
    .where(eq(images.id, id));
  if (!row) return notFound();
  const maxAge = Math.max(0, exp - Math.floor(Date.now() / 1000));
  return new Response(Buffer.from(row.bytes), {
    headers: {
      "content-type": row.contentType,
      "cache-control": `private, max-age=${maxAge}`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'",
    },
  });
}
