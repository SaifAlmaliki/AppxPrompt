import { SectionHeading } from "@/components/ui/section-heading";
import { type StampProps, stampProps } from "@/lib/utils";

import type { HeadingLevel } from "./types";

export type TestimonialsProps = {
  id?: string;
  title: string;
  items: { quote: string; name: string; detail?: string }[];
  variant?: "feature" | "grid";
  headingLevel?: HeadingLevel;
};

type Item = TestimonialsProps["items"][number];

function Caption({ item }: { item: Item }) {
  return (
    <figcaption className="flex min-w-0 flex-col">
      <span className="font-medium text-foreground">{item.name}</span>
      {item.detail ? (
        <span className="text-muted-foreground text-sm">{item.detail}</span>
      ) : null}
    </figcaption>
  );
}

/**
 * What clients say. "feature" sets the first quote large beside the heading (under it below lg), the rest smaller
 * under a rule; "grid"
 * flows every quote through columns at its own height, so no two rows line up.
 */
function Testimonials({
  id,
  title,
  items,
  variant = "feature",
  headingLevel = 2,
  ...props
}: TestimonialsProps & StampProps) {
  const stamp = stampProps(props);
  if (variant === "grid")
    return (
      <section
        {...stamp}
        id={id}
        data-variant="grid"
        className="container flex flex-col gap-10 py-16 md:gap-14 md:py-24"
      >
        <SectionHeading title={title} level={headingLevel} />
        <ul className="gap-6 md:columns-2 lg:columns-3">
          {items.map((item) => (
            <li
              key={`${item.name} ${item.quote}`}
              className="mb-6 break-inside-avoid"
            >
              <figure className="flex min-w-0 flex-col gap-6 rounded-lg border border-border bg-card p-6 text-card-foreground shadow-card">
                <blockquote className="text-lg">
                  <p>{item.quote}</p>
                </blockquote>
                <Caption item={item} />
              </figure>
            </li>
          ))}
        </ul>
      </section>
    );

  const [lead, ...rest] = items;
  return (
    <section
      {...stamp}
      id={id}
      data-variant="feature"
      className="container flex flex-col gap-12 py-16 md:gap-16 md:py-24"
    >
      {/* Side by side only from lg: at md a third-width heading left the large quote 15 lines tall. */}
      <div className="grid gap-8 md:gap-10 lg:grid-cols-12 lg:gap-8">
        <SectionHeading
          title={title}
          level={headingLevel}
          className="lg:col-span-4"
        />
        {lead ? (
          <figure className="flex min-w-0 flex-col gap-8 border-foreground border-s-2 ps-6 md:ps-10 lg:col-span-8">
            <blockquote className="font-display text-2xl leading-snug md:text-3xl lg:text-4xl">
              <p>{lead.quote}</p>
            </blockquote>
            <Caption item={lead} />
          </figure>
        ) : null}
      </div>
      {rest.length > 0 ? (
        <ul className="grid gap-10 border-border border-t pt-10 md:grid-cols-2 md:gap-12 md:pt-12">
          {rest.map((item) => (
            <li key={`${item.name} ${item.quote}`} className="min-w-0">
              <figure className="flex flex-col gap-5">
                <blockquote className="text-lg">
                  <p>{item.quote}</p>
                </blockquote>
                <Caption item={item} />
              </figure>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export { Testimonials };
