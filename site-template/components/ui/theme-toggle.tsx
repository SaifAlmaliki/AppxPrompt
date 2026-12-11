"use client";

import { MoonIcon, SunIcon } from "lucide-react";
import { useTheme } from "next-themes";
import { useSyncExternalStore } from "react";

import { cn, type StampProps, stampProps } from "@/lib/utils";

import { Button } from "./button";

const subscribe = () => () => {};

/**
 * Switches between the light and dark theme. The theme is only known in the browser, so the server and the first
 * client render both say "not pressed"; the real state follows straight after hydration. The icon is CSS-driven, so it's
 * right from the first paint.
 */
function ThemeToggle({
  label,
  className,
  ...rest
}: StampProps & {
  label: string;
  className?: string;
}) {
  const { resolvedTheme, setTheme } = useTheme();
  const hydrated = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const dark = hydrated && resolvedTheme === "dark";

  return (
    <Button
      {...stampProps(rest)}
      variant="ghost"
      size="icon"
      aria-label={label}
      aria-pressed={dark}
      // In dark mode it rests on surface-muted, ghost's hover colour, so it hovers and presses on the border colour.
      className={cn(
        "dark:bg-surface-muted dark:active:bg-border dark:hover:bg-border/60",
        className,
      )}
      onClick={() => setTheme(dark ? "light" : "dark")}
    >
      <SunIcon aria-hidden="true" className="dark:hidden" />
      <MoonIcon aria-hidden="true" className="hidden dark:block" />
    </Button>
  );
}

export { ThemeToggle };
