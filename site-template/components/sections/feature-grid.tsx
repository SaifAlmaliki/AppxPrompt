import type { LucideIcon } from "lucide-react";

import { Card, CardTitle } from "@/components/ui/card";
import { SectionHeading } from "@/components/ui/section-heading";
import { cn, type StampProps, stampProps } from "@/lib/utils";

import type { HeadingLevel } from "./types";

export type FeatureGridProps = {
  id?: string;
  eyebrow?: string;
  title: string;
  lede?: string;
  items: { title: string; text: string; icon?: LucideIcon }[];
  variant?: "cards" | "list" | "numbered";
  headingLevel?: HeadingLevel;
};

function ItemIcon({ icon: Icon }: { icon?: LucideIcon }) {
  if (!Icon) return null;
  return (
    <span className="inline-flex size-11 shrink-0 items-center justify-center rounded-md border border-border text-foreground">
      <Icon aria-hidden="true" className="size-5" strokeWidth={1.5} />
    </span>
  );
}

/**
 * What a business offers or why to choose it, in one of three layouts. "list", the default, puts the heading in a side
 * rail beside ruled rows; "cards" leads with one wide card and sets the rest two to a row; "numbered" counts the items
 * off in two columns under a heavy rule each. List is the default because a row of icon cards is what every template
 * site shows first.
 */
function FeatureGrid({
  id,
  eyebrow,
  title,
  lede,
  items,
  variant = "list",
  headingLevel = 2,
  ...rest
}: FeatureGridProps & StampProps) {
  const stamp = stampProps(rest);
  const itemLevel = headingLevel === 2 ? 3 : 4;
  const ItemHeading = itemLevel === 3 ? "h3" : "h4";
  const heading = (
    <SectionHeading
      eyebrow={eyebrow}
      title={title}
      lede={lede}
      level={headingLevel}
    />
  );

  if (variant === "list")
    return (
      <section
        {...stamp}
        id={id}
        data-variant="list"
        className="container grid gap-10 py-16 md:grid-cols-12 md:gap-8 md:py-24"
      >
        <div className="min-w-0 md:col-span-4 md:self-start lg:sticky lg:top-10">
          {heading}
        </div>
        <ul className="min-w-0 border-border border-t md:col-span-8">
          {items.map((item) => (
            <li
              key={item.title}
              className="flex min-w-0 gap-5 border-border border-b py-6 md:py-8"
            >
              <ItemIcon icon={item.icon} />
              <div className="grid min-w-0 flex-1 gap-2 lg:grid-cols-5 lg:gap-8">
                <ItemHeading className="min-w-0 text-lg leading-snug lg:col-span-2">
                  {item.title}
                </ItemHeading>
                <p className="min-w-0 text-muted-foreground lg:col-span-3">
                  {item.text}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </section>
    );

  if (variant === "numbered")
    return (
      <section
        {...stamp}
        id={id}
        data-variant="numbered"
        className="container flex flex-col gap-12 py-16 md:gap-16 md:py-24"
      >
        {heading}
        <ol className="grid gap-x-12 gap-y-10 md:grid-cols-2 md:gap-y-14">
          {items.map((item, index) => (
            <li
              key={item.title}
              className="flex min-w-0 gap-6 border-foreground border-t-2 pt-6"
            >
              {/* A set width, so every title starts on one line whatever the display face's digits measure. */}
              <span
                aria-hidden="true"
                className="min-w-[1.5em] shrink-0 font-display text-3xl text-muted-foreground tabular-nums"
              >
                {String(index + 1).padStart(2, "0")}
              </span>
              <div className="flex min-w-0 flex-col gap-2">
                <ItemHeading className="min-w-0 text-xl">
                  {item.title}
                </ItemHeading>
                <p className="text-muted-foreground">{item.text}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>
    );

  // The first card runs the full width; an item left alone on the last row does too.
  const wide = (index: number) =>
    index === 0 || (items.length % 2 === 0 && index === items.length - 1);
  return (
    <section
      {...stamp}
      id={id}
      data-variant="cards"
      className="container flex flex-col gap-10 py-16 md:gap-14 md:py-24"
    >
      {heading}
      <ul className="grid gap-4 md:grid-cols-2 md:gap-6">
        {items.map((item, index) => (
          <li
            key={item.title}
            className={cn("flex min-w-0", wide(index) && "md:col-span-2")}
          >
            <Card
              className={cn(
                "min-w-0 flex-1 gap-4 px-6",
                wide(index) &&
                  "md:grid md:grid-cols-12 md:items-start md:gap-x-8 md:px-10 md:py-10",
              )}
            >
              <div
                className={cn(
                  "flex min-w-0 flex-col items-start gap-4",
                  wide(index) && "md:col-span-5",
                )}
              >
                <ItemIcon icon={item.icon} />
                <CardTitle
                  level={itemLevel}
                  className={cn(index === 0 && "md:text-xl")}
                >
                  {item.title}
                </CardTitle>
              </div>
              <p
                className={cn(
                  "min-w-0 text-muted-foreground",
                  wide(index) && "md:col-span-7",
                  index === 0 && "md:text-lg",
                )}
              >
                {item.text}
              </p>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  );
}

export { FeatureGrid };
