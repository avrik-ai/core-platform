/**
 * Feature 005's HTTP routes (contracts/http.md), on feature 003's apiHandler. Each route parses the request and calls
 * the server function of the same name, which authorizes it. Each carries its description (feature 008, research R8),
 * with the schemas in ./api-schemas.
 */
import "server-only";

import { z } from "zod";

import type { ErrorCode } from "../api/errors";
import { pageOf, pageQuery, wholeList } from "../api/paging";
import { securityRoutes } from "../security/routes";
import {
  acceptedInvitation,
  appMemberSchema,
  appModuleSchema,
  appPersonSchema,
  appRoleSchema,
  appSchema,
  baseQuery,
  createAppBody,
  createdOrg,
  createdToken,
  createOrgBody,
  createTeamBody,
  createTokenBody,
  deletionBody,
  homeSchema,
  idParams,
  imageQuery,
  invitationLookup,
  inviteBody,
  inviteResults,
  memberChangeBody,
  memberListQuery,
  memberSchema,
  moduleEnabledBody,
  moduleParams,
  moduleSettingsBody,
  moduleSettingsSchema,
  myAccessSchema,
  myAppSchema,
  myOrgSchema,
  orgDeletionSchema,
  orgModuleSchema,
  orgParams,
  orgSettingsSchema,
  orgViewSchema,
  personalTokenSchema,
  preferencesSchema,
  profileSchema,
  removeAppQuery,
  resentInvitation,
  savedModuleSettings,
  scheduledDeletion,
  searchQuery,
  teamDetailSchema,
  teamMemberParams,
  teamMembersBody,
  teamSchema,
  tokenParams,
  updateAppBody,
  updateOrgBody,
  updatePreferencesBody,
  updateProfileBody,
  updateTeamBody,
  userParams,
} from "./api-schemas";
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

/** A read with a current org: a denial is the same 404 as a missing record (constitution Principle II). */
const READ: ErrorCode[] = ["not_found", "org_changed"];
/** A change: also refused input, and a session's cross-site request. */
const CHANGE: ErrorCode[] = ["not_found", "invalid", "forbidden_origin", "org_changed"];
/** A change to a record sent back with its `base`. */
const EDIT: ErrorCode[] = [...CHANGE, "stale"];

const IMAGE_UPLOAD =
  "The request body is the image's bytes (PNG, JPEG or WebP, at most 512 KB), with its content type, not JSON.";

