/**
 * An org's email domains, which single sign-on and SCIM both rely on: adding one gives the DNS TXT record that proves
 * the org owns it, verifying checks that record, and removing one frees it for another org. Whether a domain requires
 * single sign-on is in `sign_in_requirements`.
 */
import "server-only";

import { and, eq, isNotNull } from "drizzle-orm";
import { z } from "zod";

import { DOMAIN_PATTERN } from "../../db/schema/sign-in-requirements";
import { orgDomains, ssoProviders } from "../../db/schema/sso";
import type { ExtensionActor } from "../extensions/types";
import { RouteError } from "./route-error";
import { services, settings, verifiedRows } from "./services";
import { randomBytes } from "node:crypto";

export type DomainRow = {
  domain: string;
  verifiedAt: string | null;
  ssoRequired: boolean;
  /** The DNS TXT record that proves ownership. */
  record: { name: string; value: string };
};

const domainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(4, "Enter a domain such as example.com")
  .max(253, "A domain has at most 253 characters")
  .regex(new RegExp(DOMAIN_PATTERN), "Enter a domain such as example.com");

/** The domain as stored: trimmed and in lower case. Refuses anything that isn't a domain with `invalid`. */
export function parseDomain(value: unknown): string {
  const parsed = domainSchema.safeParse(value);
  if (!parsed.success) throw new RouteError("invalid", parsed.error.issues[0]?.message ?? "Enter a domain");
  return parsed.data;
}

/** The DNS record that proves an org owns a domain. */
export function verificationRecordName(domain: string): string {
  return `_core-platform-verification.${domain}`;
}

/** The Postgres error code, which Drizzle puts on the error's cause. */
export function postgresCode(error: unknown): string | undefined {
  const failure = error as { cause?: { code?: string }; code?: string } | null | undefined;
  return failure?.code ?? failure?.cause?.code;
}

const notFound = () => new RouteError("not_found");

function toRow(row: typeof orgDomains.$inferSelect, required: ReadonlySet<string>): DomainRow {
  return {
    domain: row.domain,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    ssoRequired: required.has(row.domain),
    record: { name: verificationRecordName(row.domain), value: row.verificationToken },
  };
}

/** The org's domains that require sign-in through one of its providers. */
export async function requiredDomains(orgId: string): Promise<Set<string>> {
  return new Set((await services().requirements.list(orgId)).map((requirement) => requirement.domain));
}

export async function listDomains(orgId: string): Promise<DomainRow[]> {
  const rows = await services()
    .db.select()
    .from(orgDomains)
    .where(eq(orgDomains.orgId, orgId))
    .orderBy(orgDomains.domain);
  const required = await requiredDomains(orgId);
  return rows.map((row) => toRow(row, required));
}

export async function findDomain(orgId: string, domain: string): Promise<DomainRow> {
  const [row] = await services()
    .db.select()
    .from(orgDomains)
    .where(and(eq(orgDomains.orgId, orgId), eq(orgDomains.domain, domain)));
  if (!row) throw notFound();
  return toRow(row, await requiredDomains(orgId));
}

/** The org's verified domains. */
export async function verifiedDomains(orgId: string): Promise<Set<string>> {
  // Whole records, whose seals are checked: a domain marked verified with SQL isn't one.
  const rows = await verifiedRows(
    orgDomains,
    await services()
      .db.select()
      .from(orgDomains)
      .where(and(eq(orgDomains.orgId, orgId), isNotNull(orgDomains.verifiedAt))),
  );
  return new Set(rows.map((row) => row.domain));
}

function record(actor: ExtensionActor, orgId: string, action: string, domain: string) {
  return services().audit.record(actor, { action, orgId, resource: { type: "OrgDomain", id: domain } });
}

/** Whether another org has proven it owns the domain. Only a verified claim holds a domain. */
async function heldByAnother(orgId: string, domain: string): Promise<boolean> {
  const rows = await services()
    .db.select({ orgId: orgDomains.orgId })
    .from(orgDomains)
    .where(and(eq(orgDomains.domain, domain), isNotNull(orgDomains.verifiedAt)));
  return rows.some((row) => row.orgId !== orgId);
}

const taken = () => new RouteError("taken", "Another organization holds this domain.");

/**
 * Adds a domain to the org and returns it with the TXT record to create. A domain another org has verified is `taken`,
 * without saying which org. One that another org has only claimed isn't: a claim nobody proved doesn't block the
 * domain's owner, and whoever creates their DNS record first holds it. Adding one the org already has returns the same
 * record again.
 */
