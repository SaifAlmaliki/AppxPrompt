import Link from "next/link";

import { cn, type StampProps, stampProps } from "@/lib/utils";

import type { NavLink } from "./types";

export type SiteFooterProps = {
  siteName: string;
  tagline?: string;
  links: NavLink[];
  contact?: {
    address?: string;
    phone?: string;
    email?: string;
    hours?: string[];
  };
  variant?: "columns" | "minimal";
  labels: { footerNav: string };
};

const FOCUS =
  "outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";
const LINK = cn(
  "inline-flex min-h-11 items-center rounded-sm underline-offset-4 transition-colors hover:text-primary hover:underline",
  FOCUS,
);

function telHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, "")}`;
}

// Phone numbers and emails read left to right in every language.
function Contact({
  contact,
  inline,
}: {
  contact: NonNullable<SiteFooterProps["contact"]>;
  inline?: boolean;
}) {
  const { address, phone, email, hours } = contact;
  if (!address && !phone && !email && !hours?.length) return null;
  return (
    <address
      className={cn(
        "flex text-muted-foreground not-italic",
        inline
          ? "flex-wrap items-center gap-x-6 gap-y-1"
          : "flex-col items-start gap-1",
      )}
    >
      {address ? (
        <p className="whitespace-pre-line text-foreground">{address}</p>
      ) : null}
      {phone ? (
        <a href={telHref(phone)} dir="ltr" className={LINK}>
          {phone}
        </a>
      ) : null}
      {email ? (
        <a href={`mailto:${email}`} dir="ltr" className={cn(LINK, "break-all")}>
          {email}
        </a>
      ) : null}
      {hours?.length ? (
        <ul
          className={cn(
            "flex flex-col gap-1",
            inline ? "sm:flex-row sm:gap-6" : "mt-3",
          )}
        >
          {hours.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
    </address>
  );
}

/**
 * The site's footer. "columns" gives the name and tagline, the links and the contact details a column each over a
 * fine print row; "minimal" keeps everything to one quiet line with the contact details beneath.
 */
function SiteFooter({
  siteName,
  tagline,
  links,
  contact,
  variant = "columns",
  labels,
  ...rest
}: SiteFooterProps & StampProps) {
  const stamp = stampProps(rest);
  const brand = (
    <Link
      href="/"
      className={cn(
        "inline-flex min-h-11 w-fit items-center rounded-sm font-display text-foreground",
        variant === "columns" ? "text-2xl" : "text-xl",
        FOCUS,
      )}
    >
      {siteName}
    </Link>
  );
  const nav =
    links.length > 0 ? (
      <nav aria-label={labels.footerNav}>
        <ul
          className={
            variant === "columns" ? "flex flex-col" : "flex flex-wrap gap-x-6"
          }
        >
          {links.map((link) => (
            <li key={`${link.href} ${link.label}`}>
              <Link href={link.href} className={LINK}>
                {link.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    ) : null;
  const fine = <p className="text-muted-foreground text-sm">© {siteName}</p>;

  if (variant === "minimal")
    return (
      <footer
        {...stamp}
        data-variant="minimal"
        className="border-border border-t"
      >
        <div className="container flex flex-col gap-6 py-10 md:flex-row md:items-center md:justify-between md:gap-10">
          <div className="flex min-w-0 flex-col">
            {brand}
            {tagline ? (
              <p className="text-muted-foreground text-sm">{tagline}</p>
            ) : null}
          </div>
          {nav}
          {fine}
        </div>
        {contact ? (
          <div className="container border-border border-t py-6 text-sm">
            <Contact contact={contact} inline />
          </div>
        ) : null}
      </footer>
    );

  return (
    <footer
      {...stamp}
      data-variant="columns"
      className="border-border border-t bg-surface"
    >
      <div className="container grid gap-10 py-14 md:grid-cols-12 md:gap-8 md:py-20">
        <div className="flex min-w-0 flex-col gap-3 md:col-span-5">
          {brand}
          {tagline ? (
            <p className="max-w-sm text-muted-foreground">{tagline}</p>
          ) : null}
        </div>
        {nav ? (
          <div className="min-w-0 md:col-span-3 md:col-start-7">{nav}</div>
        ) : null}
        {contact ? (
          <div className="min-w-0 md:col-span-3 md:col-start-10">
            <Contact contact={contact} />
          </div>
        ) : null}
      </div>
      <div className="border-border border-t">
        <div className="container flex min-h-14 items-center py-4">{fine}</div>
      </div>
    </footer>
  );
}

export { SiteFooter };