function memberRoutes(internals: DirectoryInternals, directory: Directory) {
  return [
    orgRoute(
      internals,
      "GET",
      "/org/members",
      async ({ access, url }) =>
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
      {
        summary: "List the org's members and pending invitations",
        description: "Ordered by name, with no totals. `q` matches names and email addresses.",
        auth: "any",
        query: memberListQuery,
        responses: { 200: pageOf(memberSchema) },
        errors: [...READ, "invalid"],
      },
    ),
    orgRoute(
      internals,
      "GET",
      "/org/members/:userId",
      async ({ access, params }) => json(await getMember(access, { userId: params.userId ?? "" })),
      {
        summary: "Get a member",
        auth: "any",
        params: userParams,
        responses: { 200: memberSchema },
        errors: READ,
      },
    ),
    orgRoute(
      internals,
      "POST",
      "/org/members/:userId/suspend",
      async ({ access, params, request }) => {
        const body = await readJson(request);
        return json(await suspendMember(access, { userId: params.userId ?? "", base: String(body.base ?? "") }));
      },
      {
        summary: "Suspend a member",
        description: "Their next request in this org is refused; their roles are kept for reactivation.",
        auth: "any",
        params: userParams,
        body: memberChangeBody,
        responses: { 200: memberSchema },
        errors: [...EDIT, "managed", "lockout"],
      },
    ),
    orgRoute(
      internals,
      "POST",
      "/org/members/:userId/reactivate",
      async ({ access, params, request }) => {
        const body = await readJson(request);
        return json(await reactivateMember(access, { userId: params.userId ?? "", base: String(body.base ?? "") }));
      },
      {
        summary: "Reactivate a suspended member",
        auth: "any",
        params: userParams,
        body: memberChangeBody,
        responses: { 200: memberSchema },
        errors: [...EDIT, "managed"],
      },
    ),
    orgRoute(
      internals,
      "DELETE",
      "/org/members/:userId",
      async ({ access, params, url }) => {
        await removeMember(access, { userId: params.userId ?? "", base: queryValue(url, "base") ?? "" });
        return noContent();
      },
      {
        summary: "Remove a member from the org",
        description: "Their roles and team memberships in the org go with them.",
        auth: "any",
        params: userParams,
        query: z.object({ base: z.string().max(20).meta({ description: "The member's status, as last read." }) }),
        responses: { 204: null },
        errors: [...EDIT, "managed", "lockout"],
      },
    ),
    orgRoute(
      internals,
      "POST",
      "/org/invitations",
      async ({ access, request }) => {
        const body = await readJson(request);
        return json({ results: await inviteMembers(access, body as never) }, 201);
      },
      {
        summary: "Invite people by email",
        description:
          "Each address answers its own outcome. With `appId`, existing members get the App's roles straight away.",
        auth: "any",
        body: inviteBody,
        responses: { 201: inviteResults },
        errors: [...CHANGE, "escalation", "limit"],
      },
    ),
    orgRoute(
      internals,
      "POST",
      "/org/invitations/:id/resend",
      async ({ access, params }) => json(await resendInvitation(access, { id: params.id ?? "" })),
      {
        summary: "Resend a pending invitation",
        description: "With a new link; the old link stops working and the expiry stays.",
        auth: "any",
        params: idParams,
        responses: { 200: resentInvitation },
        errors: CHANGE,
      },
    ),
    orgRoute(
      internals,
      "DELETE",
      "/org/invitations/:id",
      async ({ access, params }) => {
        await revokeInvitation(access, { id: params.id ?? "" });
        return noContent();
      },
      {
        summary: "Revoke a pending invitation",
        auth: "any",
        params: idParams,
        responses: { 204: null },
        errors: CHANGE,
      },
    ),
    identityRoute(
      internals,
      "POST",
      "/me/leave",
      {
        sessionOnly: true,
        api: {
          summary: "Leave your current org",
          auth: "session",
          responses: { 204: null },
          errors: [...CHANGE, "managed", "lockout"],
        },
      },
      async ({ identity }) => {
        await leaveOrg(identity, directory);
        return noContent();
      },
    ),
    publicRoute(
      "GET",
      "/invitations/:token",
      async ({ params }) => json(await getInvitation(directory, params.token ?? "")),
      {
        summary: "Look up an invitation link",
        auth: "none",
        params: tokenParams,
        responses: { 200: invitationLookup },
      },
    ),
    identityRoute(
      internals,
      "POST",
      "/invitations/:token/accept",
      {
        sessionOnly: true,
        api: {
          summary: "Accept an invitation",
          description:
            "As the signed-in person whose verified address it was sent to. Roles that can no longer be given are skipped and counted; the session switches to the org.",
          auth: "session",
          params: tokenParams,
          responses: { 200: acceptedInvitation },
          errors: [...CHANGE, "sso_required"],
        },
      },
      async ({ identity, params }) => json(await acceptInvitation(identity, directory, params.token ?? "")),
    ),
  ];
}

