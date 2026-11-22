import type { ReactNode } from "react";

import { cookies } from "next/headers";

import { BrandProvider, defineBrand, ThemeProvider, Toaster, TooltipProvider } from "@avrik-ai/core-platform/ui";
import type { Metadata } from "next";

import "./globals.css";

export const metadata: Metadata = {
  title: "core-platform authentication test app",
  robots: { index: false, follow: false },
};

/** A second brand, so tests can check the screens take on any product's brand (FR-030). */
const beta = defineBrand({ name: "Beta Product" });

/** A minimal product console: it mounts the authentication handlers and screens against a real database. */
export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  const branded = (await cookies()).get("auth_brand")?.value === "beta";
  return (
    <html lang="en" suppressHydrationWarning {...(branded ? { "data-brand": "beta" } : {})}>
      <body className="min-h-screen antialiased">
        <ThemeProvider>
          <TooltipProvider>
            <BrandProvider {...(branded ? { brand: beta } : {})}>{children}</BrandProvider>
            <Toaster />
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
