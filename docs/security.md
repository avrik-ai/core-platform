# Protecting platform data

core-platform keeps its records in Postgres. This guide covers how it protects them from someone who can reach that
database but doesn't hold the installation's key: someone with a copy of a backup, a SQL login, or even the table
owner's role. It covers the installation key, protecting an installation, and what to keep apart.

## 1. What's protected, and the limit

Every record that grants, shapes or restricts access is **sealed**: it carries a keyed hash over its fields and its
identity, which only someone holding the installation key can make. That covers orgs, members, teams, Apps and their
modules, roles, permission sets, policies, role assignments, guardrails, service accounts, API keys, invitations,
sign-in requirements, verified domains, single sign-on connections, SCIM tokens and the console's copy of each SCIM
directory (its people, groups, group members and the teams they became), licenses and billing grants, cloud accounts,
users, sign-in accounts, password resets and email verifications, and the token-signing keys.

- **A record changed with SQL doesn't verify.** A seal covers a record's table, its primary key and every field that
  decides access, so changing a field, copying a record's seal to another record, or inserting a record with a made-up
  value all leave a record whose seal doesn't match.
- **A deleted or restored record is caught too.** Each group of records (an org's, the built-ins', and so on) has a
  signed statement that covers every record in it. A record that disappears, or an old copy of one put back, no longer
  matches the statement.
- **The platform won't approve a change made with SQL.** Before it changes a record, the platform checks that the
  record's old values match their seal. A record someone changed with SQL isn't sealed again by a later change the
  platform makes to it.
- **Changes outside the platform are refused.** Once an installation is protected, a database trigger refuses SQL that
  changes a sealed record unless the platform made it. That's a convenience, not the protection: someone who turns the
  triggers off still can't make a record the platform accepts.
- **The platform won't seal through a changed schema.** Before it seals anything, it checks that the `core_platform`
  schema's triggers, rules, row policies, column defaults and functions are the ones its migrations made, and that the
  database session finds Postgres's own functions first. Otherwise someone could add a trigger that writes a record of
  their own during one of the platform's changes; instead the change is refused and an alert raised.
- **Only the platform's own writes are sealed.** Code added to any other table, a product's or an extension's, can't
  have a record sealed during one of the platform's changes. The sealing trigger looks at what made each write, and
  accepts the platform's statement, a foreign key's own action and the platform's own trigger functions. It refuses a
  write that a trigger, a column default or any other function outside `core_platform` made. A rewrite rule leaves no
  such trace, so the platform seals nothing while a table outside `core_platform` has one: keep rules off the tables
  the platform's transactions write to, your own included.
- **Protection can't be switched off.** The record that an installation is protected, and of the key versions it has
  used, can't be cleared or removed, and a console that has seen the installation protected keeps treating it so.
  Recorded key versions count as that record too, for a console or an operator's command that starts later. A
  production console doesn't start when it can't check any of this, for example because the database is down. If
  that record is removed anyway, `core-platform trust upgrade` refuses to run while any record changed since,
  or has no seal, or any state key has no statement: it names them, and seals and signs nothing.
  A console's own record of what it has seen (section 5) counts as that record too, so removing every trace from
  the database, key versions included, doesn't make the installation look new to a console that has run against it.

The limit: these protections hold against **database access alone**. Someone who holds the installation key as well as
the database can do anything the platform can. Keep the key and the database apart (section 4).

For SCIM, a person or group membership in the directory's copy that doesn't verify grants nothing. A person whose
record doesn't verify loses the membership the directory gave them. A group whose records don't add up keeps its team
and the team's roles, but the team loses its members until an operator repairs the group's records (section 5). Each
one raises an alert.

An installation protected on an earlier version brings the SCIM directory's existing records under seal once, as they
are, with `core-platform trust upgrade` after migrating. Until then a production console doesn't start, and says so.
While the tables are still empty, a console brings them under seal as it starts.

### What a copy of the database shows