function appRoutes(internals: DirectoryInternals) {
  const id = (params: Record<string, string>) => params.id ?? "";
  return [
    orgRoute(
      internals,
      "GET",
      "/apps",
      async ({ access, url }) =>
        json(
          await listApps(access, {
            q: queryValue(url, "q"),
            cursor: queryValue(url, "cursor") ?? null,
            limit: queryInt(url, "limit"),
          }),
        ),
      {
        summary: "List the org's Apps you may see",
        description: "Ordered by name. `q` matches names and addresses.",
        auth: "any",
        query: searchQuery,
        responses: { 200: pageOf(appSchema) },
        errors: [...READ, "invalid"],
      },
    ),
    orgRoute(
      internals,
      "POST",
      "/apps",
      async ({ access, request }) => json(await createApp(access, (await readJson(request)) as never), 201),
      {
        summary: "Create an App",
        description: "With the chosen modules and their default settings. The creator becomes its App Admin.",
        auth: "any",
        body: createAppBody,
        responses: { 201: appSchema },
        // Feature 009: a paid module past its App limit, or read-only.
        errors: [...CHANGE, "taken", "app_limit", "module_read_only"],
      },
    ),
    orgRoute(
      internals,
      "GET",
      "/apps/:id",
      async ({ access, params }) => json(await getApp(access, { id: id(params) })),
      {
        summary: "Get an App",
        auth: "any",
        params: idParams,
        responses: { 200: appSchema },
        errors: READ,
      },
    ),
    orgRoute(
      internals,
      "PATCH",
      "/apps/:id",
      async ({ access, params, request }) =>
        json(await updateApp(access, { ...((await readJson(request)) as object), id: id(params) } as never)),
      {
        summary: "Change an App's name, address or description",
        auth: "any",
        params: idParams,
        body: updateAppBody,
        responses: { 200: appSchema },
        errors: [...EDIT, "taken"],
      },
    ),
    orgRoute(
      internals,
      "DELETE",
      "/apps/:id",
      async ({ access, params, url }) => {
        await removeApp(access, {
          id: id(params),
          confirmName: queryValue(url, "confirm") ?? "",
          base: queryValue(url, "base") ?? "",
        });
        return noContent();
      },
      {
        summary: "Remove an App",
        description: "Everything in it is not found from the next request.",
        auth: "any",
        params: idParams,
        query: removeAppQuery,
        responses: { 204: null },
        errors: EDIT,
      },
    ),
    orgRoute(
      internals,
      "GET",
      "/apps/:id/members",
      async ({ access, params, url }) =>
        json(
          await listAppMembers(access, {
            id: id(params),
            cursor: queryValue(url, "cursor") ?? null,
            limit: queryInt(url, "limit"),
          }),
        ),
      {
        summary: "List an App's members",
        description: "Everyone with a role in the App or for the whole org, by name.",
        auth: "any",
        params: idParams,
        query: pageQuery,
        responses: { 200: pageOf(appMemberSchema) },
        errors: [...READ, "invalid"],
      },
    ),
    orgRoute(
      internals,
      "GET",
      "/apps/:id/roles",
      async ({ access, params }) => json(wholeList(await listAppRoles(access, { id: id(params) }))),
      {
        summary: "List the roles that can be given in an App",
        description: "Built-in roles first. Every item, on one page.",
        auth: "any",
        params: idParams,
        responses: { 200: pageOf(appRoleSchema) },
        errors: READ,
      },
    ),
    orgRoute(internals, "GET", "/org/modules", async ({ access }) => json(wholeList(await listOrgModules(access))), {
      summary: "List the modules a new App can start with",
      description:
        "Every module this console provides, and whether the org is licensed for it. Every item, on one page.",
      auth: "any",
      responses: { 200: pageOf(orgModuleSchema) },
      errors: READ,
    }),
    orgRoute(
      internals,
      "GET",
      "/apps/:id/people",
      async ({ access, params, url }) =>
        json(wholeList(await searchPeopleForApp(access, { id: id(params), q: queryValue(url, "q") ?? "" }))),
      {
        summary: "Search people, teams and service accounts to add to an App",
        description: "At most 20 matches by name (and email for people), people first, on one page.",
        auth: "any",
        params: idParams,
        query: z.object({ q: z.string().max(200).optional() }),
        responses: { 200: pageOf(appPersonSchema) },
        errors: READ,
      },
    ),
    orgRoute(
      internals,
      "GET",
      "/apps/:id/modules",
      async ({ access, params }) => json(wholeList(await listAppModules(access, { id: id(params) }))),
      {
        summary: "List an App's modules",
        description: "Every module, whether the org is licensed for it, and whether it's on. Every item, on one page.",
        auth: "any",
        params: idParams,
        responses: { 200: pageOf(appModuleSchema) },
        errors: READ,
      },
    ),
    orgRoute(
      internals,
      "PUT",
      "/apps/:id/modules/:moduleId",
      async ({ access, params, request }) => {
        const body = await readJson(request);
        return json(
          await setModuleEnabled(access, {
            id: id(params),
            moduleId: params.moduleId ?? "",
            enabled: body.enabled === true,
          }),
        );
      },
      {
        summary: "Turn a module on or off in an App",
        description: "Its settings are kept either way.",
        auth: "any",
        params: moduleParams,
        body: moduleEnabledBody,
        responses: { 200: appModuleSchema },
        errors: [...CHANGE, "app_limit", "module_read_only"],
      },
    ),
    orgRoute(
      internals,
      "GET",
      "/apps/:id/modules/:moduleId/settings",
      async ({ access, params }) =>
        json(await getModuleSettings(access, { id: id(params), moduleId: params.moduleId ?? "" })),
      {
        summary: "Get a module's settings in an App",
        auth: "any",
        params: moduleParams,
        responses: { 200: moduleSettingsSchema },
        errors: READ,
      },
    ),
    orgRoute(
      internals,
      "PUT",
      "/apps/:id/modules/:moduleId/settings",
      async ({ access, params, request }) => {
        const body = await readJson(request);
        return json(
          await saveModuleSettings(access, {
            id: id(params),
            moduleId: params.moduleId ?? "",
            settings: (body.settings ?? {}) as Record<string, unknown>,
            base: String(body.base ?? ""),
          }),
        );
      },
      {
        summary: "Save a module's settings in an App",
        description: "Validated by the module's own schema; a refused field is named in `fields`.",
        auth: "any",
        params: moduleParams,
        body: moduleSettingsBody,
        responses: { 200: savedModuleSettings },
        errors: [...EDIT, "module_read_only"],
      },
    ),
  ];
}

