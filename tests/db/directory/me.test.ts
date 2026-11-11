/**
 * The person's own settings (005 task T061; FR-026, FR-026a): profile and picture, preferences, personal tokens with
 * rotation and feature 003's SSO rule, My access without policy:read, the org view, and other people's records.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { CorePlatformAdminError } from "../../../src/server/auth/admin.ts";
import { authenticateRequest } from "../../../src/server/auth/identity.ts";
import {
  createMyToken,
  getPreferences,
  getProfile,
  myAccess,
  orgView,
  revokeMyToken,
  rotateMyToken,
  setProfilePicture,
  updatePreferences,
  updateProfile,
} from "../../../src/server/directory/me.ts";
import { BASE_URL } from "../auth/helpers.ts";
import { migratedDatabase } from "../helpers.ts";
import { builtInRole, createTestDirectory, identityFor, type TestDirectory, worlds } from "./helpers.ts";

const code = async (promise: Promise<unknown>) => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    if (error instanceof CorePlatformAdminError) return error.code;
    throw error;
  }
};
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);

describe("the person's own settings", () => {
  const database = migratedDatabase();
  const { make, world, assign } = worlds(database);
  let setup: TestDirectory;

  beforeAll(async () => {
    setup = createTestDirectory(database());
    await setup.authz.syncBuiltIns();
  });

  const auth = () => setup.directory;

  it("updates name, time zone and language, refusing bad values", async () => {
    const { org, user } = await world();
    const identity = identityFor(user, org.id);
    expect(await code(updateProfile(identity, auth(), { timezone: "Nowhere/Land" }))).toBe("invalid");
    const profile = await updateProfile(identity, auth(), { name: "Ada L.", timezone: "Asia/Tokyo", locale: "ja-JP" });
    expect(profile).toMatchObject({ name: "Ada L.", timezone: "Asia/Tokyo", locale: "ja-JP" });
    expect((await getProfile(identity, auth())).name).toBe("Ada L.");
  });

  it("uploads a picture as a signed link and deletes the one it replaces", async () => {
    const { org, user } = await world();
    const identity = identityFor(user, org.id);
    const first = await setProfilePicture(identity, auth(), { image: png });
    expect(first.picture).toMatch(/\/api\/core-platform\/v1\/images\/[0-9a-f-]+\?exp=\d+&sig=/);
    const [stored] = await database().query("select image from core_platform.users where id = $1", [user.id]);
    expect(String(stored?.image)).toMatch(/^core-platform:image\//);
    await setProfilePicture(identity, auth(), { image: png });
    expect(await database().query("select id from core_platform.images where user_id = $1", [user.id])).toHaveLength(1);
    expect(await code(setProfilePicture(identity, auth(), { image: new TextEncoder().encode("GIF89a") }))).toBe(
      "invalid",
    );
    await setProfilePicture(identity, auth(), { image: null });
    expect(await database().query("select id from core_platform.images where user_id = $1", [user.id])).toHaveLength(0);
  });

  it("keeps preferences on the account, validated, and refuses an org the person isn't in", async () => {
    const { org, user } = await world();
    const identity = identityFor(user, org.id);
    expect(await getPreferences(identity, auth())).toEqual({
      theme: "system",
      density: "compact",
      defaultOrgId: null,
      defaultAppId: null,
    });
    await updatePreferences(identity, auth(), { theme: "dark", defaultOrgId: String(org.id) });
    expect(await getPreferences(identityFor(user, org.id), auth())).toMatchObject({
      theme: "dark",
      defaultOrgId: String(org.id),
    });
    expect(await code(updatePreferences(identity, auth(), { theme: "neon" as never }))).toBe("invalid");
    const elsewhere = await make.org();
    expect(await code(updatePreferences(identity, auth(), { defaultOrgId: String(elsewhere.id) }))).toBe("not-found");
  });

  it("creates, rotates and revokes personal tokens, and the old one stops at once", async () => {
    const { org, user, appA } = await world();
    const identity = identityFor(user, org.id);
    const created = await createMyToken(identity, auth(), {
      name: "Laptop",
      appId: String(appA.id),
      expiresAt: inDays(30),
    });
    const viaToken = (token: string) =>
      authenticateRequest(auth().auth, new Request(`${BASE_URL}/x`, { headers: { authorization: `Bearer ${token}` } }));
    expect((await viaToken(created.token))?.appId).toBe(String(appA.id));
    const rotated = await rotateMyToken(identity, auth(), { id: String(created.row?.id) });
    expect(rotated.row).toMatchObject({ name: "Laptop", appId: String(appA.id) });
    expect(rotated.row?.expiresAt?.toISOString()).toBe(created.row?.expiresAt?.toISOString());
    expect(await viaToken(created.token)).toBeNull();
    expect(await viaToken(rotated.token)).not.toBeNull();
    await revokeMyToken(identity, auth(), { id: String(rotated.row?.id) });
    expect(await viaToken(rotated.token)).toBeNull();
  });

  it("refuses a token from a password session in an org that requires single sign-on", async () => {
    const { org, user } = await world();
    await database().query(
      `insert into core_platform.org_domains (id, org_id, domain, verification_token, verified_at, sso_required)
       values (gen_random_uuid(), $1, $2, $3, now(), true)`,
      [org.id, `sso-${String(org.id).slice(-8)}.example.com`, `token-${org.id}`],
    );
    expect(
      await code(createMyToken(identityFor(user, org.id), auth(), { name: "CLI", expiresAt: inDays(10) })),
    ).not.toBe("ok");
  });

  it("shows the person's own access without policy:read", async () => {
    const { org, user, appA } = await world();
    const team = await make.team(org.id, { name: "Readers" });
    await make.teamMember(team.id, org.id, user.id);
    await assign({ org: org.id, role: builtInRole("demo:viewer"), team: team.id, app: appA.id });
    const access = await myAccess(identityFor(user, org.id), auth(), { appId: String(appA.id) });
    expect(access.teams.map((t) => t.name)).toEqual(["Readers"]);
    expect(access.apps.map((app) => app.id)).toEqual([String(appA.id)]);
    expect(access.assignments).toEqual([
      { role: "Demo Viewer", appId: String(appA.id), appName: "Sales", via: "team Readers" },
    ]);
    const demo = access.effective?.modules.find((module) => module.id === "demo");
    expect(demo?.actions.find((action) => action.action === "demo:project:read")?.state).toBe("allowed");
  });

  it("refuses another person's records and Apps the person can't reach", async () => {
    const { org, user, appB } = await world();
    const other = await make.user();
    await make.orgMember(org.id, other.id);
    const { row } = await createMyToken(identityFor(other, org.id), auth(), { name: "Theirs", expiresAt: inDays(5) });
    expect(await code(revokeMyToken(identityFor(user, org.id), auth(), { id: String(row?.id) }))).toBe("not-found");
    expect(await code(rotateMyToken(identityFor(user, org.id), auth(), { id: String(row?.id) }))).toBe("not-found");
    expect(await code(myAccess(identityFor(user, org.id), auth(), { appId: String(appB.id) }))).toBe("not-found");
  });

  it("shows the org's licensed modules and single sign-on requirement", async () => {
    const { org, user } = await world();
    await make.entitlement(org.id, { module_id: "paid" });
    const view = await orgView(identityFor(user, org.id), auth());
    expect(view).toMatchObject({ name: String(org.name), requiresSso: false });
    expect(view.licensedModules).toEqual([
      { moduleId: "paid", label: "Paid", expiresAt: null, stage: "active", nextStageAt: null },
    ]);
  });

  it("lists every paid module in any stage with its stage and next stage, the plan, and no seat holders (009)", async () => {
    const { org, user } = await world();
    const ended = new Date(Date.now() - 5 * 86_400_000);
    await make.entitlement(org.id, { module_id: "paid", expires_at: ended, limits: { seats: 3 } });
    await make.entitlement(org.id, { module_id: "gone", expires_at: new Date(Date.now() - 90 * 86_400_000) });
    const view = await orgView(identityFor(user, org.id), auth());
    expect(view.plan).toBeNull();
    expect(view.licensedModules).toEqual([
      { moduleId: "gone", label: "gone", expiresAt: expect.any(String), stage: "locked", nextStageAt: null },
      {
        moduleId: "paid",
        label: "Paid",
        expiresAt: ended.toISOString(),
        stage: "grace",
        nextStageAt: new Date(ended.getTime() + 14 * 86_400_000).toISOString(),
      },
    ]);
    expect(JSON.stringify(view)).not.toMatch(/seat/i);
  });

  it("returns no modules and no plan for an org with no license", async () => {
    const { org, user } = await world();
    const view = await orgView(identityFor(user, org.id), auth());
    expect(view).toMatchObject({ plan: null, licensedModules: [] });
  });
});
