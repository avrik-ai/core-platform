"use client";

/**
 * The security screens' API (feature 007, contracts/http.md). It's feature 005's directory helper, which sends the org
 * the page was rendered for inside the console shell (research R5).
 */
export { messagesOf, useDirectoryApi as useSecurityApi } from "../directory/api";

export type OrgTenant = {
  id: string;
  name: string;
  slug: string;
  edition: string;
  createdAt: string;
  owners: { userId: string; name: string; email: string }[];
};
