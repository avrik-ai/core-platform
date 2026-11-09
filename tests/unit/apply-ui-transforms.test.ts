// @vitest-environment node
import { describe, expect, it } from "vitest";

import { transformSource } from "../../scripts/apply-ui-transforms.ts";

describe("transformSource", () => {
  it.each([
    [`import { Button } from "@/components/ui/button"`, `import { Button } from "./button"`],
    [`import { useIsMobile } from "@/hooks/use-mobile"`, `import { useIsMobile } from "../hooks/use-mobile"`],
    [`"fixed inset-0 bg-black/10 duration-100"`, `"fixed inset-0 bg-overlay duration-100"`],
    [`"rounded-[2px] p-1"`, `"rounded-[calc(var(--radius)-8px)] p-1"`],
    [`"rounded-[4px] p-1"`, `"rounded-[calc(var(--radius)-6px)] p-1"`],
    [`"gap-1 p-[3px]"`, `"gap-1 p-0.75"`],
    [`"gap-1 py-[2px]"`, `"gap-1 py-0.5"`],
    [`"ml-[-0.3rem] mr-[-0.3rem]"`, `"ml-[--spacing(-1.2)] mr-[--spacing(-1.2)]"`],
    [`"ml-[-0.15rem] mr-[-0.15rem]"`, `"ml-[--spacing(-0.6)] mr-[--spacing(-0.6)]"`],
  ])("rewrites %s", (input, expected) => {
    expect(transformSource(input, "any.tsx")).toBe(expected);
  });

  it("maps bg-white to bg-background only in slider.tsx", () => {
    expect(transformSource(`"size-3 bg-white"`, "slider.tsx")).toBe(`"size-3 bg-background"`);
    expect(transformSource(`"size-3 bg-white"`, "other.tsx")).toBe(`"size-3 bg-white"`);
  });

  it("makes inherited code compile with exactOptionalPropertyTypes", () => {
    expect(transformSource("{ locale?: Partial<Locale> }", "calendar.tsx")).toBe(
      "{ locale?: Partial<Locale> | undefined }",
    );
    expect(transformSource(`theme={theme as ToasterProps["theme"]}`, "sonner.tsx")).toBe(
      `theme={theme as NonNullable<ToasterProps["theme"]>}`,
    );
  });

  it.each([
    ["slider.tsx", 'data-slot="slider-thumb"\n          key={index}', "aria-label={props"],
    ["scroll-area.tsx", 'data-slot="scroll-area-viewport"\n        className="x"', "tabIndex={0}"],
    ["combobox.tsx", 'data-slot="combobox-trigger"\n      className="x"', 'aria-label="Open list"'],
    ["combobox.tsx", 'data-slot="combobox-clear"\n      className="x"', 'aria-label="Clear"'],
    ["calendar.tsx", "      locale={locale}\n      formatters={{", "labelDayButton"],
  ])("fixes an accessibility gap in %s, once", (file, source, expected) => {
    const once = transformSource(source, file);
    expect(once).toContain(expected);
    expect(transformSource(once, file)).toBe(once);
  });

  it("removes reduced-opacity muted text from trace.tsx", () => {
    expect(transformSource('"text-muted-foreground/70"', "trace.tsx")).toBe('"text-muted-foreground"');
    expect(transformSource('"text-muted-foreground/70"', "other.tsx")).toBe('"text-muted-foreground/70"');
  });

  it("keeps variants attached to rewritten classes", () => {
    expect(transformSource(`"group-data-[x]:p-[3px]"`, "any.tsx")).toBe(`"group-data-[x]:p-0.75"`);
  });

  it("leaves values that already use tokens alone", () => {
    const source = `"rounded-[min(var(--radius-md),10px)] ml-[calc(--spacing(2)-1px)] gap-[--spacing(var(--gap))]"`;
    expect(transformSource(source, "any.tsx")).toBe(source);
  });

  it("is idempotent", () => {
    const source = [
      `import { Button } from "@/components/ui/button"`,
      `import { useIsMobile } from "@/hooks/use-mobile"`,
      `"bg-black/10 rounded-[2px] rounded-[4px] p-[3px] py-[2px] ml-[-0.3rem] mr-[-0.15rem] bg-white"`,
    ].join("\n");
    const once = transformSource(source, "slider.tsx");
    expect(transformSource(once, "slider.tsx")).toBe(once);
  });
});
