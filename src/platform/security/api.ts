"use client";

/**
 * The security screens' API (feature 007, contracts/http.md). It's feature 005's directory helper, which sends the org
 * the page was rendered for inside the console shell (research R5).
 */
export { messagesOf, useDirectoryApi as useSecurityApi } from "../directory/api";

export type OrgDomainRow = {
  domain: string;
  verifiedAt: string | null;
  ssoRequired: boolean;
  record: { name: string; value: string };
};
export type OrgTenant = {
  id: string;
  name: string;
  slug: string;
  edition: string;
  createdAt: string;
  owners: { userId: string; name: string; email: string }[];
};
export type SsoConnectionRow = {
  id: string;
  protocol: "oidc" | "saml";
  issuer: string;
  domains: string[];
  clientId: string | null;
  base: string;
};
export type ScimConnectionRow = {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};
export type ConnectionCheck = { name: string; ok: boolean; message: string };
