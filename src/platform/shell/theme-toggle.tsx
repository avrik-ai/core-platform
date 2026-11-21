"use client";

/** Light, dark or system (feature 007, FR-024). The choice is saved to the person's preferences (feature 005). */
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  useTheme,
} from "../../ui/index";
import { useConsoleContext, useConsoleFetch } from "./console-context";

export function ThemeToggle(props: { save?: boolean }) {
  const { theme, setTheme } = useTheme();
  const { apiBase } = useConsoleContext();
  const consoleFetch = useConsoleFetch();
  function choose(next: string) {
    setTheme(next);
    if (props.save === false) return;
    void consoleFetch(`${apiBase}/me/preferences`, {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ theme: next }),
    }).catch(() => undefined);
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Theme">
          <span className="relative size-4">
            <SunIcon className="absolute inset-0 dark:hidden" />
            <MoonIcon className="absolute inset-0 hidden dark:block" />
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup value={theme ?? "system"} onValueChange={choose}>
          <DropdownMenuRadioItem value="light">
            <SunIcon /> Light
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">
            <MoonIcon /> Dark
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system">
            <MonitorIcon /> System
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
