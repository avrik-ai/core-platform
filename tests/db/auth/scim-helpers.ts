/**
 * SCIM requests as an identity provider sends them, through the versioned API (contracts/http.md), each checked against
 * its route description.
 */
import { expect } from "vitest";

import { isRawResponse, routeFor } from "../../../src/server/api/describe.ts";
import type { CorePlatformAuth } from "../../../src/server/auth/create-auth.ts";
import { BASE_URL } from "./helpers.ts";

export const USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
export const GROUP_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:Group";
export const PATCH_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:PatchOp";

export function scimClient(auth: CorePlatformAuth, token: string) {
  async function call(method: string, path: string, body?: unknown) {
    const handle = auth.apiHandler[method as keyof typeof auth.apiHandler];
    const response = await handle(
      new Request(`${BASE_URL}/api/core-platform/v1/scim/v2${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/scim+json",
          accept: "application/scim+json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    // As apiCall() does, but SCIM's errors are RFC 7644's rather than ErrorBody: the route must be described, and a
    // success must be a status its description lists, in SCIM's media type (feature 008).
    const route = routeFor(auth, method, `/scim/v2${path}`);
    if (!route?.api) throw new Error(`${method} /scim/v2${path} has no API description (feature 008, FR-025)`);
    if (response.status < 400) {
      const expected = route.api.responses[response.status as 200];
      if (expected === undefined) {
        throw new Error(`${method} ${route.path} answered ${response.status}, which its description doesn't list`);
      }
      if (isRawResponse(expected) && response.status !== 204) {
        expect(response.headers.get("content-type") ?? "").toContain(expected.contentType);
      }
    }
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  }
  return {
    call,
    createUser: (email: string, extra: Record<string, unknown> = {}) =>
      call("POST", "/Users", {
        schemas: [USER_SCHEMA],
        userName: email,
        externalId: `ext-${email}`,
        name: { givenName: "Scim", familyName: "Person" },
        emails: [{ value: email, primary: true, type: "work" }],
        active: true,
        ...extra,
      }),
    setActive: (id: string, active: boolean) =>
      call("PATCH", `/Users/${id}`, { schemas: [PATCH_SCHEMA], Operations: [{ op: "replace", value: { active } }] }),
    createGroup: (displayName: string, memberIds: string[]) =>
      call("POST", "/Groups", { schemas: [GROUP_SCHEMA], displayName, members: memberIds.map((value) => ({ value })) }),
    renameGroup: (id: string, displayName: string) =>
      call("PATCH", `/Groups/${id}`, {
        schemas: [PATCH_SCHEMA],
        Operations: [{ op: "replace", value: { displayName } }],
      }),
    addMembers: (id: string, memberIds: string[]) =>
      call("PATCH", `/Groups/${id}`, {
        schemas: [PATCH_SCHEMA],
        Operations: [{ op: "add", path: "members", value: memberIds.map((value) => ({ value })) }],
      }),
  };
}
