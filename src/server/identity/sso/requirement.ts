/**
 * Requiring single sign-on for a domain, and lifting it. The requirement itself is core-platform's
 * (`services.requirements`), which applies its lockout rule to an admin whose email is in the domain. Once an org has a
 * requirement, only sessions that meet it enter the org, so the admin's own session must come through one of the org's
 * connections whatever their email, or they'd lose access. Requiring also needs a verified domain, at least one
 * connection listing it, and every such connection passing its test, so nobody is required to use a connection that
 * can't sign them in.
 */
import "server-only";

import type { Access } from "../../authz/access";
import { SSO_PROVIDER } from "../declaration";
import { findDomain, parseDomain } from "../domains";
import { RouteError } from "../route-error";
import { services } from "../services";
import { connectionsFor, rowsOf, testRow } from "./connections";

export async function setSsoRequired(access: Access, orgId: string, value: unknown, required: boolean): Promise<void> {
  const domain = parseDomain(value);
  const row = await findDomain(orgId, domain);
  if (required) {
    if (!row.verifiedAt) throw new RouteError("invalid", "Verify the domain before requiring single sign-on for it.");
    const connections = await connectionsFor(orgId, domain);
    if (connections.length === 0) {
      throw new RouteError("invalid", `Connect an identity provider for ${domain} before requiring single sign-on.`);
    }
    const failed = (await Promise.all(connections.map(testRow))).flat().filter((check) => !check.ok);
    if (failed.length > 0) {
      throw new RouteError(
        "invalid",
        `The connection's test failed, so single sign-on wasn't required: ${failed.map((check) => check.message).join(" ")}`,
        { problems: failed.map((check) => check.message) },
      );
    }
    if (row.ssoRequired) return;
    const via = access.identity.ssoProviderId;
    if (!via || !(await rowsOf(orgId)).some((connection) => connection.providerId === via)) {
      throw new RouteError(
        "lockout",
        "Sign in through the organization's identity provider first. Once single sign-on is required, every member must sign in that way, so you'd lose access otherwise.",
      );
    }
    await services().requirements.set(access, { domain, provider: SSO_PROVIDER });
  } else if (!(await services().requirements.lift(access, { domain }))) {
    return;
  }
  await services().audit.record(access, {
    action: "platform:sso:required-changed",
    orgId,
    resource: { type: "OrgDomain", id: domain },
    details: { required },
  });
}
