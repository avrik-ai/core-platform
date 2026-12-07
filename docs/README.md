# core-platform documentation

Start with the [architecture](architecture.md), which explains how the pieces fit together, then read the guide for
the area you're working on.

## Building a product

| Guide | What it covers |
| --- | --- |
| [Product starter](products.md) | Starting a product repository from `examples/product`, running it with one command, upgrading and deploying |
| [Console](console.md) | `createConsole()`, modules with `defineModule()`, routing, the shell, branding and startup |
| [Theme tokens](theme-tokens.md) | The CSS variables a brand overrides, contrast requirements and `core-platform brand check` |
| [Database](database.md) | Your product's own schema and migrations, referring to platform records, deploying, read-only access for services, connections |
| [Components](../COMPONENTS.md) | Every component and data widget in `@avrik-ai/core-platform/ui` |

## Platform features

| Guide | What it covers |
| --- | --- |
| [Authentication](auth.md) | Sign-in methods, sessions, tokens for services and tools, sign-in requirements |
| [Single sign-on and SCIM](identity-providers.md) | Connecting an org's identity provider, requiring single sign-on, provisioning people and teams, and turning each off |
| [Orgs, teams and workspaces](directory.md) | Orgs, members, invitations, teams, Apps, and single-org or multi-org installations |
| [Authorization](authz.md) | Roles, permission sets, Allow and Deny rules, guardrails, the simulator, and authorization in backends |
| [API keys and service accounts](keys.md) | Service accounts, API keys, personal tokens and rotation |
| [Audit log](audit.md) | What is recorded, searching and exporting, retention, and module events |
| [Cloud accounts](cloud.md) | Connecting AWS accounts and using them from your services |
| [Licensing paid modules](licensing.md) | License keys, billing grants, seats and limits, and what happens when a license ends |
| [Extensions](extensions.md) | Adding ways to sign in, provisioning, Admin pages and API routes to a console |
| [Protecting platform data](security.md) | The installation key, sealed records, protecting an installation, and what to keep apart |

## Integrating

| Guide | What it covers |
| --- | --- |
| [REST API](api.md) | The API under `/api/core-platform/v1`, its OpenAPI description and the typed client |
| [Python SDK](python.md) | `avrik-core-platform` for Python services: tokens, authorization, cloud access, licensing |
| Go module | `github.com/avrik-ai/core-platform/go`: the package documentation in [`go/`](../go) |

## Project

- [Contributing](../CONTRIBUTING.md), [code of conduct](../CODE_OF_CONDUCT.md) and [security policy](../SECURITY.md)
- [License](../LICENSING.md): the Apache License, Version 2.0, explained
