/**
 * Return paths after signing in, verifying an email or resetting a password: only paths on this site, so a crafted
 * link can't send people elsewhere. Shared by the screens and the server, so it has no "use client" or server-only.
 */

const ORIGIN = "http://same-origin.invalid";

/**
 * The path when it stays on this site, or undefined. Browsers drop tabs and newlines in URLs and read a backslash as a
 * slash, so "/\t/evil.example" or "/\\evil.example" would leave the site: any control character or backslash is refused,
 * and what's left must resolve to this origin.
 */
export function sameOriginPath(path: string | null | undefined): string | undefined {
  if (typeof path !== "string" || !path.startsWith("/")) return undefined;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return undefined;
  try {
    return new URL(path, ORIGIN).origin === ORIGIN ? path : undefined;
  } catch {
    return undefined;
  }
}
