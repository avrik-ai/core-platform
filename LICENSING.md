# Licensing

core-platform is source-available under the [Business Source License 1.1](LICENSE) (BSL, SPDX `BUSL-1.1`). The
licensor and copyright holder is ModelX AI, Inc., which offers core-platform under its Avrik AI brand; "Avrik" on this
page means ModelX AI, Inc. This page explains the license in plain language. It's a summary, not legal advice; if
the two ever differ, [LICENSE](LICENSE) is what applies.

## In short

- **Non-production use is free for everyone.** Read, copy, modify and redistribute the code, and use it for
  development, testing, continuous integration, evaluation, staging, demonstrations, education and research, whatever
  the size of your organization.
- **Production use is free for small organizations.** Your organization can run core-platform in production at no
  cost while both are true:
  - its annual recurring revenue (ARR) is under US$5,000,000, and
  - the total funding it has raised since it was formed is under US$5,000,000.
- **Larger organizations need a commercial license for production use.** An organization with ARR of US$5,000,000 or
  more, or with total funding of US$5,000,000 or more, needs a paid license from Avrik for production use.
- **Every version becomes open source after four years.** Four years after a version is published, that version is
  also available under the Apache License, Version 2.0.

## Who counts as your organization

Your organization is the legal entity you use core-platform for, together with its affiliates: any entity that
controls it, that it controls, or that is under common control with it (more than 50% of the voting interests, or
the power to direct its management). Revenue and funding are added up across all of them. A subsidiary of a large
company is not a small organization, even if the subsidiary itself is small.

If you use core-platform only for yourself, as an individual, your organization is you.

## ARR and funding

- **ARR** (annual recurring revenue) is the organization's recurring revenue for the most recent full calendar month,
  multiplied by twelve. Recurring revenue comes from subscriptions, licenses, maintenance, support, usage-based fees
  and other agreements that renew or recur, before deductions.
- **Funding** is all the money the organization has received from investors since it was formed, through equity,
  convertible notes, SAFEs and similar instruments, added up over every round.
- Amounts in other currencies are converted to US dollars at the exchange rate on the last day of that month, for
  ARR, or on the day the money was received, for funding.

## Examples

| Situation | Needs a commercial license? |
| --- | --- |
| A developer at a large bank trying core-platform on a laptop | No: non-production use |
| A large company running core-platform in its test and staging environments | No: non-production use |
| A bootstrapped company with US$2,000,000 ARR, in production | No |
| A startup with no revenue that raised a US$3,000,000 seed round, in production | No |
| A startup that has raised US$8,000,000 in total, in production | Yes: funding over the cap |
| A company with US$5,000,000 ARR, in production | Yes: ARR at the cap |
| A company with US$12,000,000 ARR, in production | Yes: ARR over the cap |
| A student or researcher using it for a project | No |
| An agency building a product on core-platform for a client, which the client runs in production | The client's size decides whether the client needs a license |

## When your organization grows past a cap

The free production grant ends when your organization no longer meets both conditions. To keep running core-platform
in production, get a commercial license from Avrik.

## Commercial licenses

For a commercial license, email Avrik at [avriktech.ai@gmail.com](mailto:avriktech.ai@gmail.com) with "Commercial
license" in the subject. An agreement for the enterprise edition includes a commercial license for the core-platform
it runs on.

## What else to know

- **Third-party code** in this repository keeps its own license. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists
  it, including the MIT-licensed dashboard template the console is based on.
- **Each version has its own date.** A version becomes Apache-2.0 four years after it's published; newer versions
  stay under the BSL until their own date.
- **Contributions** are accepted under the Apache License, Version 2.0, with a DCO sign-off
  ([CONTRIBUTING.md](CONTRIBUTING.md)). That lets Avrik include them in core-platform under the BSL, and they stay
  available under Apache-2.0 from their authors. [CONTRIBUTORS.md](CONTRIBUTORS.md) lists the maintainer and
  contributors.
- **The enterprise edition**, core-platform-ee, is a separate commercial product under its own license
  ([docs/editions.md](docs/editions.md)). The BSL covers core-platform only.
- **Products' license keys** are a separate thing: they turn on paid modules and enterprise features inside a console
  ([docs/licensing.md](docs/licensing.md)). Running core-platform itself needs no license key.
