import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { BrandLogo } from "../../src/ui/brand/brand-logo";
import { BrandProvider, useBrand } from "../../src/ui/brand/brand-provider";
import { defineBrand } from "../../src/ui/brand/define-brand";

function BrandName() {
  return <span>{useBrand().name}</span>;
}

describe("defineBrand", () => {
  it("returns the config", () => {
    expect(defineBrand({ name: "Example", logo: { light: "/l.svg" } })).toEqual({
      name: "Example",
      logo: { light: "/l.svg" },
    });
  });

  it.each(["", "   "])("throws on an empty name (%j)", (name) => {
    expect(() => defineBrand({ name })).toThrow(/name/);
  });
});

describe("BrandProvider and useBrand", () => {
  it("gives the platform default brand with no provider", () => {
    render(<BrandName />);
    expect(screen.getByText("core-platform")).toBeInTheDocument();
  });

  it("gives the default brand when the provider has no brand", () => {
    render(
      <BrandProvider>
        <BrandName />
      </BrandProvider>,
    );
    expect(screen.getByText("core-platform")).toBeInTheDocument();
  });

  it("gives the supplied brand", () => {
    render(
      <BrandProvider brand={defineBrand({ name: "Example" })}>
        <BrandName />
      </BrandProvider>,
    );
    expect(screen.getByText("Example")).toBeInTheDocument();
  });
});

describe("BrandLogo", () => {
  const withBrand = (config: Parameters<typeof defineBrand>[0], variant?: "full" | "mark") =>
    render(
      <BrandProvider brand={defineBrand(config)}>
        <BrandLogo {...(variant ? { variant } : {})} />
      </BrandProvider>,
    );

  it("shows the brand name as text with no logo", () => {
    withBrand({ name: "Example" });
    expect(screen.getByText("Example")).toBeInTheDocument();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("shows separate light and dark logos, each limited to its mode", () => {
    const { container } = withBrand({ name: "Example", logo: { light: "/l.svg", dark: "/d.svg" } });
    const images = [...container.querySelectorAll("img")];
    expect(images.map((image) => image.getAttribute("src"))).toEqual(["/l.svg", "/d.svg"]);
    expect(images[0]).toHaveClass("dark:hidden");
    expect(images[1]).toHaveClass("hidden", "dark:block");
  });

  it("uses the light logo in dark mode when there is no dark logo", () => {
    const { container } = withBrand({ name: "Example", logo: { light: "/l.svg" } });
    const images = [...container.querySelectorAll("img")];
    expect(images).toHaveLength(1);
    expect(images[0]).toHaveAttribute("src", "/l.svg");
    expect(images[0]).not.toHaveClass("dark:hidden");
  });

  it("gives every logo the brand name as alt text once", () => {
    withBrand({ name: "Example", logo: { light: "/l.svg", dark: "/d.svg" } });
    expect(screen.getAllByAltText("Example")).toHaveLength(2);
  });

  it("uses the mark when asked", () => {
    const { container } = withBrand({ name: "Example", logo: { light: "/l.svg", mark: "/m.svg" } }, "mark");
    expect(container.querySelector("img")).toHaveAttribute("src", "/m.svg");
  });

  it("shows the first letter when asked for a mark with none set", () => {
    withBrand({ name: "Example", logo: { light: "/l.svg" } }, "mark");
    expect(screen.getByText("E")).toBeInTheDocument();
  });
});
