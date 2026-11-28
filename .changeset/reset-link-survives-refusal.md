---
"@avrik-ai/core-platform": patch
---

Fix: a password reset whose new password is refused, as too short, too long or too common, no longer uses up the
reset link. Before, the link was spent before the password was checked, so the person had to ask for a new one.
