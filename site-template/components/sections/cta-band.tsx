import { ArrowRightIcon } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { SectionHeading } from "@/components/ui/section-heading";
import { type StampProps, stampProps } from "@/lib/utils";

import type { HeadingLevel, NavLink } from "./types";

export type CtaBandProps = {
  title: string;
  text?: string;
  primary: NavLink;
  secondary?: NavLink;
  variant?: "solid" | "split" | "quiet";
  headingLevel?: HeadingLevel;
};

// Buttons that sit on the primary colour swap its foreground and background.
const ON_PRIMARY =
  "bg-primary-foreground text-primary hover:bg-primary-foreground/90 focus-visible:ring-primary-foreground focus-visible:ring-offset-primary active:bg-primary-foreground/80";
const OUTLINE_ON_PRIMARY =
  "border-primary-foreground/40 text-primary-foreground hover:border-primary-foreground hover:bg-primary-foreground/10 focus-visible:ring-primary-foreground focus-visible:ring-offset-primary active:bg-primary-foreground/20";

/**
 * A closing call to action. "solid" is a full-width band in the primary colour, "split" a bordered panel with the
 * actions on a tinted side, "quiet" a ruled line of type with an underlined link.
 */
function CtaBand({
  title,
  text,
  primary,
  secondary,
  variant = "solid",
  headingLevel = 2,
  ...rest
}: CtaBandProps & StampProps) {
  const stamp = stampProps(rest);
  const arrow = (
    <ArrowRightIcon aria-hidden="true" className="shrink-0 rtl:-scale-x-100" />
  );

  if (variant === "quiet")
    return (
      <section
        {...stamp}
        data-variant="quiet"
        className="container py-16 md:py-24"
      >
        <div className="grid gap-8 border-border border-t pt-10 md:grid-cols-12 md:items-end md:pt-14">
          <SectionHeading
            title={title}
            lede={text}
            level={headingLevel}
            className="md:col-span-8"
          />
          <div className="flex flex-col items-start gap-1 md:col-span-4 md:items-end">
            <Link
              href={primary.href}
              className="inline-flex min-h-11 items-center gap-3 rounded-sm font-display text-foreground text-xl underline decoration-2 decoration-accent underline-offset-8 outline-hidden transition-[text-underline-offset] hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              {primary.label}
              {arrow}
            </Link>
            {secondary ? (
              <Link
                href={secondary.href}
                className="inline-flex min-h-11 items-center rounded-sm text-muted-foreground underline-offset-4 outline-hidden transition-colors hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              >
                {secondary.label}
              </Link>
            ) : null}
          </div>
        </div>
      </section>
    );

  if (variant === "split")
    return (
      <section
        {...stamp}
        data-variant="split"
        className="container py-12 md:py-20"
      >
        <div className="grid overflow-hidden rounded-xl border border-border bg-surface shadow-card md:grid-cols-12">
          <div className="min-w-0 p-6 md:col-span-7 md:p-12">
            <SectionHeading title={title} lede={text} level={headingLevel} />
          </div>
          <div className="flex flex-col items-start justify-center gap-3 border-border border-t bg-surface-muted p-6 md:col-span-5 md:border-s md:border-t-0 md:p-12">
            <Button asChild size="lg">
              <Link href={primary.href}>
                {primary.label}
                {arrow}
              </Link>
            </Button>
            {secondary ? (
              <Button asChild size="lg" variant="outline">
                <Link href={secondary.href}>{secondary.label}</Link>
              </Button>
            ) : null}
          </div>
        </div>
      </section>
    );

  return (
    <section
      {...stamp}
      data-variant="solid"
      className="bg-primary text-primary-foreground"
    >
      <div className="container grid gap-8 py-16 md:grid-cols-12 md:items-end md:py-24">
        <SectionHeading
          title={title}
          lede={text}
          level={headingLevel}
          className="md:col-span-7 [&_p]:text-primary-foreground"
        />
        <div className="flex flex-wrap items-center gap-3 md:col-span-5 md:justify-end">
          <Button asChild size="lg" className={ON_PRIMARY}>
            <Link href={primary.href}>
              {primary.label}
              {arrow}
            </Link>
          </Button>
          {secondary ? (
            <Button
              asChild
              size="lg"
              variant="outline"
              className={OUTLINE_ON_PRIMARY}
            >
              <Link href={secondary.href}>{secondary.label}</Link>
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}

export { CtaBand };
