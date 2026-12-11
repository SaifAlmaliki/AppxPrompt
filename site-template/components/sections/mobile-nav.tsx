"use client";

import { MenuIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { type StampProps, stampProps } from "@/lib/utils";

import { NavLinks } from "./nav-links";
import type { NavLink } from "./types";

// Tailwind's md, lg and xl breakpoints.
const WIDE = {
  md: "(min-width: 48rem)",
  lg: "(min-width: 64rem)",
  xl: "(min-width: 80rem)",
} as const;
const BUTTON_HIDDEN = {
  md: "md:hidden",
  lg: "lg:hidden",
  xl: "xl:hidden",
} as const;

/**
 * Calls `close` whenever the window grows past `query`, where the menu button disappears; returns the cleanup.
 */
function closeWhenWide(
  win: Pick<Window, "matchMedia">,
  query: string,
  close: () => void,
): () => void {
  const media = win.matchMedia(query);
  const onChange = (event: { matches: boolean }) => {
    if (event.matches) close();
  };
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/**
 * The header's menu: a labelled button that opens a Sheet from the end edge, hidden from `from` up unless `always` is
 * set (when the desktop navigation can't show every link). The Sheet lists every link, traps focus, closes on Escape
 * and hands focus back to the button; following a link, or widening the window past `from`, closes it too.
 */
function MobileNav({
  siteName,
  links,
  cta,
  signIn,
  labels,
  from = "md",
  always = false,
  ...rest
}: StampProps & {
  siteName: string;
  links: NavLink[];
  cta?: NavLink;
  signIn?: NavLink;
  labels: { menu: string; closeMenu: string; primaryNav: string };
  /** The breakpoint from which the button hides. */
  from?: "md" | "lg" | "xl";
  /** Keep the button at every width. */
  always?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // Named up front so the button can point at the menu while it is closed too.
  const menuId = useId();
  const close = () => setOpen(false);

  useEffect(() => {
    if (always) return;
    return closeWhenWide(window, WIDE[from], () => setOpen(false));
  }, [always, from]);

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild aria-controls={menuId}>
        <Button
          {...stampProps(rest)}
          variant="outline"
          className={always ? undefined : BUTTON_HIDDEN[from]}
        >
          <MenuIcon aria-hidden="true" />
          {labels.menu}
        </Button>
      </SheetTrigger>
      <SheetContent
        id={menuId}
        side="end"
        closeLabel={labels.closeMenu}
        aria-describedby={undefined}
      >
        <SheetHeader>
          <SheetTitle className="font-display">{siteName}</SheetTitle>
        </SheetHeader>
        {links.length > 0 ? (
          <NavLinks
            links={links}
            label={labels.primaryNav}
            layout="stacked"
            className="px-6"
            onNavigate={close}
          />
        ) : null}
        {cta || signIn ? (
          <SheetFooter>
            {cta ? (
              <Button asChild size="lg">
                <Link href={cta.href} onClick={close}>
                  {cta.label}
                </Link>
              </Button>
            ) : null}
            {signIn ? (
              <Button asChild size="lg" variant="outline">
                <Link href={signIn.href} onClick={close}>
                  {signIn.label}
                </Link>
              </Button>
            ) : null}
          </SheetFooter>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

export { closeWhenWide, MobileNav };
