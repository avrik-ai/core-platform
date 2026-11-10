"use client";

import type { ReactNode } from "react";

import { BrandLogo, Separator, Spinner, useBrand } from "../../ui/index";

/** The template's two-column authentication layout (auth/v1/login), with the product's brand. */
/** Without children, it shows a loading state. */
export function AuthLayout({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  const { name } = useBrand();
  return (
    <main>
      <div className="grid h-dvh justify-center p-2 lg:grid-cols-2">
        <div className="bg-primary relative order-2 hidden h-full rounded-3xl lg:flex">
          <div className="text-primary-foreground absolute top-10 space-y-1 px-10">
            <p className="text-2xl font-medium">{name}</p>
            <p className="text-sm">One sign-in for every module.</p>
          </div>
          <div className="absolute bottom-10 flex w-full justify-between px-10">
            <div className="text-primary-foreground flex-1 space-y-1">
              <p className="font-medium">Single sign-on</p>
              <p className="text-sm">Sign in through your organization's identity provider.</p>
            </div>
            <Separator orientation="vertical" className="mx-3 h-auto!" />
            <div className="text-primary-foreground flex-1 space-y-1">
              <p className="font-medium">Need help?</p>
              <p className="text-sm">Ask your administrator to check your access.</p>
            </div>
          </div>
        </div>
        <div className="relative order-1 flex h-full">
          <div className="absolute top-5 left-10">
            <BrandLogo className="h-6 w-auto" />
          </div>
          <div className="mx-auto flex w-full flex-col justify-center space-y-8 px-4 sm:w-[350px] sm:px-0">
            <div className="space-y-2 text-center">
              <h1 className="text-3xl font-medium">{title}</h1>
              {description && <p className="text-muted-foreground text-sm">{description}</p>}
            </div>
            {children ?? (
              <div className="flex justify-center">
                <Spinner className="size-6" />
              </div>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