- **Passwords** are stored as a keyed hash: an HMAC under the installation key, then scrypt. Without the key, nobody
  can test a password against it, not even a common one. Passwords stored before an installation was protected keep
  working for 90 days after `core-platform trust upgrade`, and each takes the keyed form the next time its owner signs
  in; after that, its owner resets their password by email. `core-platform trust status` counts the ones left.
- **Policies** are stored encrypted, bound to the record they belong to, so a copy shows no policy text, and a policy
  copied to another record doesn't decrypt there. One that doesn't decrypt locks its org, like a failed seal.
- **API keys, personal tokens and links** are stored only as SHA-256 hashes of random values, which can't be reversed.
  Their records are sealed too, so a hash written in with SQL opens nothing.

## 2. The installation key

The installation key is 32 random bytes. Every protection derives its own key from it, so learning one of them reveals
no other. It's written `cpk1.<version>.<43 characters>`.

Create one with:

```bash
core-platform trust init --out /run/secrets/core-platform-master.key
```

It writes the key to a file only its owner can read, never replaces an existing file, and prints two things once:

- **a recovery copy** of the key. Store it apart from the database and from its backups. Without the key, nobody can
  sign in and access records can't be read: there's no way to recover them.
- **the root public value** (`cpp1.<version>.<…>`). It isn't secret. Backends use it to check what the console
  publishes for them.

The console, the CLI and the seeds read the key at startup, from the first of:

| Setting | |
| --- | --- |
| `CORE_PLATFORM_MASTER_KEY` | The key itself, or several separated by commas |
| `CORE_PLATFORM_MASTER_KEY_FILE` | A file holding the key, or several, one per line |

Nobody needs to be present: there's no passphrase, so a console restarts on its own. Outside production, with neither
set, the platform creates `./.core-platform/master.key` the first time and uses it, so development needs no setup. A
production console never creates a key; it refuses to start without one and names both settings.

Every process that shares a database needs the same key: the console, every console instance, and the CLI. The
starter's `compose.yaml` sets a fixed development key for this; a deployment creates its own. That key and the
compose files' auth secrets are published, so a production console refuses them unless
`CORE_PLATFORM_ALLOW_DEVELOPMENT_SECRETS=1` is set, which the compose files do for a local demonstration. Never set it
in a deployment.

A console can take its key from somewhere else, such as a secrets service, with a key provider:

```ts
createConsole({
  // ...
  trust: { keys: { id: "my-secrets", load: async () => parseMyKeys(await fetchSecret()) } },
});
```

A provider is asked once, when the console starts, and the key is kept in memory: no request depends on the provider
being reachable. A provider given in code takes the place of every setting below.

### Keys in a cloud key service

The key can be held wrapped by a cloud key service, so the deployment never holds it in plain form. Four are supported:

| Key service | `--key-service` | The key (`--key`) | Credentials |
| --- | --- | --- | --- |
| AWS KMS | `aws-kms` | A symmetric key's ARN, id or alias | The AWS SDK's default chain: an instance or task role, IRSA, `AWS_*` settings |
| Google Cloud KMS | `gcp-kms` | A symmetric key's name, `projects/…/locations/…/keyRings/…/cryptoKeys/…` | Application Default Credentials |
| Azure Key Vault | `azure-key-vault` | An RSA key's URL, `https://<vault>.vault.azure.net/keys/<name>` | `DefaultAzureCredential`: a managed identity, `AZURE_*` settings |
| HashiCorp Vault Transit | `vault-transit` | `<mount>/<key name>`, such as `transit/core-platform`, of type `aes256-gcm96` | `VAULT_ADDR` with `VAULT_TOKEN`, AppRole (`VAULT_ROLE_ID`, `VAULT_SECRET_ID`) or Kubernetes (`VAULT_K8S_ROLE`); `VAULT_NAMESPACE` and `VAULT_CACERT` as Vault's tools read them |

Each process that holds the key needs permission to decrypt with the key service's key. `trust init` and
`trust wrap` also need permission to encrypt: `kms:Encrypt` and `kms:Decrypt` in AWS,
`cloudkms.cryptoKeyVersions.useToEncrypt` and `useToDecrypt` in Google Cloud, `wrapKey` and `unwrapKey` in Azure,
and `update` on `<mount>/encrypt/<name>` and `<mount>/decrypt/<name>` in Vault.