export async function addDomain(actor: ExtensionActor, orgId: string, value: unknown): Promise<DomainRow> {
  const domain = parseDomain(value);
  const { db } = services();
  const [existing] = await db
    .select()
    .from(orgDomains)
    .where(and(eq(orgDomains.orgId, orgId), eq(orgDomains.domain, domain)));
  if (existing) return findDomain(orgId, domain);
  if (await heldByAnother(orgId, domain)) throw taken();
  const verificationToken = `core-platform-verification=${randomBytes(24).toString("base64url")}`;
  try {
    await db.insert(orgDomains).values({ orgId, domain, verificationToken });
  } catch (error) {
    const code = postgresCode(error);
    // This org added it a moment ago, in another request.
    if (code === "23505") return findDomain(orgId, domain);
    // The org was removed (reject_link_to_removed).
    if (code === "23503") throw notFound();
    throw error;
  }
  await record(actor, orgId, "platform:sso:domain-added", domain);
  return findDomain(orgId, domain);
}

/** Marks the connections whose domains are all verified, which is what lets the SSO plugin sign people in with them. */
export async function refreshProviderVerification(orgId: string): Promise<void> {
  const { db } = services();
  const verified = await verifiedDomains(orgId);
  for (const provider of await db.select().from(ssoProviders).where(eq(ssoProviders.organizationId, orgId))) {
    const all = provider.domain.split(",").every((domain) => verified.has(domain.trim().toLowerCase()));
    if (all !== provider.domainVerified) {
      await db.update(ssoProviders).set({ domainVerified: all }).where(eq(ssoProviders.id, provider.id));
    }
  }
}

async function lookupTxt(name: string): Promise<string[][]> {
  const resolveTxt = settings.resolveTxt ?? (await import("node:dns/promises")).resolveTxt;
  return resolveTxt(name).catch(() => [] as string[][]);
}

/** Checks the DNS record now. Not found yet is `invalid`, with the record to create. A verified domain stays verified. */
export async function verifyDomain(actor: ExtensionActor, orgId: string, value: unknown): Promise<DomainRow> {
  const domain = parseDomain(value);
  const { db } = services();
  const [row] = await db
    .select()
    .from(orgDomains)
    .where(and(eq(orgDomains.orgId, orgId), eq(orgDomains.domain, domain)));
  if (!row) throw notFound();
  if (!row.verifiedAt) {
    if (await heldByAnother(orgId, domain)) throw taken();
    const name = verificationRecordName(domain);
    const records = await lookupTxt(name);
    if (!records.some((chunks) => chunks.join("") === row.verificationToken)) {
      throw new RouteError(
        "invalid",
        `The DNS record ${name} wasn't found yet. Create it, wait a few minutes, then try again.`,
        { record: { name, value: row.verificationToken } },
      );
    }
    try {
      await db.update(orgDomains).set({ verifiedAt: new Date() }).where(eq(orgDomains.id, row.id));
    } catch (error) {
      // Another org verified it a moment ago: only one verified claim can exist.
      if (postgresCode(error) === "23505") throw taken();
      throw error;
    }
    await record(actor, orgId, "platform:sso:domain-verified", domain);
  }
  await refreshProviderVerification(orgId);
  return findDomain(orgId, domain);
}

/**
 * Removes a domain so another org can claim it. Refused with `lockout` while it requires single sign-on, and with
 * `invalid` while one of the org's connections lists it (`reject_domain_in_use`).
 */
export async function removeDomain(actor: ExtensionActor, orgId: string, value: unknown): Promise<void> {
  const domain = parseDomain(value);
  const { db } = services();
  const [row] = await db
    .select({ id: orgDomains.id })
    .from(orgDomains)
    .where(and(eq(orgDomains.orgId, orgId), eq(orgDomains.domain, domain)));
  if (!row) throw notFound();
  if ((await requiredDomains(orgId)).has(domain)) {
    throw new RouteError(
      "lockout",
      "Single sign-on is required for this domain. Stop requiring it first, so people with this domain can still sign in.",
    );
  }
  try {
    await db.delete(orgDomains).where(eq(orgDomains.id, row.id));
  } catch (error) {
    if (postgresCode(error) === "23503") {
      throw new RouteError(
        "invalid",
        "A single sign-on connection uses this domain. Remove it from the connection first.",
      );
    }
    throw error;
  }
  await record(actor, orgId, "platform:sso:domain-removed", domain);
}
