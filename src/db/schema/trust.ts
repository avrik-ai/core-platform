/**
 * The platform's own record of its protection (src/server/trust): whether the installation is protected, and which
 * installation key versions it has used. Neither holds a secret.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  integer,
  jsonb,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { corePlatform, createdAt, id, maxLengthCheck, nameCheck, seal } from "./columns";
import { orgs } from "./identity";

export const trustMeta = corePlatform.table(
  "trust_meta",
  {
    id: boolean("id").primaryKey().default(true),
    /** Set by `core-platform trust upgrade` once every record is sealed. The console refuses to start while null. */
    protectedAt: timestamp("protected_at", { withTimezone: true }),
    /** Which upgrade steps are done, so an interrupted upgrade picks up where it stopped. */
    upgradeProgress: jsonb("upgrade_progress").$type<Record<string, unknown>>().notNull().default({}),
    /** After this, a password still in the format from before protection no longer signs in. */
    passwordDeadline: timestamp("password_deadline", { withTimezone: true }),
  },
  (t) => [check("trust_meta_one_row", sql`${t.id}`)],
);

export const trustKeys = corePlatform.table("trust_keys", {
  version: integer("version").primaryKey(),
  /** Tells whether a configured key is this installation's (src/server/trust/keys.ts). Not secret. */
  checkValue: text("check_value").notNull(),
  /** The root public value for this version, for display. Backends never read it from here. */
  rootPublic: text("root_public").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  retiredAt: timestamp("retired_at", { withTimezone: true }),
});

/**
 * The audit log's chain (src/server/audit/segments.ts): per org, or the installation (`scope` "install"), consecutive
 * segments of records, each holding every record's keyed checksum and chained to the one before. Append-only.
 */
