# avrik-core-platform

The Python SDK for [core-platform](https://github.com/avrik-ai/core-platform), the shared platform layer for Avrik
products. It gives Python backends what the `go/` module gives Go backends:

- **Tokens** (`avrik_core_platform.auth`): verify the console's short-lived tokens offline.
- **Authorization** (`avrik_core_platform.authz`): decide locally from each org's bundle, with the console's answers,
  and record every decision durably before it returns.
- **Token exchange** (`avrik_core_platform.tokens`), **cloud access** (`avrik_core_platform.cloudaccess`) and
  **licensing** (`avrik_core_platform.licensing`).
- **FastAPI** (`[fastapi]`) and **gRPC** (`[grpc]`) integrations, and OpenTelemetry metrics (`[otel]`).

```bash
pip install "avrik-core-platform[fastapi]==X.Y.Z"   # the same version as @avrik-ai/core-platform
```

The guide is [docs/python.md](https://github.com/avrik-ai/core-platform/blob/main/docs/python.md). Source-available
under the Business Source License 1.1, with free production use for small organizations: see
[LICENSING.md](https://github.com/avrik-ai/core-platform/blob/main/LICENSING.md).
