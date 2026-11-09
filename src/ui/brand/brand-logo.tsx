"use client";

import { cn } from "cn";

import { useBrand } from "./brand-provider";

export type BrandLogoProps = {
  variant?: "full" | "mark";
  className?: string;
};

/**
 * Shows the current brand's logo. Light and dark logos are switched with CSS rather than JavaScript, so the right
 * one shows from the first paint and the server and browser output match.
 */
export function BrandLogo({ variant = "full", className }: BrandLogoProps) {
  const { name, logo } = useBrand();

  if (variant === "mark") {
    return logo?.mark ? (
      <img src={logo.mark} alt={name} className={className} />
    ) : (
      <span className={cn("font-semibold", className)}>{name.trim().charAt(0).toUpperCase()}</span>
    );
  }

  if (!logo?.light && !logo?.dark) {
    return <span className={cn("font-semibold", className)}>{name}</span>;
  }

  if (logo.light && logo.dark) {
    return (
      <>
        <img src={logo.light} alt={name} className={cn("dark:hidden", className)} />
        <img src={logo.dark} alt={name} className={cn("hidden dark:block", className)} />
      </>
    );
  }

  return <img src={logo.light ?? logo.dark} alt={name} className={className} />;
}
