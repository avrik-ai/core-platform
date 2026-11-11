"use client";

/**
 * The App home's tabs (feature 007, FR-027, FR-027a): the landing page, then one tab per allowed dashboard. Each tab is
 * its own address. The tab shown is remembered per App in the `cp_home` cookie, written here in the browser, never by
 * a server render: "JSON { [appId]: moduleId | "home" }, at most 50 entries, most recent first".
 */
import { useEffect } from "react";

import Link from "next/link";

import { cn } from "cn";

export type HomeTab = { label: string; href: string; current: boolean; module: string | null };

const COOKIE = "cp_home";
const LIMIT = 50;

function remember(appId: string, tab: string) {
  let entries: [string, string][] = [];
  const raw = document.cookie
    .split("; ")
    .find((part) => part.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);
  try {
    entries = Object.entries(raw ? (JSON.parse(decodeURIComponent(raw)) as Record<string, string>) : {});
  } catch {
    entries = [];
  }
  const next = [[appId, tab], ...entries.filter(([key]) => key !== appId)].slice(0, LIMIT);
  const value = encodeURIComponent(JSON.stringify(Object.fromEntries(next)));
  document.cookie = `${COOKIE}=${value}; path=/; max-age=31536000; samesite=lax`;
}

export function HomeTabs(props: { appId: string; tabs: HomeTab[] }) {
  const current = props.tabs.find((tab) => tab.current);
  useEffect(() => {
    if (current) remember(props.appId, current.module ?? "home");
  }, [current, props.appId]);
  // No tab bar when there's nothing but the landing page (FR-027).
  if (props.tabs.length < 2) return null;
  return (
    <nav aria-label="App home" className="mb-4 border-b">
      <ul className="-mb-px flex gap-4 overflow-x-auto">
        {props.tabs.map((tab) => (
          <li key={tab.href}>
            <Link
              prefetch={false}
              href={tab.href}
              aria-current={tab.current ? "page" : undefined}
              className={cn(
                "inline-flex h-9 items-center border-b-2 px-1 text-sm whitespace-nowrap",
                tab.current
                  ? "border-primary text-foreground font-medium"
                  : "text-muted-foreground hover:text-foreground border-transparent",
              )}
            >
              {tab.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
