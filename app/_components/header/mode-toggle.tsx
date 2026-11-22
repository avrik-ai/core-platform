"use client";

import { Button, useTheme } from "@avrik-ai/core-platform/ui";
import { Monitor, Moon, Sun } from "lucide-react";

const MODE_CYCLE = ["light", "dark", "system"];

/** Based on the upstream template's theme switcher. Icons switch with CSS, so they're right from the first paint. */
export function ModeToggle() {
  const { theme, resolvedTheme, setTheme } = useTheme();

  const cycle = () => {
    // When following the system, go to the opposite of what's showing, so a click always changes the page.
    if (theme === "system" || !theme) {
      setTheme(resolvedTheme === "dark" ? "light" : "dark");
      return;
    }
    setTheme(MODE_CYCLE[(MODE_CYCLE.indexOf(theme) + 1) % MODE_CYCLE.length] as string);
  };

  return (
    <Button size="icon" variant="ghost" onClick={cycle} aria-label="Color mode: switch to the next one">
      <Sun className="hidden dark:block" />
      <Moon className="block dark:hidden" />
      <Monitor className="hidden" />
    </Button>
  );
}
