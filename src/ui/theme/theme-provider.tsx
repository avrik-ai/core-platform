"use client";

import type { ReactNode } from "react";

import { ThemeProvider as NextThemesProvider, useTheme } from "next-themes";

export { useTheme };

export type ThemeMode = "system" | "light" | "dark";

export type ThemeProviderProps = {
  /** The mode to use until the user makes a choice. */
  defaultMode?: ThemeMode;
  children: ReactNode;
};

/**
 * Applies light or dark mode with the `.dark` class, follows the system setting by default, and prevents a
 * wrong-mode flash on load. Requires `suppressHydrationWarning` on `<html>`.
 */
export function ThemeProvider({ defaultMode = "system", children }: ThemeProviderProps) {
  return (
    <NextThemesProvider attribute="class" defaultTheme={defaultMode} enableSystem disableTransitionOnChange>
      {children}
    </NextThemesProvider>
  );
}
