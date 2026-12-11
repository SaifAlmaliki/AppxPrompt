import { ArrowRightIcon } from "lucide-react";
import Link from "next/link";

import { SectionHeading } from "@/components/ui/section-heading";
import { cn, type StampProps, stampProps } from "@/lib/utils";

import type { HeadingLevel } from "./types";

export type ServiceListProps = {
  id?: string;
  eyebrow?: string;
  title: string;
  lede?: string;
  services: {
    name: string;
    description: string;
    price?: string;
    duration?: string;
    href?: string;
  }[];
  headingLevel?: HeadingLevel;
};

/**
 * A price list: one ruled row per service, its name, what it is, then its length and price at the end of the line,
 * from lg; at md the name and price share a line with what it is beneath. A service with a page links its whole row there.
 */
function ServiceList({
  id,
  eyebrow,
  title,
  lede,
  services,
  headingLevel = 2,
  ...rest
}: ServiceListProps & StampProps) {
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
      <ul className="border-border border-t">
        {services.map((service) => (
          <li
            key={service.name}
            className="relative grid min-w-0 gap-2 border-border border-b py-6 md:grid-cols-12 md:gap-8 md:py-8"
          >
            <ItemHeading className="min-w-0 font-display text-xl md:col-span-8 lg:col-span-4">
              {service.href ? (
                <Link
                  href={service.href}
                  className="group inline-flex min-h-11 items-center gap-2 rounded-sm outline-hidden after:absolute after:inset-0 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                >
                  <span className="underline-offset-4 group-hover:underline">
                    {service.name}
                  </span>
                  <ArrowRightIcon
                    aria-hidden="true"
                    className="size-5 shrink-0 text-muted-foreground rtl:-scale-x-100"
                  />
                </Link>
              ) : (
                service.name
              )}
            </ItemHeading>
            <p className="min-w-0 text-muted-foreground md:order-last md:col-span-12 lg:order-none lg:col-span-5">
              {service.description}
            </p>
            {service.price || service.duration ? (
              <p className="min-w-0 md:col-span-4 md:text-end lg:col-span-3">
                {service.price ? (
                  <span className="font-display text-xl">{service.price}</span>
                ) : null}
                {service.price && service.duration ? " " : null}
                {service.duration ? (
                  <span
                    className={cn(
                      "text-muted-foreground text-sm",
                      service.price && "ms-2",
                    )}
                  >
                    {service.duration}
                  </span>
                ) : null}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

export { ServiceList };
