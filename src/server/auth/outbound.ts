/**
 * Requests to addresses an org admin types in, such as an OIDC identity provider's discovery document and key set.
 * They go only to public https addresses, so a tenant can't make the console reach its own network or the cloud
 * metadata service. The name is resolved and every address checked just before the request. A name whose DNS answers
 * change between the two (DNS rebinding) isn't stopped, so production installs should also block the metadata service
 * and internal ranges at their egress. An installation with an internal identity provider lists its origin in
 * `identityProviders()`'s `trustedOrigins` (docs/identity-providers.md).
 */
import "server-only";

import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/** Addresses that aren't on the public internet (RFC 6890 and its IPv6 counterparts). */
const PRIVATE = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  PRIVATE.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["100::", 64],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  PRIVATE.addSubnet(network, prefix, "ipv6");
}

/** An IPv6 address's eight 16-bit groups, or null. */
function ipv6Groups(address: string): number[] | null {
  let text = address;
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text)?.[1];
  if (dotted) {
    const bytes = dotted.split(".").map(Number);
    text = `${text.slice(0, -dotted.length)}${((bytes[0] ?? 0) * 256 + (bytes[1] ?? 0)).toString(16)}:${((bytes[2] ?? 0) * 256 + (bytes[3] ?? 0)).toString(16)}`;
  }
  const [head, tail, extra] = text.split("::");
  if (extra !== undefined) return null;
  const parse = (part: string | undefined) => (part ? part.split(":").map((group) => Number.parseInt(group, 16)) : []);
  const front = parse(head);
  const back = parse(tail);
  const groups = tail === undefined ? front : [...front, ...Array(8 - front.length - back.length).fill(0), ...back];
  return groups.length === 8 && groups.every((group) => Number.isInteger(group) && group >= 0 && group <= 0xffff)
    ? groups
    : null;
}

const ipv4Of = (high: number, low: number) => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;

/**
 * The IPv4 address an IPv6 address carries, when it's a form that reaches one: IPv4-mapped (::ffff:0:0/96),
 * IPv4-compatible (::/96), NAT64 (64:ff9b::/96) or 6to4 (2002::/16).
 */
function embeddedIpv4(groups: number[]): string | null {
  const [g0, g1, g2, g3, g4, g5, g6 = 0, g7 = 0] = groups;
  const zeroToFour = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  if (zeroToFour && (g5 === 0xffff || g5 === 0) && (g6 !== 0 || g7 > 1)) return ipv4Of(g6, g7);
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return ipv4Of(g6, g7);
  if (g0 === 0x2002) return ipv4Of(g1 ?? 0, g2 ?? 0);
  return null;
}

/** Whether an IP address is on the public internet. An IPv6 form that carries an IPv4 address is checked as that. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  if (family === 6) {
    const groups = ipv6Groups(address);
    if (!groups) return false;
    const ipv4 = embeddedIpv4(groups);
    if (ipv4) return isPublicAddress(ipv4);
  }
  return !PRIVATE.check(address, family === 4 ? "ipv4" : "ipv6");
}

export class OutboundRefused extends Error {}

const TIMEOUT_MS = 5000;
const MAX_BYTES = 1 << 20;

function trusted(url: URL, trustedOrigins: readonly string[]) {
  return trustedOrigins.some((origin) => {
    try {
      return new URL(origin).origin === url.origin;
    } catch {
      return false;
    }
  });
}

/** Why a URL an admin gave can't be requested, or null. Doesn't resolve its name: requests check that as they connect. */
export function outboundUrlProblem(value: string, trustedOrigins: readonly string[] = []): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return `${value} isn't a URL.`;
  }
  if (trusted(url, trustedOrigins)) return null;
  if (url.protocol !== "https:") return `${url.origin} must use https.`;
  if (url.username || url.password) return `${url.origin} mustn't include a user name or password.`;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isPublicAddress(host)) return `${url.host} isn't a public address.`;
  if (host === "localhost" || host.endsWith(".localhost")) return `${url.host} isn't a public address.`;
  return null;
}

/**
 * Why an address a person's browser is sent to can't be used, or null: an identity provider's sign-in page. It may be
 * on a private network, since the browser calls it and the console doesn't, but it must be https, or http on a trusted
 * origin or the person's own machine (local development). Anything else, such as a `javascript:` address, would run on
 * the console's own site when followed.
 */
export function browserAddressProblem(value: string, trustedOrigins: readonly string[] = []): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return `${value} isn't a URL.`;
  }
  if (url.protocol === "https:") return null;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol === "http:" && (local || trusted(url, trustedOrigins))) return null;
  return `${value.slice(0, 80)} must be an https address.`;
}

type Resolve = (host: string) => Promise<string[]>;

const dnsResolve: Resolve = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((entry) => entry.address);

let resolveHost: Resolve = dnsResolve;

/** For tests: names their mocked identity providers use resolve through this instead of DNS. */
export function resolveOutboundHostsWith(resolve: Resolve | null) {
  resolveHost = resolve ?? dnsResolve;
}

/**
 * Why an address an admin gave can't be used, resolving its name: for addresses the console stores and something else
 * calls later, such as an identity provider's token endpoint, which Better Auth calls at sign-in. Null when it's fine.
 */
export async function outboundAddressProblem(
  value: string,
  trustedOrigins: readonly string[] = [],
): Promise<string | null> {
  const problem = outboundUrlProblem(value, trustedOrigins);
  if (problem) return problem;
  const url = new URL(value);
  if (trusted(url, trustedOrigins)) return null;
  try {
    await requirePublicHost(url);
    return null;
  } catch (error) {
    return error instanceof OutboundRefused ? error.message : `${url.host} couldn't be found.`;
  }
}

/** Refuses a host that is, or resolves to, any address that isn't public. */
async function requirePublicHost(url: URL) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : await resolveHost(host);
  if (addresses.length === 0 || addresses.some((address) => !isPublicAddress(address))) {
    throw new OutboundRefused(`${url.host} isn't a public address.`);
  }
}

/** The body, refusing one over MAX_BYTES as it arrives. */
async function limitedText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new Error("the response is over 1 MB");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * GETs JSON from an address an admin gave: https and public only, unless its origin is trusted; no redirects; 5
 * seconds and 1 MB at most. Errors say what failed, never the response body.
 */
export async function fetchOutboundJson(
  value: string,
  trustedOrigins: readonly string[] = [],
): Promise<Record<string, unknown>> {
  const problem = outboundUrlProblem(value, trustedOrigins);
  if (problem) throw new OutboundRefused(problem);
  const url = new URL(value);
  if (!trusted(url, trustedOrigins)) await requirePublicHost(url);
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const name = (error as Error).name;
    throw new Error(name === "TimeoutError" ? "no answer within 5 seconds" : "it couldn't be reached");
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = await limitedText(response);
  try {
    return JSON.parse(body) as Record<string, unknown>;
  } catch {
    throw new Error("the answer isn't JSON");
  }
}
