# The Python SDK

`avrik-core-platform` gives Python backends what the `go/` module gives Go backends, with the same answers and the
same release version as `@avrik-ai/core-platform`:

- **Tokens** (`avrik_core_platform.auth`): verify the console's short-lived tokens offline.
- **Authorization** (`avrik_core_platform.authz`): decide locally from each org's bundle, with the console's answers,
  and record every decision durably before the check returns.
- **The token exchange** (`avrik_core_platform.tokens`): short-lived tokens for a service account key.
- **Cloud access** (`avrik_core_platform.cloudaccess`): short-lived credentials for a connected AWS account.
- **Licensing** (`avrik_core_platform.licensing`): verify a paid module's license keys offline.
- **FastAPI** and **gRPC** integrations, and **OpenTelemetry** metrics.

Python 3.12 and 3.13 are supported, on Linux and other POSIX systems. The source is in [python/](../python).

## 1. Install

Pin the same version as the product's `@avrik-ai/core-platform`:

```bash
pip install "avrik-core-platform==X.Y.Z"            # tokens, authorization, records, cloud access, licensing
pip install "avrik-core-platform[fastapi]==X.Y.Z"   # plus the FastAPI integration
pip install "avrik-core-platform[grpc]==X.Y.Z"      # plus the gRPC interceptors
pip install "avrik-core-platform[otel]==X.Y.Z"      # plus OpenTelemetry metrics
```

With uv: `uv add "avrik-core-platform[fastapi]==X.Y.Z"`. Extras combine: `[fastapi,otel]`.

## 2. Configure

A backend needs:

| Setting | Where it comes from |
| --- | --- |
| The console's base URL | The installation's `CORE_PLATFORM_BASE_URL`, such as `https://console.example.com`. Tokens are issued for it |
| The backend's settings | `core-platform trust backend add <service> --by <you>` prints `CORE_PLATFORM_BACKEND_ID`, `_BACKEND_KEY`, `_BUNDLE_KEY` and `_ROOT_PUBLIC_KEY` ([authz.md](authz.md), "Backends and the database") |
| Wrapped settings | With `--key-service`, the keys are printed wrapped by AWS KMS, Google Cloud KMS, Azure Key Vault or Vault Transit. `trust.env_secrets()` unwraps them at startup; install `avrik-core-platform[aws]`, `[gcp]` or `[azure]` for those key services' SDKs. Vault needs none ([authz.md](authz.md), "Wrapped secrets") |
| A database login | A role in `core_platform_backend` ([database.md](database.md), section 4), which reads the published tables and writes the inbox |
| A spool folder | Persistent storage on the backend's machine (section 4) |
| A service account key (`acp_…`) | Only for workers that call other services: `core-platform keys create …` ([keys.md](keys.md)) |

Keep credentials in the environment or a secret store. The SDK never logs them, and their `repr` shows the
12-character prefix only.

## 3. Tokens

```python
from avrik_core_platform.auth import Verifier

verifier = Verifier(issuer="https://console.example.com")
claims = verifier.verify(request.headers["authorization"])   # raises Unauthenticated
claims.subject, claims.subject_type, claims.org, claims.app, claims.modules, claims.via, claims.credential_id
```

- `verify` takes the token with or without its `Bearer ` prefix.
- Only EdDSA is accepted. Issuer and audience must equal the base URL, and at most 60 seconds of clock difference is
  allowed (`leeway`, 0 to 60).
- The signing keys are fetched on first use and refreshed every 10 minutes (`refresh`). When the console can't be
  reached, the last good keys keep verifying. A token signed with a key the cache doesn't have refetches the keys, at
  most once every 10 seconds, so a rotated key verifies at once.
- `verify_async` is the same for async code; a key fetch then runs off the event loop.
- A refused token is `Unauthenticated`: answer 401, never 404. Its `reason` is for logs and never contains the token.

## 4. Authorization and decision records

### Backends and the database

