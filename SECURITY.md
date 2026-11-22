# Security policy

core-platform handles sign-in, authorization and audit for the products built on it, so we treat security reports as
our highest priority. Thank you for helping keep it and its users safe.

## Reporting a vulnerability

**Please don't report security issues in public issues, pull requests or discussions.**

Report privately, in one of these ways:

1. **GitHub private vulnerability reporting (preferred):** open the repository's **Security** tab and choose
   **Report a vulnerability**. The report is visible only to the maintainers.
2. **Email:** avriktech.ai@gmail.com, with "Security" in the subject.

Please include:

- the affected component (the npm package, the Go module, the Python package or the container image) and version or
  commit;
- what an attacker can do, and what they need first (an account, a role, network access);
- steps to reproduce, or a proof of concept;
- any suggested fix or mitigation.

## What happens next

| Step | Target |
| --- | --- |
| We acknowledge your report | Within 3 business days |
| We confirm whether it's a vulnerability, and its severity | Within 10 business days |
| We release a fix for a critical or high-severity issue | Within 30 days of confirming it |
| We release a fix for a medium or low-severity issue | In a following release |

We keep you informed as we work. When the fix is released, we publish a GitHub security advisory and credit you,
unless you'd rather stay anonymous.

We ask that you give us a reasonable time to release a fix before you disclose the issue, and at most 90 days from
your report unless we agree otherwise.

## Supported versions

Until version 1.0, only the latest minor release receives security fixes. From 1.0 on, the latest minor release of
each supported major version does. Security fixes are never limited to the commercial edition.

## Scope

In scope:

- the `@avrik-ai/core-platform` npm package, the Go module `github.com/avrik-ai/core-platform/go`, the Python package
  `avrik-core-platform` and the published container image;
- the reference console and examples in this repository, where an issue affects products built from them.

Out of scope:

- products and deployments built on core-platform that we don't operate; report those to their owners;
- issues that need an already compromised server, database or administrator account;
- denial of service through sheer volume of traffic;
- reports from automated scanners without a demonstrated impact;
- missing security headers or best practices without a demonstrated impact.

## Safe harbor

We won't pursue legal action against anyone who researches and reports a vulnerability in good faith under this
policy: avoiding privacy violations, data destruction and service disruption, using only accounts and data you own or
have permission to use, and reporting the issue to us promptly and privately.

## Running core-platform securely

The guides in [docs/](docs/README.md) describe each area. These settings matter most in production:

- **Secrets:** set `CORE_PLATFORM_AUTH_SECRET` to a long random value from your secret store; never reuse a
  development value. The reference console and image refuse to start without it.
- **Behind a proxy:** set the auth `ipAddress` option to your proxy's header or its trusted proxies, so per-source
  sign-in limits can't be bypassed with a forged `X-Forwarded-For` ([docs/auth.md](docs/auth.md)).
- **Outbound requests:** the platform refuses private and link-local addresses before connecting to an
  administrator-supplied address, but it can't stop DNS answers that change between that check and the connection.
  Block your cloud's metadata service and internal ranges at the network's egress too.
- **Backends:** give Go and Python services a read-only database role for `core_platform`
  ([docs/database.md](docs/database.md), section 4), and keep their audit spool on persistent storage, so decision
  records survive a restart.
- **Seeding:** never run `core-platform seed` in production; it creates development accounts, and refuses unless
  `CORE_PLATFORM_ALLOW_SEED=true` and `NODE_ENV` isn't `production`.
