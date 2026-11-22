import type { ReactNode } from "react";

import { cookies } from "next/headers";

import { BrandProvider, ThemeProvider, Toaster, TooltipProvider } from "@avrik-ai/core-platform/ui";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { Metadata } from "next";

import { isPlaygroundBrandId, playgroundBrands } from "./_brands/index";

import "./globals.css";

export const metadata: Metadata = {
  title: "core-platform playground",
  robots: { index: false, follow: false },
};

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  const cookieStore = await cookies();
  const savedBrand = cookieStore.get("playground_brand")?.value;
  const brandId = isPlaygroundBrandId(savedBrand) ? savedBrand : undefined;

  return (
    <html
      lang="en"
      data-content-layout="centered"
      data-navbar-style="sticky"
      {...(brandId ? { "data-brand": brandId } : {})}
      suppressHydrationWarning
    >
      <body className={`${GeistSans.variable} ${GeistMono.variable} min-h-screen antialiased`}>
        <ThemeProvider>
          <TooltipProvider>
            <BrandProvider {...(brandId ? { brand: playgroundBrands[brandId] } : {})}>{children}</BrandProvider>
            <Toaster />
          </TooltipProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