```python
import os

import psycopg
from avrik_core_platform import trust
from avrik_core_platform.auth import Verifier
from avrik_core_platform.authz import Authorizer, DatabaseSource, Resource

source = DatabaseSource(lambda: psycopg.connect(os.environ["DATABASE_URL"]), trust.env_secrets())
verifier = Verifier(issuer="https://console.example.com", key_source=source.token_keys)
authorizer = Authorizer(source=source, spool_dir="/var/lib/notes-api/authz-spool")

decision = authorizer.check(claims, "notes:note:update", Resource(type="notes::Note", id=note_id, app_id=app_id))
if not decision.allowed:
    return not_found()        # the same answer as for a missing resource

allowed = authorizer.filter(claims, "notes:note:read", [Resource("notes::Note", n.id, n.app_id) for n in page])
authorizer.require(claims, action, resource)    # raises NotAllowed unless allowed
```

- **Resources**: `type` is `"<module>::<Type>"`, or `platform::App` and `platform::Org`. `app_id` is required for
  App-scoped types. A `Resource` can also carry `attributes`, `tags` and `created_by` for rules that use them.
  A check that leaves out an attribute its module declares `required` is refused with `attribute-required`.
- **The same answers as the console**: the SDK runs the console's loader and Cedar policies (`cedarpy`) on each
  org's bundle, and refuses what the console refuses before deciding: an undeclared action or resource type, an
  App-scoped resource without `app_id`, an action on a type it doesn't apply to, and the location, module and paid
  module gates. `decision.refusal` names the gate, such as `module-read-only`; `decision.reasons` name the role,
  permission set and rule.
- **The database, not the console**: `DatabaseSource` takes any function returning a DB-API connection for a
  `with` block, such as `psycopg.connect` or a psycopg pool's `pool.connection`. It reads the signed manifest every
  15 seconds (`poll`), and each org's encrypted, signed bundle when its version changes. Anything that doesn't verify
  against the root public value, or a locked org, denies, and logs a JSON line with `event` `core-platform.tamper`.
  With no acceptable manifest, the last one is used until it expires, then every check denies.
- **Never per request**: each org's bundle is read on first use and checked again every 30 seconds (`refresh`, at most
  60) in the background. A check never waits on the database while the bundle is under 60 seconds old (`max_stale`,
  at most 60). With no bundle, or an older one, a check waits at most `wait` seconds (default 5) for a fetch, then
  denies.
- **Failing closed**: no bundle, a stale bundle, a record that can't be written or that the console would refuse, and
  an evaluation error all deny, with `decision.error` saying why. `check` never raises for these.
- **Records**: every `check` writes one record, and every `filter` one per resource type for each 200 items, to the
  spool and `fsync`s it before returning. A background sender adds them to the audit inbox every 2 seconds, in batches
  signed with the backend's key; each process, a forked worker too, writes its own stream.
- **The limit**: waiting and set-aside records together may use `spool_max` bytes (100 MB). Past it, checks deny until
  records are delivered or the `.rejected` file is reviewed and removed.
- **Your own store**: pass `audit=` an object with `record(record)` and `close(timeout)`. `record` must make the
  record durable before returning, and raise when it can't; the check then denies.
- `check_async`, `filter_async`, `require_async` and `license_keys_async` are the same for async code. They never wait
  on the network or the disk on the event loop.

### Where to keep the spool

- **Persistent storage**: a folder that survives the process and the container, such as a volume. Without
  `spool_dir`, the SDK uses the system's temporary folder. A spool on `tmpfs` is warned about at start, since its
  records are lost with the machine.
- **Shared by workers**: every process writes its own locked file in the folder, and delivers the files of processes
  that ended. Go backends use the same file format, so Go and Python processes can share one folder.
- **AWS Lambda**: mount EFS and point `spool_dir` at it. Records left by a frozen or ended instance are sent by the
  next one. EFS adds `fsync` time to each check.

### Worker processes

Gunicorn and uvicorn with `--workers` fork after the app is imported. The SDK starts nothing at import: threads, locks,
files and connections are made on first use in each process, and a forked child starts its own. Create the
`Verifier` and `Authorizer` at import or in the app factory, as usual.

