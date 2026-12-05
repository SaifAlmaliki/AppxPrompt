"use client";

import { MenuIcon } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";

import { NavLinks } from "./nav-links";
import type { NavLink } from "./types";

/**
 * The header's menu below md: a labelled button that opens a Sheet from the end edge. The Sheet traps focus, closes on
 * Escape and hands focus back to the button; following a link closes it too.
 */
function MobileNav({
  siteName,
  links,
  cta,
  signIn,
  labels,
}: {
  siteName: string;
  links: NavLink[];
  cta?: NavLink;
  signIn?: NavLink;
  labels: { menu: string; closeMenu: string; primaryNav: string };
}) {
  const [open, setOpen] = useState(false);
  // Named up front so the button can point at the menu while it is closed too.
  const menuId = useId();
  const close = () => setOpen(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild aria-controls={menuId}>
        <Button variant="outline" className="md:hidden">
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

export { MobileNav };
