---
"@avrik-ai/core-platform": patch
---

Security: reading the audit log of an org scheduled for deletion, with `?org=`, now needs a session, as cancelling the
deletion does. Before, a personal token or short-lived token made for another org, or limited to one App, was accepted
there when its owner was an Org Owner of the scheduled org (docs/audit.md).