### Module events

`record_event` records a module's own declared event ([audit.md](audit.md), [authz.md](authz.md)). It checks the
event against the org's bundle, writes it to the same spool, and returns its id. It's delivered with the decisions,
sharing their limit and `.rejected` file. Pass `None` as the caller for a backend acting on its own, with `org=`; the
audit log shows the `system` actor with the credential's name. `app=` places an event about no resource in an App.

```python
from avrik_core_platform.authz import EventResource
from avrik_core_platform.errors import EventRefused

try:
    event_id = await authorizer.record_event_async(
        caller,
        "notes:note:export",
        resource=EventResource("notes::Note", note.id, app_id=note.app_id),
        details={"length": len(note.body)},
    )
except EventRefused as refused:
    log.warning("not recorded: %s", refused.reason)
```

`record_event` is the sync form; FastAPI's `CorePlatform.record_event(caller, action, …)` awaits the async one. A
custom audit store accepts events by adding `record_event(line: bytes)`; without it, events are refused.

### Shutdown

`authorizer.close(timeout=5)` (or `await authorizer.aclose()`) stops refreshing and sends what's spooled within the
timeout. Anything not sent stays on disk and is delivered at the next start, by this or another process. The classes
are context managers, and an `atexit` handler closes any left open.

## 5. The token exchange

```python
from avrik_core_platform.tokens import ServiceTokens

tokens = ServiceTokens(
    base_url="https://console.example.com", credential=os.environ["NOTES_SERVICE_KEY"], app_id=app_id
)
headers = {"authorization": f"Bearer {tokens.get()}"}
```

- **Reuse**: a token is reused until less than the larger of 60 seconds and a fifth of its life remains. Concurrent
  callers share one exchange.
- **Errors**: `CredentialRefused` (revoked, expired or unknown key), `RateLimited` (with `retry_after`) and
  `ConsoleUnavailable`.
- **Async**: `AsyncServiceTokens` is the same with `await tokens.get()`.

## 6. Cloud access

```python
import boto3
from avrik_core_platform.cloudaccess import CloudAccess, NotFound, Unavailable

cloud = CloudAccess(base_url="https://console.example.com", token=tokens.get)   # a str, or a callable returning one
access = cloud.access(account_id=account, app_id=app_id, action="deploy:cloudaccount:deploy")
boto3.client("sts", aws_access_key_id=access.access_key_id, aws_secret_access_key=access.secret_access_key,
             aws_session_token=access.session_token)
```

- **Options**: `regions` and `duration_seconds` ask for specific regions and a lifetime, as in [cloud.md](cloud.md),
  section 5.
- **Reuse**: credentials are reused from memory while more than 5 minutes remain, and never written to disk or logs.
  `repr` hides the secrets.
- **Errors**: `NotFound` means not permitted or not in the App; the console doesn't say which. `Unavailable` means the
  account is disconnected, failing or unreachable. Other answers are `ApiError`, and a console that can't be reached
  is `ConsoleUnavailable`.
- **Async**: `AsyncCloudAccess` takes a string or a sync or async callable.

## 7. Licensing

```python
import json
from pathlib import Path

from avrik_core_platform.licensing import verify

PRODUCT_KEYS = json.loads(Path("license-public-keys.json").read_text())  # the product's own JWK set

for key in authorizer.license_keys(org_id):
    check = verify(key, module="notes", org_id=org_id, keys=PRODUCT_KEYS)
    if check.licensed:
        check.stage, check.ends_at, check.next_stage_at, check.limits.seats, check.limits.apps, check.edition
```

- **Keys**: `license_keys` returns the license keys covering the org, from its bundle. It raises `LookupError` when
  there's no usable bundle.
- **Public keys**: `keys=` is the JWK set the product's license keys are signed with, the same set its console gets in
  `createConsole({ licensing: { publicKeys } })`. core-platform carries none, so without it no key verifies
  ([licensing.md](licensing.md), section 4).
