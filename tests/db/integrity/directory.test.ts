/**
 * Feature 005's storage rules (task T006, data-model.md): invitations, images, the org logo, scheduled deletion
 * columns, and which App changes bump an org's authorization version.
 */

import { describe, expect, it } from "vitest";

import { newId } from "../../../src/db/ids.ts";
import { builtinId } from "../../../src/server/authz/builtins.ts";
import { factories, outcome, PG } from "../factories.ts";
import { migratedDatabase } from "../helpers.ts";
import { createHash, randomBytes } from "node:crypto";

const tokenHash = () => createHash("sha256").update(randomBytes(32)).digest("hex");

describe("directory storage rules", () => {
  const database = migratedDatabase();
  const make = factories(database);
  const query = (text: string, values: unknown[] = []) => database().query(text, values);

  const invitation = (orgId: unknown, row: Record<string, unknown> = {}) => {
    const email = String(row.email ?? `invitee-${newId().slice(-8)}@example.com`);
    return make.insert("invitations", {
      id: newId(),
      org_id: orgId,
      email,
      email_key: email.trim().toLowerCase(),
      roles: JSON.stringify([]),
      token_hash: tokenHash(),
      expires_at: new Date(Date.now() + 7 * 86_400_000),
      ...row,
    });
  };
  const orgVersion = async (orgId: unknown) =>
    Number(
      (await query("select version from core_platform.authz_versions where key = $1", [`org:${orgId}`]))[0]?.version ??
        0,
    );
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const image = (row: Record<string, unknown>) =>
    make.insert("images", { id: newId(), content_type: "image/png", bytes: png, sha256: "b".repeat(64), ...row });

  it("keeps one open invitation per address, allowing at most one outcome", async () => {
    const org = await make.org();
    const user = await make.user();
    const first = await invitation(org.id, { email: "Dup@Example.com" });
    expect(await outcome(invitation(org.id, { email: "dup@example.com" }))).toBe(PG.uniqueViolation);
    await query("update core_platform.invitations set replaced_at = now() where id = $1", [first.id]);
    await invitation(org.id, { email: "dup@example.com" });
    expect(
      await outcome(
        query(
          "update core_platform.invitations set accepted_at = now(), accepted_by = $2, replaced_at = now() where id = $1",
          [first.id, user.id],
        ),
      ),
    ).toBe(PG.checkViolation);
    expect(
      await outcome(query("update core_platform.invitations set accepted_at = now() where id = $1", [first.id])),
    ).toBe(PG.checkViolation);
  });

  it("normalizes the email key and refuses malformed tokens", async () => {
    const org = await make.org();
    expect(await outcome(invitation(org.id, { email: "A@example.com", email_key: "A@example.com" }))).toBe(
      PG.checkViolation,
    );
    expect(await outcome(invitation(org.id, { token_hash: "not-a-hash" }))).toBe(PG.checkViolation);
  });

  it("needs App roles for invitations from an App, and only the org's roles and Apps", async () => {
    const org = await make.org();
    const other = await make.org();
    const app = await make.app(org.id);
    const otherApp = await make.app(other.id);
    const role = await make.role(org.id, { scope: "app" });
    const otherRole = await make.role(other.id, { scope: "app" });
    expect(await outcome(invitation(org.id, { source_app_id: app.id }))).toBe(PG.checkViolation);
    expect(
      await outcome(
        invitation(org.id, { source_app_id: app.id, roles: JSON.stringify([{ roleId: role.id, appId: null }]) }),
      ),
    ).toBe(PG.checkViolation);
    expect(
      await outcome(
        invitation(org.id, { source_app_id: app.id, roles: JSON.stringify([{ roleId: role.id, appId: app.id }]) }),
      ),
    ).toBe("ok");
    expect(await outcome(invitation(org.id, { source_app_id: otherApp.id, roles: JSON.stringify([]) }))).toBe(
      PG.checkViolation,
    );
    expect(await outcome(invitation(org.id, { roles: JSON.stringify([{ roleId: otherRole.id, appId: null }]) }))).toBe(
      PG.checkViolation,
    );
    expect(
      await outcome(invitation(org.id, { roles: JSON.stringify([{ roleId: role.id, appId: otherApp.id }]) })),
    ).toBe(PG.checkViolation);
    expect(
      await outcome(
        invitation(org.id, {
          roles: JSON.stringify([{ roleId: builtinId("role", "platform:org-admin"), appId: null }]),
        }),
      ),
    ).toBe(PG.checkViolation); // built-ins exist only after the sync; an unknown id is refused like another org's
    expect(
      await outcome(
        invitation(org.id, {
          roles: JSON.stringify(Array.from({ length: 21 }, () => ({ roleId: role.id, appId: null }))),
        }),
      ),
    ).toBe(PG.checkViolation);
  });

  it("ties images to their owner and limits their size", async () => {
    const org = await make.org();
    const user = await make.user();
    expect(await outcome(image({ kind: "avatar", user_id: user.id }))).toBe("ok");
    expect(await outcome(image({ kind: "avatar", org_id: org.id }))).toBe(PG.checkViolation);
    expect(await outcome(image({ kind: "org_logo", org_id: org.id, user_id: user.id }))).toBe(PG.checkViolation);
    expect(await outcome(image({ kind: "org_logo", org_id: org.id, content_type: "image/svg+xml" }))).toBe(
      PG.checkViolation,
    );
    expect(await outcome(image({ kind: "org_logo", org_id: org.id, bytes: Buffer.alloc(524_289, 1) }))).toBe(
      PG.checkViolation,
    );
  });

  it("accepts only the org's own logo image", async () => {
    const org = await make.org();
    const other = await make.org();
    const user = await make.user();
    const own = await image({ kind: "org_logo", org_id: org.id });
    const foreign = await image({ kind: "org_logo", org_id: other.id });
    const avatar = await image({ kind: "avatar", user_id: user.id });
    expect(
      await outcome(query("update core_platform.orgs set logo_image_id = $2 where id = $1", [org.id, own.id])),
    ).toBe("ok");
    for (const wrong of [foreign.id, avatar.id, newId()]) {
      expect(
        await outcome(query("update core_platform.orgs set logo_image_id = $2 where id = $1", [org.id, wrong])),
      ).toBe(PG.checkViolation);
    }
  });

  it("sets a restore deadline only on removed orgs", async () => {
    const org = await make.org();
    expect(
      await outcome(
        query("update core_platform.orgs set restorable_until = now() + interval '30 days' where id = $1", [org.id]),
      ),
    ).toBe(PG.checkViolation);
    expect(
      await outcome(
        query(
          "update core_platform.orgs set removed_at = now(), restorable_until = now() + interval '30 days' where id = $1",
          [org.id],
        ),
      ),
    ).toBe("ok");
  });

  it("lets one person hold the same built-in role in two orgs, but not twice in one org", async () => {
    const user = await make.user();
    const first = await make.org();
    const second = await make.org();
    await make.orgMember(first.id, user.id);
    await make.orgMember(second.id, user.id);
    // A role shared by every org, as built-in roles are. Only the built-in sync may change these rows, not create them.
    const [role] = await query(
      `insert into core_platform.roles (id, org_id, name, scope, builtin_key) values ($1, null, $2, 'org', $3)
       returning id`,
      [newId(), `Shared ${newId().slice(-6)}`, `test:shared-${newId().slice(-6)}`],
    );
    const assign = (orgId: unknown) =>
      make.roleAssignment({ org_id: orgId, role_id: role?.id, principal_type: "user", user_id: user.id });
    expect(await outcome(assign(first.id))).toBe("ok");
    expect(await outcome(assign(second.id))).toBe("ok");
    expect(await outcome(assign(first.id))).toBe(PG.uniqueViolation);
  });

  it("bumps the org's authorization version when an App's modules change, and not for its name", async () => {
    const org = await make.org();
    const app = await make.app(org.id);
    const before = await orgVersion(org.id);
    await query("update core_platform.apps set name = 'Renamed' where id = $1", [app.id]);
    expect(await orgVersion(org.id)).toBe(before);
    await query(`update core_platform.apps set enabled_modules = '["demo", "paid"]' where id = $1`, [app.id]);
    const after = await orgVersion(org.id);
    expect(after).toBeGreaterThan(before);
    await query(`update core_platform.apps set enabled_modules = '["demo", "paid"]' where id = $1`, [app.id]);
    expect(await orgVersion(org.id)).toBe(after);
  });
});
