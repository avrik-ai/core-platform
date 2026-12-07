/**
 * SCIM requests as an identity provider sends them: to the console's API handler at
 * /api/core-platform/v1/scim/v2, with a bearer token, from one client address. Successes must be in SCIM's media type.
 */

import { expect } from "vitest";

import type { Console } from "../../../src/server/index.ts";
import { BASE_URL } from "./console.ts";

export const USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User";
export const GROUP_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:Group";
export const PATCH_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:PatchOp";

let clients = 0;

export type ScimResult = { status: number; body: Record<string, unknown> };

export function scimClient(cp: Console, token: string) {
  const ip = `10.77.${process.pid % 250}.${++clients % 250}`;
  async function call(method: string, path: string, body?: unknown): Promise<ScimResult> {
    const response = await cp.api[method as keyof Console["api"]](
      new Request(`${BASE_URL}/api/core-platform/v1/scim/v2${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/scim+json",
          accept: "application/scim+json",
          "x-forwarded-for": ip,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    if (response.status < 400 && response.status !== 204) {
      expect(response.headers.get("content-type") ?? "").toContain("application/scim+json");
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
    setEmail: (id: string, email: string) =>
      call("PATCH", `/Users/${id}`, {
        schemas: [PATCH_SCHEMA],
        Operations: [
          { op: "replace", path: "emails", value: [{ value: email, primary: true, type: "work" }] },
          { op: "replace", path: "userName", value: email },
        ],
      }),
    deleteUser: (id: string) => call("DELETE", `/Users/${id}`),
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
    removeMember: (id: string, memberId: string) =>
      call("PATCH", `/Groups/${id}`, {
        schemas: [PATCH_SCHEMA],
        Operations: [{ op: "remove", path: `members[value eq "${memberId}"]` }],
      }),
    deleteGroup: (id: string) => call("DELETE", `/Groups/${id}`),
  };
}

export type ScimClient = ReturnType<typeof scimClient>;
