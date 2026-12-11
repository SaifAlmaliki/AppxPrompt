import { ArrowRightIcon, CheckIcon } from "lucide-react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SectionHeading } from "@/components/ui/section-heading";
import { cn, type StampProps, stampProps } from "@/lib/utils";

import type { HeadingLevel, NavLink } from "./types";

export type PricingProps = {
  id?: string;
  eyebrow?: string;
  title: string;
  lede?: string;
  tiers: {
    name: string;
    price: string;
    period?: string;
    description: string;
    features: string[];
    cta: NavLink;
    highlighted?: boolean;
  }[];
  note?: string;
  highlightLabel?: string;
  headingLevel?: HeadingLevel;
};

/**
 * Plans as wide rows rather than a row of columns: the name and what it's for, what's included, then the price and
 * its action at the end, from lg up; at md the price and action share a row under the other two. The highlighted plan
 * gets a heavier primary border, the solid button and, when highlightLabel is given, a badge that says why in words.
 */
function Pricing({
  id,
  eyebrow,
  title,
  lede,
  tiers,
  note,
  highlightLabel,
  headingLevel = 2,
  ...rest
}: PricingProps & StampProps) {
  const ItemHeading = headingLevel === 2 ? "h3" : "h4";
  return (
    <section
      {...stampProps(rest)}
      id={id}
      className="container flex flex-col gap-10 py-16 md:gap-14 md:py-24"
    >
      <SectionHeading
        eyebrow={eyebrow}
        title={title}
        lede={lede}
        level={headingLevel}
      />
      <ul className="flex flex-col gap-4 md:gap-6">
        {tiers.map((tier) => (
          <li
            key={tier.name}
            className={cn(
              "grid min-w-0 gap-6 rounded-lg border bg-card p-6 text-card-foreground shadow-card md:grid-cols-2 md:gap-8 md:p-8 lg:grid-cols-12 lg:gap-x-6",
              tier.highlighted ? "border-2 border-primary" : "border-border",
            )}
          >
            <div className="flex min-w-0 flex-col items-start gap-3 lg:col-span-4">
              <div className="flex flex-wrap items-center gap-3">
                <ItemHeading className="min-w-0 font-display text-xl">
                  {tier.name}
                </ItemHeading>
                {tier.highlighted && highlightLabel ? (
                  <Badge>{highlightLabel}</Badge>
                ) : null}
              </div>
              <p className="text-muted-foreground">{tier.description}</p>
            </div>
            <ul className="flex min-w-0 flex-col gap-2 lg:col-span-5">
              {tier.features.map((feature) => (
                <li key={feature} className="flex min-w-0 items-start gap-3">
                  <CheckIcon
                    aria-hidden="true"
                    className="mt-1 size-4 shrink-0 text-muted-foreground"
                  />
                  <span className="min-w-0">{feature}</span>
                </li>
              ))}
            </ul>
            <div className="flex min-w-0 flex-col items-start gap-4 border-border border-t pt-6 md:col-span-2 md:flex-row md:flex-wrap md:items-center md:justify-between lg:col-span-3 lg:flex-col lg:flex-nowrap lg:items-end lg:justify-start lg:border-t-0 lg:pt-0 lg:text-end">
              <p className="min-w-0">
                <span className="font-display text-3xl">{tier.price}</span>
                {tier.period ? " " : null}
                {tier.period ? (
                  <span className="ms-1 text-muted-foreground">
                    {tier.period}
                  </span>
                ) : null}
              </p>
              {/* A long label wraps inside the button rather than spilling out of its column. */}
              <Button
                asChild
                size="lg"
                variant={tier.highlighted ? "default" : "outline"}
                className="h-auto min-h-12 w-full whitespace-normal py-3 text-center md:w-auto md:max-w-full lg:max-w-full"
              >
                <Link href={tier.cta.href}>
                  {tier.cta.label}
                  <ArrowRightIcon
                    aria-hidden="true"
                    className="rtl:-scale-x-100"
                  />
                </Link>
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {note ? (
        <p className="max-w-prose text-muted-foreground text-sm">{note}</p>
      ) : null}
    </section>
  );
}

export { Pricing };