export const auditSegments = corePlatform.table(
  "audit_segments",
  {
    scope: text("scope").notNull(),
    number: integer("number").notNull(),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull(),
    lastId: text("last_id").notNull(),
    /** [record id, its time in milliseconds, its checksum], in (time, id) order. */
    records: jsonb("records").$type<[string, number, string][]>().notNull(),
    /** HMAC over the previous segment's chain, this segment's scope, number and records. */
    chain: text("chain").notNull(),
    /** Records written before the installation was protected, chained by `trust upgrade`. */
    preProtection: boolean("pre_protection").notNull().default(false),
    closedAt: timestamp("closed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "audit_segments_pk", columns: [t.scope, t.number] })],
);

/**
 * A Go or Python backend that reads the published tables and reports through the inbox (docs/authz.md). Its private
 * key is printed once, by `core-platform trust backend add`, and never stored.
 */
export const backendIdentities = corePlatform.table(
  "backend_identities",
  {
    id: id(),
    /** The audit `source` of what it reports. */
    name: text("name").notNull(),
    /** Ed25519, `cpb1.<base64url>`. */
    publicKey: text("public_key").notNull(),
    createdAt: createdAt(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /** When the console last collected a batch from it. Not sealed. */
    lastBatchAt: timestamp("last_batch_at", { withTimezone: true }),
    seal: seal(),
  },
  (t) => [
    nameCheck("backend_identities_name_valid", t.name, 100),
    maxLengthCheck("backend_identities_public_key_length", t.publicKey, 100, 10),
    uniqueIndex("backend_identities_name_unique").on(sql`lower(${t.name})`).where(sql`${t.revokedAt} is null`),
  ],
);

/** How a table outside the platform's own is sealed, as it was when it came under seal (src/server/trust/extension-tables.ts). */
export type SealedTableRecord = {
  /** Every column in order, the seal included. `type` is Drizzle's column type. */
  columns: { property: string; name: string; type: string; timeZone?: boolean }[];
  primaryKey: string[];
  /** Property names the seal leaves out, sorted. */
  excluded: string[];
  scope: string;
  restricts: boolean;
  orgProperty?: string;
  stateKey?: { prefix: string; property: string };
};

/**
 * The tables that came under seal on their own: an extension's, and the platform's tables that joined the seal after
 * installations were already protected (src/server/trust/registry.ts, LATER_DEFINITIONS). A table joins when
 * `core-platform trust upgrade` seals its records; from then on a record of it without a valid seal is a change made
 * outside the platform, never one to seal as it is. The shape lets commands that load no extension check its records.
 */
export const sealedExtensionTables = corePlatform.table(
  "sealed_extension_tables",
  {
    /** The table's name, unique among sealed tables whatever its schema. */
    name: text("name").primaryKey(),
    schema: text("schema").notNull(),
    definition: jsonb("definition").$type<SealedTableRecord>().notNull(),
    createdAt: createdAt(),
    seal: seal(),
  },
  (t) => [
    maxLengthCheck("sealed_extension_tables_name_length", t.name, 63, 1),
    maxLengthCheck("sealed_extension_tables_schema_length", t.schema, 63, 1),
  ],
);

/**
 * What backends read (src/server/trust/publish.ts): each org's bundle, encrypted under the bundle read key and signed
 * with the publishing key. Text columns hold exactly the bytes signed, base64url where binary.
 */
export const publishedBundles = corePlatform.table("published_bundles", {
  orgId: uuid("org_id")
    .primaryKey()
    .references(() => orgs.id, { onDelete: "cascade" }),
  version: bigint("version", { mode: "number" }).notNull(),
  keyVersion: integer("key_version").notNull(),
  nonce: text("nonce").notNull(),
  payload: text("payload").notNull(),
  signature: text("signature").notNull(),
  /** What the bundle was built from, so an unchanged org isn't rebuilt. Not signed: changing it only rebuilds. */
  source: text("source").notNull(),
  /** When the bundle's licensing terms change by time, so it's rebuilt then. */
  refreshAt: timestamp("refresh_at", { withTimezone: true }),
  publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
});

/** The token verification keys (public halves only), signed. One row. */
export const publishedKeys = corePlatform.table(
  "published_keys",
  {
    id: boolean("id").primaryKey().default(true),
    version: bigint("version", { mode: "number" }).notNull(),
    keyVersion: integer("key_version").notNull(),
    jwks: text("jwks").notNull(),
    signature: text("signature").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("published_keys_one_row", sql`${t.id}`)],
);

/** Every org's bundle version and lock, the key set's version and the registered backends, signed. One row. */
export const publishedManifest = corePlatform.table(
  "published_manifest",
  {
    id: boolean("id").primaryKey().default(true),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    keyVersion: integer("key_version").notNull(),
    body: text("body").notNull(),
    signature: text("signature").notNull(),
  },
  (t) => [check("published_manifest_one_row", sql`${t.id}`)],
);

/**
 * Signed batches of decision records and module events from backends, collected by the console and deleted. Each
 * backend process writes its own stream, numbered from 1, each batch linked to the one before.
 */
export const auditInbox = corePlatform.table(
  "audit_inbox",
  {
    /** Not a foreign key, so an unknown id is an alert rather than a refused insert. */
    backendId: uuid("backend_id").notNull(),
    /** Chosen by the backend process when it starts. */
    stream: uuid("stream").notNull(),
    batch: bigint("batch", { mode: "number" }).notNull(),
    kind: text("kind").notNull(),
    payload: text("payload").notNull(),
    previous: text("previous").notNull(),
    signature: text("signature").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "audit_inbox_pk", columns: [t.backendId, t.stream, t.batch] }),
    check("audit_inbox_kind_valid", sql`${t.kind} in ('decisions', 'events')`),
    check("audit_inbox_payload_size", sql`octet_length(${t.payload}) <= 1048576`),
  ],
);

/** How far the console has collected each backend stream: its last batch and the SHA-256 of that batch's signature. */
export const inboxStreams = corePlatform.table(
  "inbox_streams",
  {
    backendId: uuid("backend_id").notNull(),
    stream: uuid("stream").notNull(),
    lastBatch: bigint("last_batch", { mode: "number" }).notNull(),
    lastLink: text("last_link").notNull(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: "inbox_streams_pk", columns: [t.backendId, t.stream] })],
);
