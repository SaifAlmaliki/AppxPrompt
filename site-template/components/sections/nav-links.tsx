"use client";

import { ArrowRightIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { cn, type StampProps, stampProps } from "@/lib/utils";

import type { NavLink } from "./types";

const FOCUS =
  "outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

// "line" underlines the current page in the accent, "pill" lifts it out of a tinted track, "stacked" is the mobile menu.
const LAYOUTS = {
  line: {
    list: "flex flex-wrap items-center gap-x-1",
    item: "relative inline-flex min-h-11 items-center rounded-sm px-3 text-muted-foreground transition-colors after:absolute after:inset-x-3 after:bottom-1.5 after:h-0.5 after:scale-x-0 after:bg-accent after:transition-transform after:duration-(--duration-slow) after:ease-standard hover:text-foreground hover:after:scale-x-100 data-current:text-foreground data-current:after:scale-x-100",
  },
  pill: {
    list: "flex items-center gap-1 rounded-xl bg-surface-muted p-1",
    item: "inline-flex min-h-11 items-center rounded-lg px-4 text-muted-foreground transition-colors hover:text-foreground data-current:bg-background data-current:text-foreground data-current:shadow-card",
  },
  stacked: {
    list: "flex flex-col",
    item: "flex min-h-14 items-center justify-between gap-4 rounded-sm border-border border-b py-3 font-display text-2xl text-foreground transition-colors hover:text-primary data-current:text-primary",
  },
} as const;

/** "page" for the page itself, "true" for a page inside its section (the home page is only ever itself). */
function currentness(
  pathname: string,
  href: string,
): "page" | "true" | undefined {
  if (!href.startsWith("/")) return undefined;
  const path = href.split(/[?#]/)[0].replace(/(.)\/+$/, "$1");
  if (pathname === path) return "page";
  if (path !== "/" && pathname.startsWith(`${path}/`)) return "true";
  return undefined;
}

function NavLinks({
  links,
  label,
  layout = "line",
  className,
  listClassName,
  onNavigate,
  ...rest
}: StampProps & {
  links: NavLink[];
  /** The navigation's accessible name, in the site's language. */
  label: string;
  layout?: keyof typeof LAYOUTS;
  className?: string;
  listClassName?: string;
  /** Called when a link is followed, e.g. to close the menu it sits in. */
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const styles = LAYOUTS[layout];
  return (
    <nav {...stampProps(rest)} aria-label={label} className={className}>
      <ul className={cn(styles.list, listClassName)}>
        {links.map((link) => {
          const current = currentness(pathname, link.href);
          return (
            <li key={`${link.href} ${link.label}`}>
              <Link
                href={link.href}
                aria-current={current}
                data-current={current ? "" : undefined}
                className={cn(styles.item, FOCUS)}
                onClick={onNavigate}
              >
                {link.label}
                {layout === "stacked" ? (
                  <ArrowRightIcon
                    aria-hidden="true"
                    className="size-5 shrink-0 text-muted-foreground rtl:-scale-x-100"
                  />
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export { NavLinks };