The SDK for the key service you choose is an optional dependency of `@avrik-ai/core-platform`, installed only when you
choose it. Vault Transit needs none. The published console image includes none of them, so it supports Vault Transit
as it is. For another key service, build an image with its SDK installed.

| Key service | Install |
| --- | --- |
| AWS KMS | `@aws-sdk/client-kms` |
| Google Cloud KMS | `@google-cloud/kms` |
| Azure Key Vault | `@azure/keyvault-keys` and `@azure/identity` |

Create a key already wrapped:

```bash
core-platform trust init --key-service aws-kms --key alias/core-platform --out /run/secrets/core-platform-master.key
```

Or wrap the key an installation already has, plain or wrapped, with its usual settings in place:

```bash
core-platform trust wrap --key-service vault-transit --key transit/core-platform --out master.key.wrapped
```

Either way, the file holds one wrapped value per key version, `cpw1.<key service>.<version>.<…>`, and goes where the
key went: `CORE_PLATFORM_MASTER_KEY_FILE`, or `CORE_PLATFORM_MASTER_KEY` without `--out`. Each wrapped value names its key
service and key, so nothing else needs setting. Nothing in the database changes: the key inside is the same key. To
leave a key service, run `trust unwrap` (section 7); to move to another, run `trust wrap` again with the new one.

- **Unwrapped once.** The console, the CLI and the seeds unwrap the key at startup and keep it in memory, so no
  request calls the key service. If the key service can't be reached at startup, they try for about 30 seconds, each
  call bounded by what's left, then refuse to start, naming the key service and the key. One already running is
  unaffected.
- **Bound to what it holds.** A wrapped value can only be unwrapped as the installation key of its own version. In
  AWS, the encryption context `core-platform` carries this binding. In Google Cloud and Vault, it's the associated
  data. With every key service, core-platform also checks the binding inside what it decrypts. A value moved to
  another setting or version refuses to start. Azure's RSA wrapping has no associated data, and anyone with the
  key's public half can wrap a value. That binds a value to its use but doesn't prove who made it, which is no
  weaker than a plain key in the same setting.
- **Refusals are final.** A key the service refuses, revoked access, a wrapped key mixed with plain ones, or an SDK
  that isn't installed stop the start with one message saying what to change. There's no fallback to another key.
- **The recovery copy still matters.** `trust init` shows the plain key once. Keep it apart from the database and the
  key service: if the key service's key is deleted, it's the only way back.

### Rotating the key

1. Create a new key with a higher version (`core-platform trust init` writes version 1; give the new one the next
   version, `cpk1.2.…`, with `trust init --version 2`) and add it to every process's keyring, keeping the old one:
   `CORE_PLATFORM_MASTER_KEY` takes several keys separated by commas, the key file one per line. With a key service,
   `trust init --version 2 --key-service … --key …` prints the new version wrapped; add it beside the old wrapped one.
2. Run `core-platform trust rotate`. It moves each group's records and its signed statement to the new version
   together, so everything keeps verifying while it runs, and encrypts every policy under it. Passwords move at
   their owners' next sign-in. A group whose records don't verify, or don't add up to its statement, isn't moved:
   repair it, then rotate again. So is a group holding records an extension seals, which the CLI doesn't know.
3. Give backends the new root public value it prints, alongside the old one.
4. `core-platform trust status` counts what each version still covers: records, passwords and policies, and the
   audit log's segments, which keep their version for as long as they're kept. Remove the old version from the
   keyrings only when nothing is left on it; until then, keep it.
5. Retire the old version from sealing. Once no access record is sealed under it, `trust status` says so and names
   the setting: `CORE_PLATFORM_SEAL_MIN_VERSION=2` for every process (or `trust: { minSealVersion: 2 }`). From then
   on a seal or a signed statement made with an older version is refused, though the old key is still in the keyring
   for audit segments and passwords. Do this whenever you rotate because a key may have leaked: until you do, someone
   who has the old key and can write to the database can still seal a record with it.