- **Pure**: `verify` makes no network calls and does no I/O. It gives the same answers as TypeScript and Go for every
  case in `go/licensing/testdata/fixtures.json`.
- **Refusals**: `check.reason` is `malformed`, `unknown-signer`, `invalid-signature`, `wrong-scope`, `not-yet-valid`,
  `ended` or `module-not-covered`.
- **Stages**: `check.stage` is `active`, `expiring`, `grace`, `read-only` or `locked`.
- **Installation keys**: pass `installation_id=` to check a key issued for the installation.
- **Test keys**: keys signed with test keys verify only when you pass the keys as `test_keys`. They're never read from
  the environment ([licensing.md](licensing.md)).

## 8. FastAPI

```python
from fastapi import Depends, FastAPI
from avrik_core_platform.auth import Claims
from avrik_core_platform.authz import Resource
from avrik_core_platform.fastapi import CorePlatform

platform = CorePlatform(verifier=verifier, authorizer=authorizer)
app = FastAPI(lifespan=platform.lifespan)    # closes both on shutdown, sending spooled records
platform.install(app)                        # NotAllowed → 404, Unauthenticated → 401

@app.get("/notes/{note_id}")
async def read_note(note_id: str, caller: Claims = Depends(platform.caller)):
    await platform.require(caller, "notes:note:read", Resource("notes::Note", note_id, caller.app))
    ...

@app.put("/notes/{note_id}", dependencies=[Depends(platform.requires(
    "notes:note:update", lambda request: Resource("notes::Note", request.path_params["note_id"],
                                                  request.headers.get("x-app"))))])
def update_note(note_id: str): ...           # sync routes work too
```

`CorePlatform` also has `check` and `filter`, which await the async forms.

Answers are the console's: 401 `{"error":"unauthenticated","message":"Sign in, or send a valid API key or token."}` and
404 `{"error":"not_found","message":"Not found."}`, with `Cache-Control: no-store`.

## 9. gRPC

```python
import grpc
from avrik_core_platform.grpc import AsyncAuthInterceptor, AuthInterceptor, current_caller

server = grpc.server(executor, interceptors=[AuthInterceptor(verifier, public_methods={"/grpc.health.v1.Health/Check"})])
# or: grpc.aio.server(interceptors=[AsyncAuthInterceptor(verifier)])

class Notes(NotesServicer):
    def Get(self, request, context):
        caller = current_caller()
        authorizer.require(caller, "notes:note:read", Resource("notes::Note", request.id, caller.app))
        ...
```

A call without a valid `authorization: Bearer …` ends with `UNAUTHENTICATED` before the method runs. `NotAllowed` from
the method ends it with `NOT_FOUND` and "Not found.". Unary and streaming methods are covered; `public_methods` skip
verification, for health checks and reflection.

## 10. Logs and metrics

- **Logs** go to the `avrik_core_platform` logger: refresh and delivery failures, records set aside, a spool on
  temporary storage, and why checks deny for lack of a bundle or storage (at most once every 10 seconds per reason).
- **Metrics**, with the `[otel]` extra and an OpenTelemetry SDK configured, go to the `avrik_core_platform` meter:

  | Metric | Kind | Attributes |
  | --- | --- | --- |
  | `core_platform.authz.decisions` | counter | `result` (`allow`, `deny`, `not_found`), `module` |
  | `core_platform.authz.decision.duration` | histogram, ms | |
  | `core_platform.authz.bundle.age` | gauge, s | `org` |
  | `core_platform.authz.spool.size` | gauge, bytes | `state` (`waiting`, `set_aside`) |
  | `core_platform.authz.refresh.failures` | counter | |
  | `core_platform.authz.delivery.failures` | counter | |

  Alert on bundle age above 45 seconds and on a growing spool: both rise before checks start denying. No trace spans
  are made per check.

## 11. Errors

