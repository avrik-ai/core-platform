---
"@avrik-ai/core-platform": patch
---

Security: giving out a role that a guardrail exempts now needs `platform:guardrail:exempt`, as changing the guardrail's
exemptions does. It applies to assigning the role, inviting with it, adding people to a team that holds it, and
creating a key for a service account that holds it. Before, anyone who could assign roles and held the role's own
access could assign an exempt role, to themselves included, and so get past the guardrail (docs/authz.md).
