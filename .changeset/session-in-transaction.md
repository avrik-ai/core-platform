---
"@avrik-ai/core-platform": patch
---

A session made in the same transaction as its person's records, as single sign-on does when it signs someone in for
the first time, is no longer refused: the identity check reads through that transaction and accepts the records it
wrote, which are sealed when it commits. Records written outside it must still verify.
