/**
 * Requests to addresses an org admin types in, such as an OIDC identity provider's discovery document and key set.
 * They go only to public https addresses, so a tenant can't make the console reach its own network or the cloud
 * metadata service (code review 2026-11-11, P1 #10). The name is resolved and every address checked just before the
 * request. A name whose DNS answers change between the two (DNS rebinding) isn't stopped, so production installs
 * should also block the metadata service and internal ranges at their egress. An installation with an internal
 * identity provider lists its origin in the auth options' `trustedOrigins`, as Better Auth already requires.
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
  ["64:ff9b::", 96],
  ["100::", 64],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  PRIVATE.addSubnet(network, prefix, "ipv6");
}

/** Whether an IP address is on the public internet. IPv4 addresses written as IPv6 are checked as IPv4. */
export function isPublicAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return isPublicAddress(mapped);
  const family = isIP(address);
  if (family === 0) return false;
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

type Resolve = (host: string) => Promise<string[]>;

const dnsResolve: Resolve = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((entry) => entry.address);

let resolveHost: Resolve = dnsResolve;

/** For tests: names their mocked identity providers use resolve through this instead of DNS. */
export function resolveOutboundHostsWith(resolve: Resolve | null) {
  resolveHost = resolve ?? dnsResolve;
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
