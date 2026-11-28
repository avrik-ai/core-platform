/**
 * Return paths after signing in, verifying an email or resetting a password: only paths on this site, so a crafted
 * link can't send people elsewhere. Shared by the screens and the server, so it has no "use client" or server-only.
 */

const ORIGIN = "http://same-origin.invalid";

/**
 * The path when it stays on this site, or undefined. Browsers drop tabs and newlines in URLs and read a backslash as a
 * slash, so "/\t/evil.example" or "/\\evil.example" would leave the site: any control character or backslash is refused,
 * and what's left must resolve to this origin. A path whose dot segments collapse to one starting with "//", such as
 * "/.//evil.example", is refused too, since anything that rebuilds it would make it leave the site.
 */
export function sameOriginPath(path: string | null | undefined): string | undefined {
  if (typeof path !== "string" || !path.startsWith("/")) return undefined;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return undefined;
  try {
    const url = new URL(path, ORIGIN);
    return url.origin === ORIGIN && !url.pathname.startsWith("//") ? path : undefined;
  } catch {
    return undefined;
  }
}

/**
 * An address the browser may be sent to when it comes from a sign-in provider's settings: a path on this site, or an
 * absolute http or https address. Anything else is refused, since navigating to a `javascript:` or `data:` address
 * would run it on this site.
 */
export function webAddress(address: string | null | undefined): string | undefined {
  if (typeof address !== "string") return undefined;
  if (address.startsWith("/")) return sameOriginPath(address);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
  if (/[\u0000-\u001f\u007f]/.test(address)) return undefined;
  try {
    const { protocol } = new URL(address);
    return protocol === "https:" || protocol === "http:" ? address : undefined;
  } catch {
    return undefined;
  }
}
