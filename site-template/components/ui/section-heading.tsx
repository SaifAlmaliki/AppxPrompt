import type * as React from "react";

import { cn } from "@/lib/utils";

function SectionHeading({
  eyebrow,
  title,
  lede,
  level = 2,
  align = "start",
  className,
}: {
  eyebrow?: React.ReactNode;
  title: React.ReactNode;
  lede?: React.ReactNode;
  level?: 1 | 2 | 3;
  align?: "start" | "center";
  className?: string;
}) {
  const Heading = `h${level}` as const;
  return (
    <div
      data-slot="section-heading"
      className={cn(
        "flex min-w-0 max-w-3xl flex-col gap-4",
        align === "center" ? "mx-auto items-center text-center" : "text-start",
        className,
      )}
    >
      {eyebrow ? (
        <p className="eyebrow font-medium text-muted-foreground">{eyebrow}</p>
      ) : null}
      <Heading className="min-w-0 text-title">{title}</Heading>
      {lede ? (
        <p className="max-w-prose text-lg text-muted-foreground">{lede}</p>
      ) : null}
    </div>
  );
}

export { SectionHeading };
