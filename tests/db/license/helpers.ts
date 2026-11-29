/**
 * Helpers for feature 009's integration tests: a console with paid modules on a migrated test database, a test
 * license signer whose public key the process accepts, and Org Owners and others with an Access.
 */

import { afterAll, beforeAll } from "vitest";
import { z } from "zod";

import { defineModule } from "../../../src/platform/module/define-module.ts";
import type { Access } from "../../../src/server/authz/access.ts";
import { claims, createTestSigner, type LicenseClaims, type TestSigner } from "../../support/license-signer.ts";
import { appFor, fakeModule } from "../../unit/console/helpers.ts";
import { asUser, builtInRole, worlds } from "../authz/helpers.ts";
import { createTestConsole, type TestConsole } from "../console/helpers.ts";
import type { TestDatabase } from "../helpers.ts";
import { randomUUID } from "node:crypto";

export const DAY_MS = 86_400_000;
const seconds = (ms: number) => Math.floor(ms / 1000);

/** The console's modules: free `notes`, and paid `reports` and `compliance`. */
export function licenseModules() {
  return [
    defineModule(fakeModule("notes")),
    defineModule(
      fakeModule("reports", {
        app: appFor("reports", {
          license: { required: true },
          settings: { label: "Reports", schema: z.object({ days: z.number().optional() }), defaults: {} },
        }),
        nav: [{ label: "Reports", page: "items", action: "reports:item:read" }],
      }),
    ),
    defineModule(
      fakeModule("compliance", {
        app: appFor("compliance", { license: { required: true } }),
        nav: [{ label: "Compliance", page: "items", action: "compliance:item:read" }],
      }),
    ),
  ];
}

export type LicenseWorld = {
  setup: TestConsole;
  signer: TestSigner;
  /** The product's own signer, whose public key the console gets in `licensing.publicKeys`. */
  product: TestSigner;
  /** Signs claims for an org, ending `endsInDays` from now. */
  keyFor(orgId: unknown, endsInDays?: number, overrides?: Partial<LicenseClaims>): Promise<string>;
  installationId(): Promise<string>;
  /** An org with an Org Owner (who also holds the paid modules' Owner roles), an Org Admin and a Security Admin. */
  org(): Promise<{
    org: Record<string, unknown>;
    owner: Record<string, unknown>;
    admin: Record<string, unknown>;
    asOwner: () => Access;
    asAdmin: () => Access;
    /** Feature 013: holds no org-level changes, the license among them. */
    asSecurityAdmin: () => Access;
  }>;
};

export function licenseWorld(
  database: () => TestDatabase,
  options: { keys?: boolean; orgMode?: "single" | "multi" } = {},
): () => LicenseWorld {
  const { make, assign } = worlds(database);
  let world: LicenseWorld | undefined;
  const saved = process.env.CORE_PLATFORM_LICENSE_TEST_KEYS;
  beforeAll(async () => {
    const signer = await createTestSigner();
    const product = await createTestSigner({ kid: `product-${randomUUID().slice(0, 8)}` });
    process.env.CORE_PLATFORM_LICENSE_TEST_KEYS = JSON.stringify(signer.publicJwks);
    const setup = createTestConsole(database(), licenseModules(), {
      licensing: { publicKeys: product.publicJwks, ...(options.keys === false ? { keys: false } : {}) },
      ...(options.orgMode ? { orgMode: options.orgMode } : {}),
    });
    await setup.cp.authz.syncBuiltIns();
    const installationId = async () =>
      String((await database().query("select id from core_platform.installation"))[0]?.id);
    world = {
      setup,
      signer,
      product,
      installationId,
      async keyFor(orgId, endsInDays = 365, overrides = {}) {
        const now = Date.now();
        return signer.sign(
          claims({
            scope: orgId === null ? { installation: await installationId() } : { org: String(orgId) },
            iat: seconds(now - 400 * DAY_MS),
            nbf: seconds(now - 400 * DAY_MS),
            exp: seconds(now + endsInDays * DAY_MS),
            ...overrides,
          }),
        );
      },
      async org() {
        const { org, user: owner } = await make.member();
        const admin = await make.user();
        await make.orgMember(org.id, admin.id);
        await assign({ org: org.id, role: builtInRole("platform:org-owner"), user: owner.id });
        await assign({ org: org.id, role: builtInRole("reports:owner"), user: owner.id });
        await assign({ org: org.id, role: builtInRole("platform:org-admin"), user: admin.id });
        const securityAdmin = await make.user();
        await make.orgMember(org.id, securityAdmin.id);
        await assign({ org: org.id, role: builtInRole("platform:security-admin"), user: securityAdmin.id });
        return {
          org,
          owner,
          admin,
          asOwner: () => asUser(setup.cp.authz, owner, org.id),
          asAdmin: () => asUser(setup.cp.authz, admin, org.id),
          asSecurityAdmin: () => asUser(setup.cp.authz, securityAdmin, org.id),
        };
      },
    };
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.CORE_PLATFORM_LICENSE_TEST_KEYS;
    else process.env.CORE_PLATFORM_LICENSE_TEST_KEYS = saved;
  });
  return () => {
    if (!world) throw new Error("The license world isn't ready yet; use it inside a test or hook.");
    return world;
  };
}

/** The code of a refused call, or "ok". */
export async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    const known = error as { code?: string; detail?: { reason?: string } };
    if (known.code === "invalid" && known.detail?.reason) return `invalid:${known.detail.reason}`;
    if (known.code) return known.code;
    throw error;
  }
}

export async function auditActions(database: () => TestDatabase, orgId: unknown, prefix: string) {
  return database().query<{ action: string; details: Record<string, unknown>; actor_type: string; source: string }>(
    `select action, details, actor_type, source from core_platform.audit_log
      where org_id is not distinct from $1 and action like $2 order by at, id`,
    [orgId, `${prefix}%`],
  );
}
