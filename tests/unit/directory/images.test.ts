// @vitest-environment node
/**
 * Uploaded pictures (005 task T007, research R13): the type comes from the bytes, and links are signed and expire.
 */
import { describe, expect, it } from "vitest";

import {
  IMAGE_MAX_BYTES,
  IMAGE_REF_PREFIX,
  signImageUrl,
  sniffImage,
  verifyImageSignature,
} from "../../../src/server/directory/images.ts";

const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const webp = Uint8Array.from([...Buffer.from("RIFF"), 0x24, 0, 0, 0, ...Buffer.from("WEBPVP8 ")]);
const SECRET = "test-secret-that-is-at-least-32-characters-long";
const BASE = "http://localhost:3100";

describe("image type sniffing", () => {
  it("recognizes PNG, JPEG and WebP from their first bytes", () => {
    expect(sniffImage(png)).toBe("image/png");
    expect(sniffImage(jpeg)).toBe("image/jpeg");
    expect(sniffImage(webp)).toBe("image/webp");
  });

  it("refuses SVG, GIF, text and files that are too large", () => {
    expect(sniffImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(sniffImage(new TextEncoder().encode("GIF89a......"))).toBeNull();
    expect(sniffImage(new TextEncoder().encode("hello, I am a png"))).toBeNull();
    expect(sniffImage(new Uint8Array(0))).toBeNull();
    const big = new Uint8Array(IMAGE_MAX_BYTES + 1);
    big.set(png);
    expect(sniffImage(big)).toBeNull();
    const fits = new Uint8Array(IMAGE_MAX_BYTES);
    fits.set(png);
    expect(sniffImage(fits)).toBe("image/png");
  });
});

describe("signed image links", () => {
  const now = new Date("2026-11-10T12:00:00Z");

  it("verifies its own links until they expire", () => {
    const url = new URL(signImageUrl(SECRET, BASE, "img-1", now));
    expect(url.pathname).toBe("/api/core-platform/v1/images/img-1");
    const exp = Number(url.searchParams.get("exp"));
    expect(exp).toBe(Math.floor(now.getTime() / 1000) + 3600);
    const sig = url.searchParams.get("sig") ?? "";
    expect(verifyImageSignature(SECRET, "img-1", exp, sig, now)).toBe(true);
    expect(verifyImageSignature(SECRET, "img-1", exp, sig, new Date(exp * 1000 + 1000))).toBe(false);
  });

  it("refuses tampered signatures, other images' signatures and other secrets", () => {
    const url = new URL(signImageUrl(SECRET, BASE, "img-1", now));
    const exp = Number(url.searchParams.get("exp"));
    const sig = url.searchParams.get("sig") ?? "";
    const other = new URL(signImageUrl(SECRET, BASE, "img-2", now)).searchParams.get("sig") ?? "";
    expect(verifyImageSignature(SECRET, "img-1", exp, `${sig.slice(0, -1)}A`, now)).toBe(false);
    expect(verifyImageSignature(SECRET, "img-1", exp, other, now)).toBe(false);
    expect(verifyImageSignature(SECRET, "img-1", exp + 60, sig, now)).toBe(false);
    expect(verifyImageSignature("another-secret-that-is-at-least-32-chars", "img-1", exp, sig, now)).toBe(false);
    expect(verifyImageSignature(SECRET, "img-1", exp, "", now)).toBe(false);
  });

  it("names stored pictures with a reference that isn't a URL", () => {
    expect(IMAGE_REF_PREFIX).toBe("core-platform:image/");
  });
});