```text
CorePlatformError
├── Unauthenticated          # a missing, invalid or expired token          .reason
├── NotAllowed               # require() on a denied or failed check        .decision
├── ConsoleUnavailable       # network error or 5xx from the console
├── CredentialRefused        # the token exchange refused the credential    .status, .code
├── RateLimited              # the key's request limit (429)                .retry_after
├── EventRefused             # record_event refused the event               .reason
└── cloudaccess.ApiError     # other cloud access answers                   .status, .code, .message, .retry_after
    ├── cloudaccess.NotFound
    └── cloudaccess.Unavailable
```

The first six are in `avrik_core_platform.errors`.

## 12. A first protected endpoint against `docker compose up`

The reference console's example module is Notes, so this protects a notes route.

1. Start the console from a checkout of this repository: `docker compose up` (console on http://localhost:3000,
   admin `admin@example.com` / `core-platform-dev`).
2. Create a backend credential, a service account and its key, with the console's CLI:

   ```bash
   docker compose exec console pnpm --silent core-platform authz backend-key create --name notes-dev
   docker compose exec console pnpm --silent core-platform keys sa create --org demo --name notes-dev
   docker compose exec console pnpm --silent core-platform keys create --org demo --service-account notes-dev --name dev --days 30
   ```

3. In a new project: `uv init notes-dev && cd notes-dev && uv add "avrik-core-platform[fastapi]" uvicorn` (from a
   checkout of this repository, `uv add "avrik-core-platform[fastapi] @ file:///path/to/core-platform/python"`), and
   an `app.py`:

   ```python
   import os
   from fastapi import Depends, FastAPI
   from avrik_core_platform.auth import Claims, Verifier
   from avrik_core_platform.authz import Authorizer, Resource
   from avrik_core_platform.fastapi import CorePlatform

   base = "http://localhost:3000"
   platform = CorePlatform(
       verifier=Verifier(base),
       authorizer=Authorizer(base, os.environ["CORE_PLATFORM_BACKEND_KEY"], spool_dir=".authz-spool"),
   )
   app = FastAPI(lifespan=platform.lifespan)
   platform.install(app)

   @app.get("/notes/{note_id}")
   async def note(note_id: str, caller: Claims = Depends(platform.caller)):
       await platform.require(caller, "notes:note:read", Resource("notes::Note", note_id, caller.app))
       return {"note": note_id, "caller": caller.subject}
   ```

4. Run it: `CORE_PLATFORM_BACKEND_KEY=acb_… uv run uvicorn app:app --port 8000`.
5. Try it:
   - without a token, `curl -i localhost:8000/notes/n1` answers 401;
   - with a token for the service account, which has no role yet, it answers 404. Get a token for the demo App with
     `curl -s -X POST localhost:3000/api/core-platform/v1/auth/token -H "Authorization: Bearer acp_…"
     -H 'content-type: application/json' -d '{"appId":"019a0000-0000-7000-8000-000000000002"}'`, then call
     `curl -i localhost:8000/notes/n1 -H "Authorization: Bearer <token>"`;
   - give the service account a role that can read notes in the demo App, with
     `docker compose exec console pnpm --silent core-platform authz role assign --org demo --service-account notes-dev
     --role "Notes Viewer" --app demo-app`. Within 30 seconds, when the bundle refreshes, the same request answers
     200.
6. The decisions are in the console under Admin › Security › Audit log, with `notes-dev` as their source.

## 13. Tests

These run from a checkout of this repository. They need uv 0.13.0.

| Command | What it runs |
| --- | --- |
| `cd python && uv sync` | The development environment, with every extra and the dev tools |
| `pnpm python:test` | Unit, parity and integration tests (`cd python && uv run pytest`). Needs nothing running |
| `pnpm python:lint` | ruff, ruff format and strict pyright |
| `pnpm test:db tests/db/authz/python-backend.test.ts tests/db/auth/python-tokens.test.ts tests/db/cloud/python-access.test.ts` | The SDK against the console's routes on real Postgres |
| `pnpm ci:local --only=python` | Lint, types and tests on Python 3.12 and 3.13, with the license check and the built wheel |

The parity tests read the shared fixtures in `go/` in place, so a fixture change the SDK doesn't follow fails them.
