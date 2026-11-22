"use client";

import type { ReactNode } from "react";

import { BrandLogo, Separator, useBrand } from "@avrik-ai/core-platform/ui";

/** Ported from the upstream template's two-column auth layout, using the current brand. */
export default function AuthLayout({ children }: Readonly<{ children: ReactNode }>) {
  const { name } = useBrand();
  return (
    <main>
      <div className="grid h-dvh justify-center p-2 lg:grid-cols-2">
        <div data-testid="auth-panel" className="bg-primary relative order-2 hidden h-full rounded-3xl lg:flex">
          <div className="text-primary-foreground absolute top-10 space-y-1 px-10">
            <h2 className="text-2xl font-medium">{name}</h2>
            <p className="text-sm">One sign-in for every module.</p>
          </div>

          <div className="absolute bottom-10 flex w-full justify-between px-10">
            <div className="text-primary-foreground flex-1 space-y-1">
              <h2 className="font-medium">Single sign-on</h2>
              <p className="text-sm">Sign in through your organization's identity provider.</p>
            </div>
            <Separator orientation="vertical" className="mx-3 h-auto!" />
            <div className="text-primary-foreground flex-1 space-y-1">
              <h2 className="font-medium">Need help?</h2>
              <p className="text-sm">Ask your administrator to check your access.</p>
            </div>
          </div>
        </div>
        <div className="relative order-1 flex h-full">
          <div className="absolute top-5 left-10">
            <BrandLogo className="h-6 w-auto" />
          </div>
          {children}
        </div>
      </div>
    </main>
  );
}
