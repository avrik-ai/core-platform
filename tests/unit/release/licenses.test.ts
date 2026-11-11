/** The license allow-list and generated notices (feature 008, task T052, research R19). */
import { describe, expect, it } from "vitest";

import { BEGIN, END, licenseAllowed, noticesSection, withSection } from "../../../scripts/licenses.ts";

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
});
