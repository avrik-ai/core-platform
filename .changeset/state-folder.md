---
"@avrik-ai/core-platform": patch
---

Security: the published image and the product starter's image keep what each console instance has seen of the
database in `/var/lib/core-platform`, declared as a volume, and the starter's compose file mounts one there. Before,
the images wrote it nowhere: the write failed and was only logged, so every restart forgot it, and a database put back
from an older copy went unnoticed. A production console now refuses to start when it can't write its state folder
(`CORE_PLATFORM_STATE_DIR`, docs/security.md, section 5).
