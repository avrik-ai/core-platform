/**
 * US4, SC-009: no column can hold a plain API key or cloud credential (FR-012, FR-013). Feature 008 repeats the scan
 * once it creates real keys.
 */
import { describe, expect, it } from "vitest";

import { factories, outcome, PG } from "./factories.ts";
import { migratedDatabase } from "./helpers.ts";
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
      "api_keys.key_hash", // a SHA-256 (feature 003 research R13)
      "api_keys.key_prefix", // the non-secret part
      "authz_versions.key", // an org id or "builtins", not a secret (feature 004)
      "backend_credentials.key_hash", // a SHA-256 (feature 004 research R15)
      "backend_credentials.key_prefix", // the non-secret part
      "cloud_accounts.credential_ref", // a reference to a secret store
      "invitations.email_key", // the invited address, lowercased for matching
      "invitations.token_hash", // a SHA-256 of a random link token (feature 005 research R4)
      "jwks.private_key", // encrypted with the auth secret (FR-026)
      "jwks.public_key", // public
      "licenses.key", // a license key: signed and meant to be shown to its holder, never written to the audit log (009)
      "org_domains.verification_token", // published in DNS by design
      "permission_sets.builtin_key", // a built-in permission set's name, such as "insights:viewer"
      "policies.system_key", // the name of a system policy, such as "org-boundary"
      "rate_limits.key", // a source and path, not a secret
      "roles.builtin_key", // a built-in role's name, such as "platform:org-owner"
      // The SCIM plugin's lookup keys: normalized copies of names and ids, for uniqueness and ordering.
      "scim_connection_bindings.connection_key",
      "scim_group_members.membership_key",
      "scim_groups.display_name_key",
      "scim_groups.external_id_key",
      "scim_groups.order_key",
      "scim_identity_tombstones.external_id_key",
      "scim_projection_grants.grant_key",
      "scim_tokens.token_hash", // a SHA-256 (FR-019)
      "scim_tokens.token_prefix", // the non-secret part
      "scim_users.connection_user_key",
      "scim_users.external_id_key",
      "scim_users.order_key",
      "scim_users.user_name_key",
      "sessions.token", // Better Auth's session token; the browser holds it in a signed cookie
      "sign_in_failures.account_key", // an HMAC of an email
      "team_scim_links.scim_token_id", // an id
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
});
