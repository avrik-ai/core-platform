import type { ReactNode } from "react";

import { BrandProvider, ThemeProvider, Toaster, TooltipProvider } from "@avrik-ai/core-platform/ui";

import { brand } from "../brand/brand";

import "./globals.css";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <ThemeProvider>
          <TooltipProvider>
            <BrandProvider brand={brand}>{children}</BrandProvider>
            <Toaster />
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
