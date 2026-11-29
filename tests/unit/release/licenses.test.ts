// @vitest-environment node
/** The license allow-list and generated notices (feature 008, task T052, research R19). */
import { describe, expect, it } from "vitest";

import { licenseFiles } from "../../../scripts/build-cli.ts";
import { BEGIN, END, licenseAllowed, noticesSection, withSection } from "../../../scripts/licenses.ts";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("licenseAllowed", () => {
  it("evaluates SPDX expressions against the allow-list", () => {
    expect(licenseAllowed("a", "MIT", [])).toBe(true);
    expect(licenseAllowed("a", "(MIT OR Apache-2.0)", [])).toBe(true);
    expect(licenseAllowed("a", "MIT AND ISC AND BSD-3-Clause", [])).toBe(true);
    expect(licenseAllowed("a", "GPL-3.0", [])).toBe(false);
    expect(licenseAllowed("a", "MIT AND GPL-3.0", [])).toBe(false);
    expect(licenseAllowed("a", "MIT License", [])).toBe(true);
  });

  it("refuses Unknown unless an exception names the package and license", () => {
    expect(licenseAllowed("odd", "Unknown", [])).toBe(false);
    const exception = { name: "odd", license: "Unknown", reason: "checked by hand" };
    expect(licenseAllowed("odd", "Unknown", [exception])).toBe(true);
    expect(licenseAllowed("other", "Unknown", [exception])).toBe(false);
  });
});

describe("the notices section", () => {
  const packages = [
    { name: "zod", version: "4.0.0", license: "MIT" },
    { name: "@base-ui/react", version: "1.0.0", license: "MIT" },
  ];

  it("is sorted and stable", () => {
    const section = noticesSection(packages);
    expect(section).toBe(noticesSection([...packages].reverse()));
    expect(section.indexOf("@base-ui/react")).toBeLessThan(section.indexOf("zod"));
    expect(section.startsWith(BEGIN)).toBe(true);
    expect(section.endsWith(END)).toBe(true);
  });

  it("replaces only the generated part of the file", () => {
    const first = withSection("# Notices\n\nHand-written.\n", noticesSection(packages));
    expect(first).toContain("Hand-written.");
    const second = withSection(first, noticesSection(packages.slice(0, 1)));
    expect(second).toContain("Hand-written.");
    expect(second).not.toContain("@base-ui/react");
    expect(second.split(BEGIN)).toHaveLength(2);
  });

  it("gives the bundled packages' license texts, each text once", () => {
    const mit = "MIT License\n\nCopyright (c) Someone";
    const section = noticesSection(packages, [
      { name: "pg", version: "8.0.0", license: "MIT", texts: [mit] },
      { name: "pg-pool", version: "3.0.0", license: "MIT", texts: [mit] },
      { name: "drizzle-orm", version: "0.45.0", license: "Apache-2.0", texts: ["Apache License", "NOTICE text"] },
    ]);
    expect(section).toContain("## Bundled in the `core-platform` command");
    expect(section).toContain("### `pg` 8.0.0, `pg-pool` 3.0.0");
    expect(section.split(mit)).toHaveLength(2);
    expect(section).toContain("Apache License\n\nNOTICE text");
    expect(section.endsWith(END)).toBe(true);
  });
});

describe("licenseFiles", () => {
  const dir = (files: Record<string, string>) => {
    const path = mkdtempSync(join(tmpdir(), "licenses-"));
    for (const [name, text] of Object.entries(files)) writeFileSync(join(path, name), text);
    return path;
  };

  it("keeps the license and NOTICE files, then the README's License section", () => {
    expect(licenseFiles(dir({ LICENSE: "MIT\n", NOTICE: "Notice\n", "README.md": "# x" }), "x")).toEqual([
      "MIT",
      "Notice",
    ]);
    const readme = "# pkg\n\nUse it.\n\n## License\n\nCopyright (c) Someone\n\n## Changes\n\nNone.";
    expect(licenseFiles(dir({ "README.md": readme }), "x")).toEqual(["Copyright (c) Someone"]);
  });

  it("falls back to the text kept in scripts/license-texts, and to nothing", () => {
    expect(licenseFiles(dir({}), "drizzle-orm")[0]).toContain("Apache License");
    expect(licenseFiles(dir({ "README.md": "# pkg" }), "unknown-package")).toEqual([]);
  });
});
