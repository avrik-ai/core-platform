/**
 * US4, SC-009: no column can hold a plain API key or cloud credential (FR-012, FR-013). Feature 008 repeats the scan
 * once it creates real keys.
 */
import { describe, expect, it, vi } from "vitest";

import { createPersonalToken } from "../../src/server/auth/admin.ts";
import { internalsOf } from "../../src/server/auth/internals.ts";
import { apiCall } from "./api/call.ts";
import { BASE_URL } from "./auth/helpers.ts";
import { factories, outcome, PG } from "./factories.ts";
import { migratedDatabase } from "./helpers.ts";
import { createTestKeys, keysWorlds, type TestKeys } from "./keys/helpers.ts";
import { randomBytes } from "node:crypto";

describe("secrets in storage", () => {
  const database = migratedDatabase();
  const make = factories(database);

  it("holds key or credential material only in columns made for it", async () => {
    const columns = await database().query<{ name: string }>(`
      select table_name || '.' || column_name as name from information_schema.columns
       where table_schema = 'core_platform' and table_name not like '\\_\\_%'
         and (column_name ~ '(key|secret|credential|password|token)' or column_name like '%hash%')
       order by 1`);
    // Each column is listed with why it's safe. A new one fails this test until someone adds it with a reason.
    expect(columns.map((column) => column.name)).toEqual([
      "accounts.access_token", // an identity provider's token, encrypted (account.encryptOAuthTokens, feature 003)
      "accounts.access_token_expires_at", // a time
      "accounts.id_token", // an identity provider's signed statement of who signed in; it can't call the provider
      "accounts.password", // a scrypt hash (FR-003)
      "accounts.refresh_token", // encrypted, like access_token
      "accounts.refresh_token_expires_at", // a time
      "api_key_rate.key_id", // an api_keys id, not key material (feature 008 research R6)
      "api_key_refusals.key_id", // an api_keys id, not key material (feature 008 research R6)
      "api_keys.key_hash", // a SHA-256 (feature 003 research R13)
      "api_keys.key_prefix", // the non-secret part
      "authz_versions.key", // an org id or "builtins", not a secret (feature 004)
      "backend_credentials.key_hash", // a SHA-256 (feature 004 research R15)
      "backend_credentials.key_prefix", // the non-secret part
      "backend_identities.public_key", // a backend's Ed25519 public key; its private key is never stored
      "cloud_accounts.credential_ref", // a reference to a secret store
      "invitations.email_key", // the invited address, lowercased for matching
      "invitations.token_hash", // a SHA-256 of a random link token (feature 005 research R4)
      "jwks.private_key", // encrypted with the auth secret (FR-026)
      "jwks.public_key", // public
      "licenses.key", // a license key: signed and meant to be shown to its holder, never written to the audit log (009)
      "org_domains.verification_token", // public: the org puts it in a DNS record to prove it owns the domain
      "permission_sets.builtin_key", // a built-in permission set's name, such as "insights:viewer"
      "policies.system_key", // the name of a system policy, such as "org-boundary"
      "published_bundles.key_version", // which installation key version encrypted and signed it
      "published_keys.key_version", // which installation key version signed it
      "published_manifest.key_version", // which installation key version signed it
      "rate_limits.key", // a source and path, not a secret
      "roles.builtin_key", // a built-in role's name, such as "platform:org-owner"
      // The SCIM plugin's *_key columns are SHA-256 lookup keys over ids and names, except order_key.
      "scim_connection_bindings.connection_key",
      "scim_group_members.membership_key",
      "scim_groups.display_name_key",
      "scim_groups.external_id_key",
      "scim_groups.order_key", // a creation time and a random id, for paging
      "scim_identity_tombstones.external_id_key",
      "scim_projection_grants.grant_key",
      "scim_request_counts.token_id", // a scim_tokens id
      "scim_tokens.token_hash", // a SHA-256
      "scim_tokens.token_prefix", // the non-secret part
      "scim_users.connection_user_key",
      "scim_users.external_id_key",
      "scim_users.order_key", // as for scim_groups
      "scim_users.user_name_key",
      "sessions.token", // Better Auth's session token; the browser holds it in a signed cookie
      "sign_in_failures.account_key", // an HMAC of an email
      "team_scim_links.scim_token_id", // a scim_tokens id
      "trust_meta.password_deadline", // a time
    ]);
  });

  it("rejects a key hash that contains the key's prefix, the sign of a plain key stored by mistake", async () => {
    const org = await make.org();
    const serviceAccount = await make.serviceAccount(org.id);
    const prefix = "acp_live1234";
    const plainKey = `${prefix}${randomBytes(24).toString("hex")}`;
    expect(await outcome(make.apiKey(org.id, serviceAccount.id, { key_prefix: prefix, key_hash: plainKey }))).toBe(
      PG.checkViolation,
    );
  });

  it("holds none of the generated secrets after keys and cloud accounts are written", async () => {
    const org = await make.org();
    const serviceAccount = await make.serviceAccount(org.id);
    const secrets: string[] = [];
    for (let index = 0; index < 5; index++) {
      const secret = randomBytes(24).toString("hex");
      secrets.push(secret);
      const hash = (await import("node:crypto")).createHash("sha256").update(secret).digest("hex");
      await make.apiKey(org.id, serviceAccount.id, {
        key_prefix: `acp_${secret.slice(0, 8)}`,
        key_hash: `sha256:${hash}`,
      });
      const cloudSecret = randomBytes(24).toString("hex");
      secrets.push(cloudSecret);
      await make.cloudAccount(org.id, { credential_ref: `secretsmanager://avrik/cloud/${index}` });
    }

    const columns = await database().query<{ table_name: string; column_name: string }>(`
      select table_name, column_name from information_schema.columns
       where table_schema = 'core_platform' and data_type in ('text', 'jsonb', 'uuid')`);
    for (const { table_name, column_name } of columns) {
      for (const secret of secrets) {
        const found = await database().query(
          `select 1 from core_platform.${table_name} where ${column_name}::text like '%' || $1 || '%' limit 1`,
          // The prefix holds the first 8 characters by design, so scan for the secret part after it.
          [secret.slice(8)],
        );
        expect(found, `${table_name}.${column_name}`).toEqual([]);
      }
    }
  });

  it("shows a service account key only when it's created or rotated, and nowhere else (feature 008, SC-006)", async () => {
    let setup: TestKeys | undefined;
    const worlds = keysWorlds(database, () => setup as TestKeys);
    setup = createTestKeys(database());
    await setup.authz.syncBuiltIns();
    const logged: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map((arg) => (arg instanceof Error ? `${arg.message} ${arg.stack}` : String(arg))).join(" "));
      }),
    );
    try {
      const { org, owner } = await worlds.org();
      const { token } = await createPersonalToken(
        { db: internalsOf(setup.directory.auth).environment.db, baseURL: BASE_URL },
        {
          userId: String(owner.id),
          orgId: String(org.id),
          name: "Admin",
          expiresAt: new Date(Date.now() + 86_400_000),
          viaSsoSession: false,
        },
      );
      const call = (method: string, path: string, json?: unknown, credential = token) =>
        apiCall(setup.directory.auth, method, path, { token: credential, ...(json === undefined ? {} : { json }) });
      const later: string[] = [];
      const account = (await call("POST", "/service-accounts", { name: "Secretive" })).body as { id: string };
      const created = (await call("POST", `/service-accounts/${account.id}/keys`, { name: "First", days: 30 }))
        .body as { key: string; summary: { id: string } };
      const rotated = (
        await call("POST", `/service-accounts/${account.id}/keys/${created.summary.id}/rotate`, { overlap: "1h" })
      ).body as { key: string; summary: { id: string } };
      const secrets = [created.key, rotated.key].map((key) => key.slice(13));
      // Using the keys, exchanging them, and every later answer, errors included.
      later.push((await call("GET", "/service-accounts", undefined, created.key)).text);
      later.push((await call("GET", `/service-accounts/${account.id}`)).text);
      later.push((await call("GET", "/service-accounts")).text);
      later.push(
        (await call("POST", `/service-accounts/${account.id}/keys/${created.summary.id}/rotate`, { overlap: "1h" }))
          .text,
      );
      later.push((await call("POST", `/service-accounts/${account.id}/keys`, { name: "First", days: 30 })).text);
      later.push((await call("DELETE", `/service-accounts/${account.id}/keys/${created.summary.id}`)).text);
      later.push((await call("GET", "/service-accounts", undefined, created.key)).text);
      later.push((await call("GET", "/service-accounts", undefined, `${rotated.key.slice(0, -1)}x`)).text);
      const exchanged = await setup.directory.auth.apiHandler.POST(
        new Request(`${BASE_URL}/api/core-platform/v1/auth/token`, {
          method: "POST",
          headers: { authorization: `Bearer ${rotated.key}`, "content-type": "application/json" },
          body: "{}",
        }),
      );
      later.push(await exchanged.text());
      for (const text of later) for (const secret of secrets) expect(text).not.toContain(secret);
      for (const line of logged) for (const secret of secrets) expect(line).not.toContain(secret);

      const columns = await database().query<{ table_name: string; column_name: string }>(`
        select table_name, column_name from information_schema.columns
         where table_schema = 'core_platform' and data_type in ('text', 'jsonb', 'uuid')`);
      for (const { table_name, column_name } of columns) {
        for (const secret of secrets) {
          const found = await database().query(
            `select 1 from core_platform.${table_name} where ${column_name}::text like '%' || $1 || '%' limit 1`,
            [secret],
          );
          expect(found, `${table_name}.${column_name}`).toEqual([]);
        }
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
