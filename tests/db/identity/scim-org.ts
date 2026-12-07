/**
 * An org connected to an identity provider through SCIM: with a verified domain, and a token an Org Admin
 * created through the token routes.
 */
import { fixtures } from "./console.ts";
import { API, type SsoHarness, verifiedDomain } from "./harness.ts";
import { scimClient } from "./scim-client.ts";

let counter = 0;

export async function scimOrg(harness: SsoHarness) {
  const setup = harness.setup();
  const make = fixtures(setup);
  counter++;
  const org = await make.org();
  const { person: admin } = await make.person(org.id, "platform:org-admin");
  const domain = `scim${counter}-${org.id.slice(-8)}.example.com`;
  await verifiedDomain(harness, admin, domain);
  const created = await admin.post(`${API}/org/scim/tokens`, { name: "Okta" });
  if (created.status !== 201)
    throw new Error(`Creating a SCIM token returned ${created.status}: ${await created.text()}`);
  const { id: tokenId, token, baseUrl } = (await created.json()) as { id: string; token: string; baseUrl: string };
  const mail = (local: string) => `${local}@${domain}`;
  return {
    orgId: org.id,
    slug: org.slug,
    domain,
    admin,
    tokenId,
    token,
    baseUrl,
    mail,
    client: scimClient(setup.cp, token),
  };
}

export type ScimOrg = Awaited<ReturnType<typeof scimOrg>>;
