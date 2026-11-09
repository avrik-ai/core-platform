/** Builds what the published package needs but the repository doesn't commit. */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

for (const script of ["scripts/generate-components-doc.ts", "scripts/build-cli.ts"]) {
  if (!existsSync(script)) continue;
  const result = spawnSync(process.execPath, [script], { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