function teamRoutes(internals: DirectoryInternals) {
  const id = (params: Record<string, string>) => params.id ?? "";
  return [
    orgRoute(
      internals,
      "GET",
      "/org/teams",
      async ({ access, url }) =>
        json(
          await listTeams(access, {
            q: queryValue(url, "q"),
            cursor: queryValue(url, "cursor") ?? null,
            limit: queryInt(url, "limit"),
          }),
        ),
      {
        summary: "List the org's teams",
        description: "Ordered by name. `q` matches names.",
        auth: "any",
        query: searchQuery,
        responses: { 200: pageOf(teamSchema) },
        errors: [...READ, "invalid"],
      },
    ),
    orgRoute(
      internals,
      "POST",
      "/org/teams",
      async ({ access, request }) => json(await createTeam(access, (await readJson(request)) as never), 201),
      {
        summary: "Create a team",
        auth: "any",
        body: createTeamBody,
        responses: { 201: teamDetailSchema },
        errors: [...CHANGE, "taken"],
      },
    ),
    orgRoute(
      internals,
      "GET",
      "/org/teams/:id",
      async ({ access, params }) => json(await getTeam(access, { id: id(params) })),
      {
        summary: "Get a team, its members and its roles",
        auth: "any",
        params: idParams,
        responses: { 200: teamDetailSchema },
        errors: READ,
      },
    ),
    orgRoute(
      internals,
      "PATCH",
      "/org/teams/:id",
      async ({ access, params, request }) =>
        json(await updateTeam(access, { ...((await readJson(request)) as object), id: id(params) } as never)),
      {
        summary: "Rename a team or change its description",
        auth: "any",
        params: idParams,
        body: updateTeamBody,
        responses: { 200: teamDetailSchema },
        errors: [...EDIT, "taken"],
      },
    ),
    orgRoute(
      internals,
      "DELETE",
      "/org/teams/:id",
      async ({ access, params, url }) => {
        await removeTeam(access, { id: id(params), base: queryValue(url, "base") ?? "" });
        return noContent();
      },
      {
        summary: "Delete a team",
        description: "Its members lose the roles they held through it.",
        auth: "any",
        params: idParams,
        query: baseQuery,
        responses: { 204: null },
        errors: [...EDIT, "managed"],
      },
    ),
    orgRoute(
      internals,
      "POST",
      "/org/teams/:id/members",
      async ({ access, params, request }) => {
        const body = await readJson(request);
        return json(await addTeamMembers(access, { id: id(params), userIds: (body.userIds ?? []) as string[] }));
      },
      {
        summary: "Add members to a team",
        auth: "any",
        params: idParams,
        body: teamMembersBody,
        responses: { 200: teamDetailSchema },
        errors: [...CHANGE, "managed"],
      },
    ),
    orgRoute(
      internals,
      "DELETE",
      "/org/teams/:id/members/:userId",
      async ({ access, params }) =>
        json(await removeTeamMember(access, { id: id(params), userId: params.userId ?? "" })),
      {
        summary: "Remove a member from a team",
        auth: "any",
        params: teamMemberParams,
        responses: { 200: teamDetailSchema },
        errors: [...CHANGE, "managed"],
      },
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
    orgRoute(internals, "GET", "/org/settings", async ({ access }) => json(await getOrgSettings(access)), {
      summary: "Get the org's settings",
      auth: "any",
      responses: { 200: orgSettingsSchema },
      errors: READ,
    }),
    orgRoute(
      internals,
      "PATCH",
      "/org/settings",
      async ({ access, request }) => json(await updateOrgSettings(access, (await readJson(request)) as never)),
      {
        summary: "Change the org's settings",
        auth: "any",
        body: updateOrgBody,
        responses: { 200: orgSettingsSchema },
        errors: [...EDIT, "taken"],
      },
    ),
    orgRoute(
      internals,
      "PUT",
      "/org/settings/logo",
      async ({ access, request, url }) =>
        json(await setOrgLogo(access, { image: await uploadedBytes(request), base: queryValue(url, "base") ?? "" })),
      {
        summary: "Upload the org's logo",
        description: IMAGE_UPLOAD,
        auth: "any",
        query: baseQuery,
        responses: { 200: orgSettingsSchema },
        errors: EDIT,
      },
    ),
    orgRoute(
      internals,
      "DELETE",
      "/org/settings/logo",
      async ({ access, url }) => json(await setOrgLogo(access, { image: null, base: queryValue(url, "base") ?? "" })),
      {
        summary: "Remove the org's logo",
        auth: "any",
        query: baseQuery,
        responses: { 200: orgSettingsSchema },
        errors: EDIT,
      },
    ),
    orgRoute(
      internals,
      "POST",
      "/org/deletion",
      async ({ access, request }) => {
        const body = await readJson(request);
        return json(await scheduleOrgDeletion(access, { confirmName: String(body.confirmName ?? "") }));
      },
      {
        summary: "Schedule the org's deletion",
        description: "Members lose access at once. Its Org Owners can cancel for 30 days.",
        auth: "any",
        body: deletionBody,
        responses: { 200: scheduledDeletion },
        errors: CHANGE,
      },
    ),
    identityRoute(
      internals,
      "GET",
      "/orgs/:orgId/deletion",
      {
        sessionOnly: true,
        api: {
          summary: "Get an org's scheduled deletion",
          description: "For the org's Org Owners; anyone else, or an org that isn't scheduled, gets 404.",
          auth: "session",
          params: orgParams,
          responses: { 200: orgDeletionSchema },
          errors: READ,
        },
      },
      async ({ identity, params }) => json(await orgDeletion(identity, directory, { orgId: params.orgId ?? "" })),
    ),
    identityRoute(
      internals,
      "DELETE",
      "/orgs/:orgId/deletion",
      {
        sessionOnly: true,
        api: {
          summary: "Cancel an org's scheduled deletion",
          description: "Within its 30 days; after that only the installation's operator can restore the org.",
          auth: "session",
          params: orgParams,
          responses: { 204: null },
          errors: CHANGE,
        },
      },
      async ({ identity, params }) => {
        await cancelOrgDeletion(identity, directory, { orgId: params.orgId ?? "" });
        return noContent();
      },
    ),
    identityRoute(
      internals,
      "POST",
      "/orgs",
      {
        sessionOnly: true,
        api: {
          summary: "Create an org",
          description:
            "When the installation allows it (404 otherwise). The creator becomes its Org Owner and the session switches to it.",
          auth: "session",
          body: createOrgBody,
          responses: { 201: createdOrg },
          errors: [...CHANGE, "taken", "limit"],
        },
      },
      async ({ identity, request }) =>
        json(await createOrg(identity, directory, (await readJson(request)) as never), 201),
    ),
  ];
}

function meRoutes(internals: DirectoryInternals, directory: Directory) {
  const auth = directory;
  return [
    identityRoute(
      internals,
      "GET",
      "/me/profile",
      { sessionOnly: true, api: { summary: "Get your profile", auth: "session", responses: { 200: profileSchema } } },
      async ({ identity }) => json(await getProfile(identity, auth)),
    ),
    identityRoute(
      internals,
      "PATCH",
      "/me/profile",
      {
        sessionOnly: true,
        api: {
          summary: "Change your profile",
          auth: "session",
          body: updateProfileBody,
          responses: { 200: profileSchema },
          errors: CHANGE,
        },
      },
      async ({ identity, request }) => json(await updateProfile(identity, auth, (await readJson(request)) as never)),
    ),
    identityRoute(
      internals,
      "PUT",
      "/me/profile/picture",
      {
        sessionOnly: true,
        api: {
          summary: "Upload your picture",
          description: IMAGE_UPLOAD,
          auth: "session",
          responses: { 200: profileSchema },
          errors: CHANGE,
        },
      },
      async ({ identity, request }) =>
        json(await setProfilePicture(identity, auth, { image: await uploadedBytes(request) })),
    ),
    identityRoute(
      internals,
      "DELETE",
      "/me/profile/picture",
      {
        sessionOnly: true,
        api: { summary: "Remove your picture", auth: "session", responses: { 200: profileSchema }, errors: CHANGE },
      },
      async ({ identity }) => json(await setProfilePicture(identity, auth, { image: null })),
    ),
    identityRoute(
      internals,
      "GET",
      "/me/preferences",
      {
        sessionOnly: true,
        api: { summary: "Get your preferences", auth: "session", responses: { 200: preferencesSchema } },
      },
      async ({ identity }) => json(await getPreferences(identity, auth)),
    ),
    identityRoute(
      internals,
      "PATCH",
      "/me/preferences",
      {
        sessionOnly: true,
        api: {
          summary: "Change your preferences",
          description: "Kept on your account, so they follow you across devices. Fields left out keep their values.",
          auth: "session",
          body: updatePreferencesBody,
          responses: { 200: preferencesSchema },
          errors: CHANGE,
        },
      },
      async ({ identity, request }) =>
        json(await updatePreferences(identity, auth, (await readJson(request)) as never)),
    ),
    identityRoute(
      internals,
      "GET",
      "/me/tokens",
      {
        sessionOnly: true,
        api: {
          summary: "List your personal tokens",
          description: "Newest first, in every org, without their secrets. Every item, on one page.",
          auth: "session",
          responses: { 200: pageOf(personalTokenSchema) },
        },
      },
      async ({ identity }) => json(wholeList(await listMyTokens(identity, auth))),
    ),
    identityRoute(
      internals,
      "POST",
      "/me/tokens",
      {
        sessionOnly: true,
        api: {
          summary: "Create a personal token",
          description: "For your current org, expiring within a year. The token is shown only in this response.",
          auth: "session",
          body: createTokenBody,
          responses: { 201: createdToken },
          errors: CHANGE,
        },
      },
      async ({ identity, request }) =>
        json(await createMyToken(identity, auth, (await readJson(request)) as never), 201),
    ),
    identityRoute(
      internals,
      "POST",
      "/me/tokens/:id/rotate",
      {
        sessionOnly: true,
        api: {
          summary: "Rotate a personal token",
          description: "A new token with the same name, App and expiry replaces it; the old one is revoked.",
          auth: "session",
          params: idParams,
          responses: { 200: createdToken },
          errors: CHANGE,
        },
      },
      async ({ identity, params }) => json(await rotateMyToken(identity, auth, { id: params.id ?? "" })),
    ),
    identityRoute(
      internals,
      "DELETE",
      "/me/tokens/:id",
      {
        sessionOnly: true,
        api: {
          summary: "Revoke a personal token",
          auth: "session",
          params: idParams,
          responses: { 204: null },
          errors: CHANGE,
        },
      },
      async ({ identity, params }) => {
        await revokeMyToken(identity, auth, { id: params.id ?? "" });
        return noContent();
      },
    ),
    identityRoute(
      internals,
      "GET",
      "/me/access",
      {
        sessionOnly: true,
        api: {
          summary: "Get your own access",
          description:
            "Your orgs, and in the current org your teams, Apps and roles. With `app`, also your effective permissions there.",
          auth: "session",
          query: z.object({ app: z.uuid().optional() }),
          responses: { 200: myAccessSchema },
          errors: READ,
        },
      },
      async ({ identity, url }) =>
        json(await myAccess(identity, auth, { ...(queryValue(url, "app") ? { appId: queryValue(url, "app") } : {}) })),
    ),
    identityRoute(
      internals,
      "GET",
      "/me/organization",
      {
        sessionOnly: true,
        api: {
          summary: "Get your current org's shared settings",
          description: "Read-only: what affects every member, such as licensed modules and single sign-on.",
          auth: "session",
          responses: { 200: orgViewSchema },
          errors: READ,
        },
      },
      async ({ identity }) => json(await orgView(identity, auth)),
    ),
  ];
}

function homeRoutes(internals: DirectoryInternals, directory: Directory) {
  return [
    identityRoute(
      internals,
      "GET",
      "/me/orgs",
      {
        sessionOnly: false,
        api: {
          summary: "List your orgs",
          description:
            "With a session or a personal token: the orgs you're an active member of, then any scheduled for deletion that you own. Every item, on one page.",
          auth: "session",
          responses: { 200: pageOf(myOrgSchema) },
          errors: ["org_changed"],
        },
      },
      async ({ identity }) => json(wholeList(await myOrgs(identity, directory))),
    ),
    orgRoute(internals, "GET", "/me/apps", async ({ access }) => json(wholeList(await myApps(access))), {
      summary: "List the Apps you can reach in the current org",
      description: "The Apps you hold any role for, there or org-wide. Every item, on one page.",
      auth: "any",
      responses: { 200: pageOf(myAppSchema) },
      errors: READ,
    }),
    orgRoute(internals, "GET", "/me/home", async ({ access }) => json(await homeFor(access)), {
      summary: "Where you land in the current org",
      auth: "any",
      responses: { 200: homeSchema },
      errors: READ,
    }),
    orgRoute(
      internals,
      "POST",
      "/me/apps/:id/used",
      async ({ access, params }) => {
        await recordAppUsed(access, { appId: params.id ?? "" });
        return noContent();
      },
      {
        summary: "Record that you switched to an App",
        description: "For landing there next time.",
        auth: "any",
        params: idParams,
        responses: { 204: null },
        errors: CHANGE,
      },
    ),
  ];
}

export function registerRoutes(internals: DirectoryInternals, directory: Directory) {
  internals.routes.push(
    publicRoute(
      "GET",
      "/images/:id",
      ({ params, url }) => serveImage(internals.db, internals.environment.secret, params.id ?? "", url),
      {
        summary: "Get an uploaded image",
        description: "A signed link from a profile, org or member record; it expires after an hour.",
        auth: "none",
        params: idParams,
        query: imageQuery,
        responses: { 200: { contentType: "image/*", description: "The image: PNG, JPEG or WebP." } },
        errors: ["not_found"],
      },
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
