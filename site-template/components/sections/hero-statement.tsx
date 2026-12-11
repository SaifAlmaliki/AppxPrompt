import { ArrowRightIcon } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { type StampProps, stampProps } from "@/lib/utils";

import type { NavLink } from "./types";

export type HeroStatementProps = {
  eyebrow?: string;
  title: string;
  lede?: string;
  primary?: NavLink;
  secondary?: NavLink;
  details?: { label: string; value: string }[];
};

/**
 * Type alone: one large statement, centred from md up, over a ruled row of plain facts such as opening hours or the
 * address (never statistics).
 */
function HeroStatement({
  eyebrow,
  title,
  lede,
  primary,
  secondary,
  details,
  ...rest
}: HeroStatementProps & StampProps) {
  return (
    <section
      {...stampProps(rest)}
      className="container flex flex-col items-start gap-7 py-16 text-start md:items-center md:py-28 md:text-center lg:py-32"
    >
      <span aria-hidden="true" className="h-1 w-12 rounded-sm bg-accent" />
      {eyebrow ? (
        <p className="eyebrow font-medium text-muted-foreground">{eyebrow}</p>
      ) : null}
      <h1 className="min-w-0 max-w-5xl text-display">{title}</h1>
      {lede ? (
        <p className="max-w-2xl text-lg text-muted-foreground">{lede}</p>
      ) : null}
      {primary || secondary ? (
        <div className="flex flex-wrap items-center gap-3 pt-2 md:justify-center">
          {primary ? (
            <Button asChild size="lg">
              <Link href={primary.href}>
                {primary.label}
                <ArrowRightIcon
                  aria-hidden="true"
                  className="rtl:-scale-x-100"
                />
              </Link>
            </Button>
          ) : null}
          {secondary ? (
            <Button asChild size="lg" variant="outline">
              <Link href={secondary.href}>{secondary.label}</Link>
            </Button>
          ) : null}
        </div>
      ) : null}
      {details?.length ? (
        <dl className="mt-6 flex w-full max-w-4xl flex-col border-border border-t md:mt-10 md:flex-row md:border-b">
          {details.map((detail) => (
            <div
              key={`${detail.label} ${detail.value}`}
              className="flex min-w-0 flex-col gap-1 border-border border-b py-4 md:flex-1 md:not-first:border-s md:border-b-0 md:px-6 md:py-6"
            >
              <dt className="eyebrow text-muted-foreground">{detail.label}</dt>
              <dd className="font-display text-lg">{detail.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}

export { HeroStatement };
