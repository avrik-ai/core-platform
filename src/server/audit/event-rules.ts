/**
 * The rules for a module event's details (feature 011, research R5). The same rules, in the same order and with the
 * same reasons, are in go/authz/events.go and python/src/avrik_core_platform/authz/_events.py, and the shared
 * fixtures in go/authz/testdata/events.json hold all three to them.
 *
 * In order: the details must be a JSON object of JSON values; its canonical form (compact, keys sorted at every
 * level, UTF-8) at most 16,384 bytes; at most 5 levels deep; then, walking keys in sorted order, every field name 1
 * to 100 characters and not named like a secret, and no string value holding a credential. The first problem found
 * is the reason.
 */

import "server-only";

export const MAX_DETAILS_BYTES = 16_384;
export const MAX_DETAILS_DEPTH = 5;
export const MAX_FIELD_NAME = 100;

const SENSITIVE_ANYWHERE = new Set(["secret", "secrets", "password", "passwords", "passwd", "hash", "credential"]);
const SENSITIVE_LAST = new Set(["key", "keys", "token", "tokens", "credentials"]);

/** Whether a field's name says it holds key material: `secret`, `apiKey`, `token_hash`, `emailKey`... */
export function sensitiveName(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (words.length === 0) return false;
  return words.some((word) => SENSITIVE_ANYWHERE.has(word)) || SENSITIVE_LAST.has(words.at(-1) as string);
}

/** API keys, service account keys, SCIM tokens and backend credentials (src/server/auth/credentials.ts). */
const PLATFORM_CREDENTIAL = /(^|[^A-Za-z0-9_])(acp|acb|scim)_[a-z0-9]{8}_[A-Za-z0-9]{32}($|[^A-Za-z0-9])/;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
/** Three base64url segments; a signed token's first decodes to a JSON object with "alg". */
const TOKEN_SHAPE = /(^|[^A-Za-z0-9_.-])([A-Za-z0-9_-]{4,})\.([A-Za-z0-9_-]{4,})\.([A-Za-z0-9_-]*)/g;

function isTokenHeader(segment: string): boolean {
  if (segment.length % 4 === 1) return false;
  try {
    const header: unknown = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
    return (
      typeof header === "object" &&
      header !== null &&
      !Array.isArray(header) &&
      typeof (header as Record<string, unknown>).alg === "string"
    );
  } catch {
    return false;
  }
}

/** Whether a string holds a platform credential, a signed token or a private key block. */
export function looksLikeCredential(value: string): boolean {
  if (PLATFORM_CREDENTIAL.test(value) || PRIVATE_KEY.test(value)) return true;
  for (const match of value.matchAll(TOKEN_SHAPE)) {
    if (isTokenHeader(match[2] as string)) return true;
  }
  return false;
}

type Json = null | boolean | number | string | Json[] | { [name: string]: Json };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** A key-sorted copy of a JSON value, or null when something in it isn't one. */
function canonical(value: unknown): { ok: true; value: Json } | { ok: false } {
  if (value === null || typeof value === "boolean" || typeof value === "string") return { ok: true, value };
  if (typeof value === "number") return Number.isFinite(value) ? { ok: true, value } : { ok: false };
  if (Array.isArray(value)) {
    const items: Json[] = [];
    for (const item of value) {
      const result = canonical(item);
      if (!result.ok) return result;
      items.push(result.value);
    }
    return { ok: true, value: items };
  }
  if (isPlainObject(value)) {
    const sorted: { [name: string]: Json } = {};
    for (const name of Object.keys(value).sort(compareNames)) {
      const result = canonical(value[name]);
      if (!result.ok) return result;
      sorted[name] = result.value;
    }
    return { ok: true, value: sorted };
  }
  return { ok: false };
}

/** Code-point order, as Go and Python sort strings (JavaScript's default sort compares UTF-16 units). */
function compareNames(a: string, b: string): number {
  const left = [...a];
  const right = [...b];
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const difference = (left[index] as string).codePointAt(0)! - (right[index] as string).codePointAt(0)!;
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
}

/**
 * The canonical text: compact JSON with object keys in code-point order at every level. Written out here rather than
 * with JSON.stringify of a sorted copy, because JavaScript objects list integer-like keys ("9", "10") first whatever
 * order they were added in. Strings are escaped as JSON.stringify escapes them: `"`, `\`, \b \f \n \r \t, other
 * characters below U+0020 as \u00xx, and everything else as UTF-8.
 */
export function canonicalJson(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const names = Object.keys(value).sort(compareNames);
    return `{${names.map((name) => `${JSON.stringify(name)}:${canonicalJson(value[name] as Json)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function depthOf(value: Json): number {
  if (Array.isArray(value)) return 1 + Math.max(0, ...value.map(depthOf));
  if (value !== null && typeof value === "object") return 1 + Math.max(0, ...Object.values(value).map(depthOf));
  return 0;
}

function walk(value: Json, path: string): string | null {
  if (typeof value === "string")
    return looksLikeCredential(value) ? `${path}: the value looks like a credential` : null;
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const problem = walk(item, `${path}[${index}]`);
      if (problem) return problem;
    }
    return null;
  }
  if (value !== null && typeof value === "object") {
    for (const name of Object.keys(value).sort(compareNames)) {
      const inner = `${path}.${name}`;
      if ([...name].length < 1 || [...name].length > MAX_FIELD_NAME)
        return `${inner}: names must be 1 to ${MAX_FIELD_NAME} characters`;
      if (sensitiveName(name)) return `${inner}: the name looks like a secret`;
      const problem = walk(value[name] as Json, inner);
      if (problem) return problem;
    }
  }
  return null;
}

export type DetailsCheck =
  | { problem: null; details: Record<string, Json>; canonical: string }
  | { problem: string; details?: undefined; canonical?: undefined };

/** Checks a module event's details. Omitted details are `{}`. */
export function checkDetails(details: unknown): DetailsCheck {
  if (details === undefined) return { problem: null, details: {}, canonical: "{}" };
  if (!isPlainObject(details)) return { problem: "details must be an object" };
  const result = canonical(details);
  if (!result.ok) return { problem: "details must hold only JSON values" };
  const sorted = result.value as Record<string, Json>;
  const text = canonicalJson(sorted);
  if (Buffer.byteLength(text, "utf8") > MAX_DETAILS_BYTES)
    return { problem: `details are larger than ${MAX_DETAILS_BYTES} bytes` };
  if (depthOf(sorted) > MAX_DETAILS_DEPTH)
    return { problem: `details are nested more than ${MAX_DETAILS_DEPTH} levels` };
  const problem = walk(sorted, "details");
  if (problem) return { problem };
  return { problem: null, details: sorted, canonical: text };
}
