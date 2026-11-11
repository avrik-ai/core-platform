/**
 * Feature 005's HTTP routes (contracts/http.md), on feature 003's apiHandler. Each route parses the request and calls
 * the server function of the same name, which authorizes it.
 */
import "server-only";

import { securityRoutes } from "../security/routes";
import {
  createApp,
  getApp,
  listAppMembers,
  listAppRoles,
  listApps,
  removeApp,
  searchPeopleForApp,
  updateApp,
} from "./apps";
import { invalidMessage } from "./common";
import { homeFor, myApps, myOrgs, recordAppUsed } from "./home";
import { IMAGE_MAX_BYTES, serveImage } from "./images";
import type { DirectoryInternals } from "./internals";
import { acceptInvitation, getInvitation, inviteMembers, resendInvitation, revokeInvitation } from "./invitations";
import {
  createMyToken,
  getPreferences,
  getProfile,
  listMyTokens,
  myAccess,
  orgView,
  revokeMyToken,
  rotateMyToken,
  setProfilePicture,
  updatePreferences,
  updateProfile,
} from "./me";
import { getMember, leaveOrg, listMembers, reactivateMember, removeMember, suspendMember } from "./members";
import { getModuleSettings, listAppModules, listOrgModules, saveModuleSettings, setModuleEnabled } from "./modules";
import {
  cancelOrgDeletion,
  createOrg,
  getOrgSettings,
  orgDeletion,
  scheduleOrgDeletion,
  setOrgLogo,
  updateOrgSettings,
} from "./orgs";
import { identityRoute, json, noContent, orgRoute, publicRoute, queryInt, queryValue, readJson } from "./route-helpers";
import { addTeamMembers, createTeam, getTeam, listTeams, removeTeam, removeTeamMember, updateTeam } from "./teams";

/** The directory object these routes belong to, for functions that take it. */
type Directory = Parameters<typeof getInvitation>[0];

function memberRoutes(internals: DirectoryInternals, directory: Directory) {
  return [
    orgRoute(internals, "GET", "/org/members", async ({ access, url }) =>
      json(
        await listMembers(access, {
          q: queryValue(url, "q"),
          status: queryValue(url, "status") as "active" | "suspended" | "invited" | undefined,
          teamId: queryValue(url, "team"),
          roleId: queryValue(url, "role"),
          cursor: queryValue(url, "cursor") ?? null,
          limit: queryInt(url, "limit"),
        }),
      ),
    ),
    orgRoute(internals, "GET", "/org/members/:userId", async ({ access, params }) =>
      json(await getMember(access, { userId: params.userId ?? "" })),
    ),
    orgRoute(internals, "POST", "/org/members/:userId/suspend", async ({ access, params, request }) => {
      const body = await readJson(request);
      return json(await suspendMember(access, { userId: params.userId ?? "", base: String(body.base ?? "") }));
    }),
    orgRoute(internals, "POST", "/org/members/:userId/reactivate", async ({ access, params, request }) => {
      const body = await readJson(request);
      return json(await reactivateMember(access, { userId: params.userId ?? "", base: String(body.base ?? "") }));
    }),
    orgRoute(internals, "DELETE", "/org/members/:userId", async ({ access, params, url }) => {
      await removeMember(access, { userId: params.userId ?? "", base: queryValue(url, "base") ?? "" });
      return noContent();
    }),
    orgRoute(internals, "POST", "/org/invitations", async ({ access, request }) => {
      const body = await readJson(request);
      return json({ results: await inviteMembers(access, body as never) }, 201);
    }),
    orgRoute(internals, "POST", "/org/invitations/:id/resend", async ({ access, params }) =>
      json(await resendInvitation(access, { id: params.id ?? "" })),
    ),
    orgRoute(internals, "DELETE", "/org/invitations/:id", async ({ access, params }) => {
      await revokeInvitation(access, { id: params.id ?? "" });
      return noContent();
    }),
    identityRoute(internals, "POST", "/me/leave", { sessionOnly: true }, async ({ identity }) => {
      await leaveOrg(identity, directory);
      return noContent();
    }),
    publicRoute("GET", "/invitations/:token", async ({ params }) =>
      json(await getInvitation(directory, params.token ?? "")),
    ),
    identityRoute(
      internals,
      "POST",
      "/invitations/:token/accept",
      { sessionOnly: true },
      async ({ identity, params }) => json(await acceptInvitation(identity, directory, params.token ?? "")),
    ),
  ];
}

