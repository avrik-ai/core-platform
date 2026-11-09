import { render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ThemeProvider } from "../../src/ui/theme/theme-provider";

function setSystemDark(dark: boolean) {
  vi.mocked(window.matchMedia).mockImplementation(
    (query: string) =>
      ({
        matches: dark && query.includes("dark"),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }) as unknown as MediaQueryList,
  );
}

describe("ThemeProvider", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
    document.documentElement.removeAttribute("style");
  });

  afterEach(() => {
    setSystemDark(false);
  });

  it("follows a dark system setting by default", async () => {
    setSystemDark(true);
    render(<ThemeProvider>content</ThemeProvider>);
    await waitFor(() => expect(document.documentElement).toHaveClass("dark"));
  });

  it("follows a light system setting by default", async () => {
    setSystemDark(false);
    render(<ThemeProvider>content</ThemeProvider>);
    await waitFor(() => expect(document.documentElement).toHaveClass("light"));
    expect(document.documentElement).not.toHaveClass("dark");
  });

  it("lets an explicit choice override the system setting", async () => {
    setSystemDark(true);
    localStorage.setItem("theme", "light");
    render(<ThemeProvider>content</ThemeProvider>);
    await waitFor(() => expect(document.documentElement).toHaveClass("light"));
    expect(document.documentElement).not.toHaveClass("dark");
  });

  it("accepts a different default mode", async () => {
    setSystemDark(false);
    render(<ThemeProvider defaultMode="dark">content</ThemeProvider>);
    await waitFor(() => expect(document.documentElement).toHaveClass("dark"));
  });
});
