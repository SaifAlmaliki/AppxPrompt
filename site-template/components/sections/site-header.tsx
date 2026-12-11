import Link from "next/link";

import { Button } from "@/components/ui/button";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { cn, type StampProps, stampProps } from "@/lib/utils";

import { MobileNav } from "./mobile-nav";
import { NavLinks } from "./nav-links";
import type { NavLink } from "./types";

export type SiteHeaderProps = {
  siteName: string;
  links: NavLink[];
  cta?: NavLink;
  signIn?: NavLink;
  variant?: "bar" | "centered" | "split";
  themeToggle?: boolean;
  labels: {
    menu: string;
    closeMenu: string;
    primaryNav: string;
    theme: string;
  };
};

/**
 * The most links each layout shows in its desktop navigation. A site with more keeps the menu button at every width,
 * and the menu always lists every link.
 */
export const HEADER_NAV_LIMITS = { bar: 7, centered: 7, split: 5 } as const;

/** The breakpoint from which "centered" and "split" show their desktop navigation and hide the menu button. */
const NAV_FROM = { centered: "md", split: "lg" } as const;

/**
 * Where "bar" starts setting its links beside the name. At 768 px even three links, the name and the actions wrapped
 * onto two rows, and at 1024 px six or more did, so the links stay in the menu until lg, or xl past five.
 */
export function barNavFrom(links: number): "lg" | "xl" {
  return links <= 5 ? "lg" : "xl";
}

const BAR_NAV_SHOWN = { lg: "lg:block", xl: "xl:block" } as const;

/** Beside the links, a name of up to 40% of the row keeps to one line, and the links wrap instead. */
const BAR_BRAND_BESIDE_NAV = {
  lg: "lg:max-w-2/5 lg:shrink-0",
  xl: "xl:max-w-2/5 xl:shrink-0",
} as const;

const FOCUS =
  "outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

/**
 * The site's header. "bar" sets the navigation beside the name, "centered" is a two-tier masthead with the name in the
 * middle, "split" floats the navigation in a tinted track between the name and the actions. Below the layout's
 * breakpoint (md for "centered", lg for "split", lg or xl for "bar" by how many links it has) the links move into
 * the menu.
 */
function SiteHeader({
  siteName,
  links,
  cta,
  signIn,
  variant = "bar",
  themeToggle = false,
  labels,
  ...rest
}: SiteHeaderProps & StampProps) {
  const stamp = stampProps(rest);
  const shown = links.slice(0, HEADER_NAV_LIMITS[variant]);
  const overflow = links.length > shown.length;
  const barFrom = barNavFrom(shown.length);
  const navFrom = variant === "bar" ? barFrom : NAV_FROM[variant];

  const brand = (
    <Link
      href="/"
      className={cn(
        "inline-flex min-h-11 min-w-0 items-center gap-2.5 rounded-sm font-display text-foreground",
        variant === "centered"
          ? "text-2xl md:justify-self-center md:text-3xl"
          : "text-xl",
        variant === "bar" && shown.length > 0 && BAR_BRAND_BESIDE_NAV[barFrom],
        FOCUS,
      )}
    >
      {variant === "split" ? (
        <span
          aria-hidden="true"
          className="size-3 shrink-0 rounded-sm bg-accent"
        />
      ) : null}
      {siteName}
    </Link>
  );

  const signInLink = signIn ? (
    <Button asChild variant="ghost" className="hidden md:inline-flex">
      <Link href={signIn.href}>{signIn.label}</Link>
    </Button>
  ) : null;
  const toggle = themeToggle ? <ThemeToggle label={labels.theme} /> : null;
  const ctaLink = cta ? (
    <Button asChild className="hidden sm:inline-flex">
      <Link href={cta.href}>{cta.label}</Link>
    </Button>
  ) : null;
  const menu =
    links.length > 0 || cta || signIn ? (
      <MobileNav
        siteName={siteName}
        links={links}
        cta={cta}
        signIn={signIn}
        labels={labels}
        from={navFrom}
        always={overflow}
      />
    ) : null;

  if (variant === "centered")
    return (
      <header
        {...stamp}
        data-variant="centered"
        className="border-border border-b bg-background"
      >
        <div className="container flex min-h-16 items-center justify-between gap-4 py-2 md:grid md:min-h-24 md:grid-cols-[1fr_auto_1fr]">
          <div className="hidden items-center md:flex">{signInLink}</div>
          {brand}
          <div className="flex shrink-0 items-center justify-end gap-2">
            {toggle}
            {ctaLink}
            {menu}
          </div>
        </div>
        {shown.length > 0 ? (
          <div className="hidden border-border border-t md:block">
            <NavLinks
              links={shown}
              label={labels.primaryNav}
              className="container"
              listClassName="justify-center py-1"
            />
          </div>
        ) : null}
      </header>
    );

  // A flex row rather than a three-column grid: the name can wrap and the track can wrap, so nothing overflows.
  if (variant === "split")
    return (
      <header {...stamp} data-variant="split" className="bg-background">
        <div className="container flex min-h-16 items-center justify-between gap-4 py-3 lg:min-h-20">
          {brand}
          {shown.length > 0 ? (
            <NavLinks
              links={shown}
              label={labels.primaryNav}
              layout="pill"
              className="hidden min-w-0 flex-1 justify-center lg:flex"
              listClassName="flex-wrap justify-center"
            />
          ) : null}
          <div className="flex shrink-0 items-center justify-end gap-2">
            {signInLink}
            {toggle}
            {ctaLink}
            {menu}
          </div>
        </div>
      </header>
    );

  return (
    <header
      {...stamp}
      data-variant="bar"
      className="border-border border-b bg-background"
    >
      <div className="container flex min-h-16 items-center gap-4 py-2 md:min-h-20 md:gap-8">
        {brand}
        {shown.length > 0 ? (
          <NavLinks
            links={shown}
            label={labels.primaryNav}
            className={cn("hidden min-w-0", BAR_NAV_SHOWN[barFrom])}
          />
        ) : null}
        <div className="ms-auto flex shrink-0 items-center gap-2">
          {signInLink}
          {toggle}
          {ctaLink}
          {menu}
        </div>
      </div>
    </header>
  );
}

export { SiteHeader };