function appRoutes(internals: DirectoryInternals) {
  const id = (params: Record<string, string>) => params.id ?? "";
  return [
    orgRoute(internals, "GET", "/apps", async ({ access, url }) =>
      json(
        await listApps(access, {
          q: queryValue(url, "q"),
          cursor: queryValue(url, "cursor") ?? null,
          limit: queryInt(url, "limit"),
        }),
      ),
    ),
    orgRoute(internals, "POST", "/apps", async ({ access, request }) =>
      json(await createApp(access, (await readJson(request)) as never), 201),
    ),
    orgRoute(internals, "GET", "/apps/:id", async ({ access, params }) =>
      json(await getApp(access, { id: id(params) })),
    ),
    orgRoute(internals, "PATCH", "/apps/:id", async ({ access, params, request }) =>
      json(await updateApp(access, { ...((await readJson(request)) as object), id: id(params) } as never)),
    ),
    orgRoute(internals, "DELETE", "/apps/:id", async ({ access, params, url }) => {
      await removeApp(access, {
        id: id(params),
        confirmName: queryValue(url, "confirm") ?? "",
        base: queryValue(url, "base") ?? "",
      });
      return noContent();
    }),
    orgRoute(internals, "GET", "/apps/:id/members", async ({ access, params, url }) =>
      json(
        await listAppMembers(access, {
          id: id(params),
          cursor: queryValue(url, "cursor") ?? null,
          limit: queryInt(url, "limit"),
        }),
      ),
    ),
    orgRoute(internals, "GET", "/apps/:id/roles", async ({ access, params }) =>
      json({ items: await listAppRoles(access, { id: id(params) }) }),
    ),
    orgRoute(internals, "GET", "/org/modules", async ({ access }) => json({ items: await listOrgModules(access) })),
    orgRoute(internals, "GET", "/apps/:id/people", async ({ access, params, url }) =>
      json({ items: await searchPeopleForApp(access, { id: id(params), q: queryValue(url, "q") ?? "" }) }),
    ),
    orgRoute(internals, "GET", "/apps/:id/modules", async ({ access, params }) =>
      json({ items: await listAppModules(access, { id: id(params) }) }),
    ),
    orgRoute(internals, "PUT", "/apps/:id/modules/:moduleId", async ({ access, params, request }) => {
      const body = await readJson(request);
      return json(
        await setModuleEnabled(access, {
          id: id(params),
          moduleId: params.moduleId ?? "",
          enabled: body.enabled === true,
        }),
      );
    }),
    orgRoute(internals, "GET", "/apps/:id/modules/:moduleId/settings", async ({ access, params }) =>
      json(await getModuleSettings(access, { id: id(params), moduleId: params.moduleId ?? "" })),
    ),
    orgRoute(internals, "PUT", "/apps/:id/modules/:moduleId/settings", async ({ access, params, request }) => {
      const body = await readJson(request);
      return json(
        await saveModuleSettings(access, {
          id: id(params),
          moduleId: params.moduleId ?? "",
          settings: (body.settings ?? {}) as Record<string, unknown>,
          base: String(body.base ?? ""),
        }),
      );
    }),
  ];
}

function teamRoutes(internals: DirectoryInternals) {
  const id = (params: Record<string, string>) => params.id ?? "";
  return [
    orgRoute(internals, "GET", "/org/teams", async ({ access, url }) =>
      json(
        await listTeams(access, {
          q: queryValue(url, "q"),
          cursor: queryValue(url, "cursor") ?? null,
          limit: queryInt(url, "limit"),
        }),
      ),
    ),
    orgRoute(internals, "POST", "/org/teams", async ({ access, request }) =>
      json(await createTeam(access, (await readJson(request)) as never), 201),
    ),
    orgRoute(internals, "GET", "/org/teams/:id", async ({ access, params }) =>
      json(await getTeam(access, { id: id(params) })),
    ),
    orgRoute(internals, "PATCH", "/org/teams/:id", async ({ access, params, request }) =>
      json(await updateTeam(access, { ...((await readJson(request)) as object), id: id(params) } as never)),
    ),
    orgRoute(internals, "DELETE", "/org/teams/:id", async ({ access, params, url }) => {
      await removeTeam(access, { id: id(params), base: queryValue(url, "base") ?? "" });
      return noContent();
    }),
    orgRoute(internals, "POST", "/org/teams/:id/members", async ({ access, params, request }) => {
      const body = await readJson(request);
      return json(await addTeamMembers(access, { id: id(params), userIds: (body.userIds ?? []) as string[] }));
    }),
    orgRoute(internals, "DELETE", "/org/teams/:id/members/:userId", async ({ access, params }) =>
      json(await removeTeamMember(access, { id: id(params), userId: params.userId ?? "" })),
    ),
  ];
}

/** An uploaded image's bytes, refused before reading when the declared length is over the limit (research R13). */
export async function uploadedBytes(request: Request): Promise<Uint8Array> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > IMAGE_MAX_BYTES) throw invalidMessage("Upload a PNG, JPEG or WebP image of at most 512 KB.");
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length > IMAGE_MAX_BYTES) throw invalidMessage("Upload a PNG, JPEG or WebP image of at most 512 KB.");
  return bytes;
}