## 3. Protecting an installation

A new installation is protected when it's first seeded (`core-platform seed`) or, outside production, when its console
first starts. An existing installation is protected once, with:

```bash
core-platform trust upgrade
```

It seals every record, signs every group's statement, then records the key's check value (which tells a configured
key from another installation's, and reveals nothing about the key) and marks the installation protected. It picks up
where it stopped if it's interrupted. Once an installation is protected, running it again changes nothing.

First it checks the records the platform has already written: a record changed with SQL since, such as by a script
that fixed data by hand, would otherwise be sealed as it is. It lists the groups that changed and stops; check them,
then run `core-platform trust upgrade --accept-changes` to seal them as they are. A development console's first start
accepts them.

A production console refuses to start until the installation is protected, and refuses a key that isn't the
installation's, saying which; neither changes anything.

`core-platform trust status` reports whether the installation is protected, the key versions it has used and the ones
configured, and `core-platform trust public` prints the root public value again.

**Fixing data with SQL stops working.** A record changed with SQL no longer verifies. Use the operator commands
(`core-platform org …`, `authz …`, `keys …` and the others), which seal what they change.

### An extension's tables

An extension can declare tables of its own as sealed ([extensions.md](extensions.md)). Before protection,
`core-platform trust upgrade` seals them with everything else when it runs where the extension is loaded. On an
installation that's already protected, the extension's migrate command brings them under seal: it seals the records
each table holds then, counts them in their groups' statements, and records the table and its columns in
`sealed_extension_tables`, all in one transaction.

- **What a table holds when it joins is accepted as it is.** Run the extension's migrate command as part of the same
  upgrade that adds the table's seal, so nothing can be put in it in between.
- **After that, nothing is sealed as it is.** A record of that table with no valid seal was put there outside the
  platform. It doesn't verify, and its group is locked until it's repaired (section 5).
- **The record is itself sealed**, under the installation's statement. Removing it with SQL doesn't make the table look
  new: the installation's records then don't add up, and nothing is brought under seal until that's repaired.
- **Commands that load no extension check these tables too.** `core-platform trust verify`, `repair` and `rotate` read
  each table's columns from the record.
- A production console refuses to start while a table its extensions declare isn't under seal, and the platform
  writes nothing to such a table. Outside production, the console's start brings it under seal.
- A sealed table's columns can't change yet once it's under seal: the console refuses to start, saying which table.
- **Its triggers are checked, when the extension says what they are.** A table declared with a `schemaFingerprint`
  must have exactly the triggers, rules, row policies and column defaults its extension's migrations made. While it
  doesn't, the platform seals nothing written to it and a production console refuses to start. Someone who can
  change the table could otherwise add a trigger that rewrites a record as the platform writes it.
- **An extension's own triggers can't write sealed records.** A trigger function outside `core_platform` that
  changes a sealed table is refused (section 1). Write those records from the extension's code instead.

### Writing with SQL

Records that grant access are sealed, so SQL that writes them directly is refused. Test fixtures, and data fixes an
operator who holds the installation key means to accept as written, can use `withSealedSql` from
`@avrik-ai/core-platform/server`:

```ts
await withSealedSql(pool, async (query) => {
  await query("insert into core_platform.org_members (id, org_id, user_id) values ($1, $2, $3)", [id, orgId, userId]);
});
```

It runs everything in one transaction and seals what it wrote with the installation key, from the usual settings or
`{ keys }`. The platform's checks on who may change what don't apply to it, so never call it with anything a request
supplies.

## 4. When a check fails

The platform checks a record's seal where it uses it: when it builds an org's authorization data, when someone signs
in or makes a request, and when an API key, a token or a link is used.

- **A record that doesn't verify grants nothing.** A role assignment, team membership, billing grant or API key that
  fails is left out. A membership, service account, team or App that fails counts as disabled, since what it says
  can't be trusted either way.
- **A group that doesn't add up grants nothing.** When an org's records no longer match its signed statement (a
  record was added, removed or put back), or a record that takes access away fails (a permission set, a policy, a
  sign-in requirement, the org itself), the whole org grants nothing until it's repaired. The same goes for every org
  when a built-in role or policy fails. A sign-in requirement that fails also stops anyone entering its org.
- **A person whose records fail can't sign in.** Before a session is created, the person's user record and every one
  of their sign-in accounts must verify and be the current ones of their group, and so must the session and the person
  on every request after that. An earlier password put back with SQL, seal and all, doesn't sign in.
- **An org that doesn't verify shows a locked screen** on every page, naming the operator's command, instead of the
  page.
- **Every failure is recorded.** It's written to the audit log as `platform:trust:tamper-detected`, naming the check,
  the kind of record and where it is (never a value), and as one JSON line on the console's log,
  `{"event":"core-platform.tamper",…}`, for your monitoring. The same failure is recorded at most once an hour.
- **People who may read the org's audit log see a notice** in the console while the org has open alerts, linking to
  them. Someone who may manage the org resolves them, once its records verify again, with
  `POST /api/core-platform/v1/audit/tamper/acknowledge`.

`core-platform trust verify` checks every record and reports each one that fails, by table and primary key. Pass a
group to check only it: `builtins`, `install`, `org:<org id>`, or `cred:<2 hex digits>` for a group of people.

A record changed with SQL in a table whose changes don't move the version counter, such as a policy, is read again
when the console restarts or at the platform's next change in its group. Until then the console keeps using the copy
it already verified, so the change grants nothing either way.

## 5. Repairing

Both of these need the installation key, run only from the CLI, show what they'll change, and change nothing without
`--yes`. Each is recorded in the audit log with the name you give as `--by`.

**`core-platform trust repair <group> --by <name> --remove|--accept --yes`** brings a group back once you know what
happened. `trust verify` names the records that fail.

- `--remove` deletes the records that fail: right for records someone added, such as an assignment or a membership.
- `--accept` seals them as they are now: right once you've checked them. An org's own record can only be accepted.

It then signs the group's statement again, and resolves the group's open alerts.

**`core-platform trust accept-restore --by <name> --yes`** accepts a database you restored from an older backup on
purpose. Each console instance remembers, on its own disk, the change counters it has seen (`seen.json` in
`CORE_PLATFORM_STATE_DIR`, by default the key file's folder, which an HMAC under the key protects). A database behind
them is refused, since that's what putting back an old copy looks like; run this on each instance that refuses it.
An instance that starts with an empty folder accepts what the database has, so keep that folder on a disk that
survives restarts. The reference console's image (`Dockerfile`) and the product starter's image keep it in `/var/lib/core-platform`: mount a
volume there, as the starter's `compose.yaml` does, or a new container starts with no memory. A production console
doesn't start when it can't write the folder.

### Heads outside the database

An instance's own disk is one place, and it can be lost with the instance. So the console also writes **heads**:
signed records of every group's change counter and every audit scope's latest segment, at start and every five
minutes for whatever changed. A head holds counters, never a record's contents, and is signed with the
installation's publishing key, so only the console can make one.

- **To the log**, always, as JSON lines with `"event":"core-platform.head"`. A log pipeline that ships them off the
  host is an anchor nobody with database access can reach.
- **To a file**, when `CORE_PLATFORM_ANCHOR_FILE` names one: put it on a volume the database's administrators can't
  write, a write-once volume, or a mounted bucket with a retention lock. A console that starts with the file reads it
  first, so an instance with an empty disk still refuses a database that's behind the heads.
- **To your own code**: `createConsole({ trust: { anchor: async (line) => … } })` gets each line, to write to object
  storage or a ledger.

To check a database against heads kept anywhere, save them to a file, log lines and all, and run
`CORE_PLATFORM_ANCHOR_FILE=heads.log core-platform trust verify`: a group that's behind them is reported, like one
behind what the instance saw itself. `trust accept-restore` writes a head that starts them again, to the log and
to the file when it's set, so run it with the same `CORE_PLATFORM_ANCHOR_FILE`.

The limit: a head shows that the database went back, to someone who kept it. A console with no anchor file and an
empty disk still starts with no memory, so keep one of the two.

## 6. The audit log's chain

Every record the platform writes carries its **mark**: an HMAC under the key over the record's fields, made as it's
written. Someone with database access alone can add a record, but not one with a mark the platform made.

Every 15 seconds, one console instance closes a **segment** of the audit log for each org, and one for the
installation's own records, over the records written since the last that are at least a minute old. Only records
the platform wrote go in: one without a valid mark is left out, and a tamper alert names it. A segment holds
each record's id, time and checksum (an HMAC under the key over every field), and a chain value over the segment
before it. So:

- a record added with SQL is never taken for the platform's own, at any time: it isn't chained, it doesn't clear a
  tamper notice, and a retention record made that way excuses no removal;
- a record edited after its segment closed doesn't match its checksum;
- a record removed is missing from its segment, unless retention removed it, which shows from its own record of how
  far it reached;
- a segment changed or removed breaks the chain, and each instance remembers the latest segment it has seen, in the
  same `seen.json`, so removing the newest ones shows too;
- a record that's older than the latest segment but in none of them was written outside the platform.

```bash
core-platform audit verify
```

closes what's ready, then checks every segment and record and reports the first problems, or "the audit log is
intact". Records from before an installation was protected are chained by `trust upgrade` and marked as such.

The console checks too, without being asked: every hour it verifies the segments closed in the last two and the
records since then that no segment holds. A problem is logged as `core-platform.tamper` and raises a tamper alert.
`audit verify` remains the full check, of every segment back to the first.

Records from versions that didn't mark them carry no mark, and are chained as they are. The installation records
once, in the audit log, when it began marking (`platform:audit:marking-started`); an unmarked record dated more than
15 minutes after that isn't the platform's. The 15 minutes cover instances still running the earlier version during
an upgrade, so finish a rolling upgrade within them.

A record that arrives after its time's segment closed, such as a backend's after an outage, goes in a later segment
within five minutes. Retention's own records are chained too, and only a chained one, reaching no later than a year
before its own time, accounts for records it removed. A scope whose segments were all removed is still checked
against what the instance saw, and its chain isn't started again.

The limit: records written in the last minute aren't in a segment yet, so removing one then goes unseen, by
someone who can also turn the audit log's append-only trigger off. Keep every
installation key version that segments were made with in the keyring: without it, those segments can't be checked.

## 7. Deploying

- **Keep the key and the database apart.** The key goes in the deployment's secret store, never in the database, its
  backups or the repository. Someone who gets both can bypass every protection here.
- **Give the console a role that can only read and write rows**, and run migrations with a separate role that owns the
  tables ([database.md](database.md)). A role that doesn't own the tables can't turn the triggers off.
- **Give people read-only access** to the database, and turn on the database's activity logging.
- **Upgrading core-platform**: a console only seals in a database whose last platform migration is one it knows. Once
  a newer version's migrations have run, consoles still on the older version refuse changes until they're replaced,
  sign-ins included, so replace them promptly after migrating. Reads keep working throughout.
- **Moving between a key file and a key service** changes nothing in the database, so it needs only new settings and a
  restart:
  1. **To a key service, or to another key or key service:** run
     `core-platform trust wrap --key-service <service> --key <key> --out <file> --database-url <url>` with the current
     settings in place. It writes the installation key wrapped for the new key, every version together.
  2. **Backends:** with `--database-url`, it also prints each registered backend's bundle keys wrapped for the new
     key, and the `core-platform trust backend secrets` command that rewraps the backend's signing key.
  3. **Deploy and restart:** put the new values in place of the old ones, then restart the consoles, the CLI's
     environment and the backends.
  4. **Retire the old key:** once every process runs on the new values, the old key in the key service can be retired.
  5. **Back to a key file:** `core-platform trust unwrap --out <file>` writes the plain key, every version, to a new
     file only its owner can read. Point `CORE_PLATFORM_MASTER_KEY_FILE` at it. For each backend, run
     `core-platform trust backend secrets <name> --backend-key -` without `--key-service`, which prints its settings
     plain, and deploy them before retiring the key service's key.