function orgRoutes(internals: DirectoryInternals, directory: Directory) {
  return [
    orgRoute(internals, "GET", "/org/settings", async ({ access }) => json(await getOrgSettings(access))),
    orgRoute(internals, "PATCH", "/org/settings", async ({ access, request }) =>
      json(await updateOrgSettings(access, (await readJson(request)) as never)),
    ),
    orgRoute(internals, "PUT", "/org/settings/logo", async ({ access, request, url }) =>
      json(await setOrgLogo(access, { image: await uploadedBytes(request), base: queryValue(url, "base") ?? "" })),
    ),
    orgRoute(internals, "DELETE", "/org/settings/logo", async ({ access, url }) =>
      json(await setOrgLogo(access, { image: null, base: queryValue(url, "base") ?? "" })),
    ),
    orgRoute(internals, "POST", "/org/deletion", async ({ access, request }) => {
      const body = await readJson(request);
      return json(await scheduleOrgDeletion(access, { confirmName: String(body.confirmName ?? "") }));
    }),
    identityRoute(internals, "GET", "/orgs/:orgId/deletion", { sessionOnly: true }, async ({ identity, params }) =>
      json(await orgDeletion(identity, directory, { orgId: params.orgId ?? "" })),
    ),
    identityRoute(internals, "DELETE", "/orgs/:orgId/deletion", { sessionOnly: true }, async ({ identity, params }) => {
      await cancelOrgDeletion(identity, directory, { orgId: params.orgId ?? "" });
      return noContent();
    }),
    identityRoute(internals, "POST", "/orgs", { sessionOnly: true }, async ({ identity, request }) =>
      json(await createOrg(identity, directory, (await readJson(request)) as never), 201),
    ),
  ];
}

function meRoutes(internals: DirectoryInternals, directory: Directory) {
  const auth = directory;
  const session = { sessionOnly: true };
  return [
    identityRoute(internals, "GET", "/me/profile", session, async ({ identity }) =>
      json(await getProfile(identity, auth)),
    ),
    identityRoute(internals, "PATCH", "/me/profile", session, async ({ identity, request }) =>
      json(await updateProfile(identity, auth, (await readJson(request)) as never)),
    ),
    identityRoute(internals, "PUT", "/me/profile/picture", session, async ({ identity, request }) =>
      json(await setProfilePicture(identity, auth, { image: await uploadedBytes(request) })),
    ),
    identityRoute(internals, "DELETE", "/me/profile/picture", session, async ({ identity }) =>
      json(await setProfilePicture(identity, auth, { image: null })),
    ),
    identityRoute(internals, "GET", "/me/preferences", session, async ({ identity }) =>
      json(await getPreferences(identity, auth)),
    ),
    identityRoute(internals, "PATCH", "/me/preferences", session, async ({ identity, request }) =>
      json(await updatePreferences(identity, auth, (await readJson(request)) as never)),
    ),
    identityRoute(internals, "GET", "/me/tokens", session, async ({ identity }) =>
      json({ items: await listMyTokens(identity, auth) }),
    ),
    identityRoute(internals, "POST", "/me/tokens", session, async ({ identity, request }) =>
      json(await createMyToken(identity, auth, (await readJson(request)) as never), 201),
    ),
    identityRoute(internals, "POST", "/me/tokens/:id/rotate", session, async ({ identity, params }) =>
      json(await rotateMyToken(identity, auth, { id: params.id ?? "" })),
    ),
    identityRoute(internals, "DELETE", "/me/tokens/:id", session, async ({ identity, params }) => {
      await revokeMyToken(identity, auth, { id: params.id ?? "" });
      return noContent();
    }),
    identityRoute(internals, "GET", "/me/access", session, async ({ identity, url }) =>
      json(await myAccess(identity, auth, { ...(queryValue(url, "app") ? { appId: queryValue(url, "app") } : {}) })),
    ),
    identityRoute(internals, "GET", "/me/organization", session, async ({ identity }) =>
      json(await orgView(identity, auth)),
    ),
  ];
}

function homeRoutes(internals: DirectoryInternals, directory: Directory) {
  return [
    identityRoute(internals, "GET", "/me/orgs", { sessionOnly: false }, async ({ identity }) =>
      json({ items: await myOrgs(identity, directory) }),
    ),
    orgRoute(internals, "GET", "/me/apps", async ({ access }) => json({ items: await myApps(access) })),
    orgRoute(internals, "GET", "/me/home", async ({ access }) => json(await homeFor(access))),
    orgRoute(internals, "POST", "/me/apps/:id/used", async ({ access, params }) => {
      await recordAppUsed(access, { appId: params.id ?? "" });
      return noContent();
    }),
  ];
}

export function registerRoutes(internals: DirectoryInternals, directory: Directory) {
  internals.routes.push(
    publicRoute("GET", "/images/:id", ({ params, url }) =>
      serveImage(internals.db, internals.environment.secret, params.id ?? "", url),
    ),
    ...memberRoutes(internals, directory),
    ...appRoutes(internals),
    ...homeRoutes(internals, directory),
    ...teamRoutes(internals),
    ...orgRoutes(internals, directory),
    ...meRoutes(internals, directory),
    // Feature 007: Org tenant, and single sign-on and SCIM (contracts/http.md).
    ...securityRoutes(internals),
  );
}
