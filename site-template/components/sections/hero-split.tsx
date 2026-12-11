import { ArrowRightIcon } from "lucide-react";
import Image from "next/image";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { ImagePlaceholder } from "@/components/ui/image-placeholder";
import { cn, type StampProps, stampProps } from "@/lib/utils";

import type { NavLink, SectionImage } from "./types";

export type HeroSplitProps = {
  eyebrow?: string;
  title: string;
  lede: string;
  primary: NavLink;
  secondary?: NavLink;
  image?: SectionImage;
  imageSide?: "start" | "end";
};

/**
 * Copy beside a tall photo, the photo set on a block of the accent colour. Stacks below md. Without a photo, or with the
 * data: placeholder a build leaves when one couldn't be made, a placeholder sits flush in the column with no block.
 */
function HeroSplit({
  eyebrow,
  title,
  lede,
  primary,
  secondary,
  image,
  imageSide = "end",
  ...rest
}: HeroSplitProps & StampProps) {
  const photo = image && !image.src.startsWith("data:") ? image : null;
  return (
    <section
      {...stampProps(rest)}
      className="container grid items-center gap-12 py-12 md:grid-cols-12 md:gap-10 md:py-20 lg:py-28"
    >
      <div className="flex min-w-0 flex-col items-start gap-6 md:col-span-7">
        {eyebrow ? (
          <p className="eyebrow flex items-center gap-3 font-medium text-muted-foreground">
            <span aria-hidden="true" className="h-px w-8 shrink-0 bg-accent" />
            {eyebrow}
          </p>
        ) : null}
        <h1 className="min-w-0 text-display">{title}</h1>
        <p className="max-w-prose text-lg text-muted-foreground">{lede}</p>
        <div className="flex flex-wrap items-center gap-3 pt-2">
          <Button asChild size="lg">
            <Link href={primary.href}>
              {primary.label}
              <ArrowRightIcon aria-hidden="true" className="rtl:-scale-x-100" />
            </Link>
          </Button>
          {secondary ? (
            <Button asChild size="lg" variant="outline">
              <Link href={secondary.href}>{secondary.label}</Link>
            </Button>
          ) : null}
        </div>
      </div>
      <div
        className={cn(
          "relative md:col-span-5",
          photo && "me-3 mb-3 md:me-5 md:mb-5",
          imageSide === "start" && "md:order-first",
        )}
      >
        {photo ? (
          <div
            aria-hidden="true"
            className="absolute -end-3 -bottom-3 h-2/3 w-2/3 rounded-lg bg-accent md:-end-5 md:-bottom-5"
          />
        ) : null}
        {photo ? (
          <Image
            src={photo.src}
            alt={photo.alt}
            width={photo.width}
            height={photo.height}
            // The photo's column is 5 of 12, less the accent block's offset: about 26rem in a full-width container.
            sizes="(min-width: 72rem) 26rem, (min-width: 48rem) 36vw, 100vw"
            loading="eager"
            fetchPriority="high"
            className="relative aspect-4/3 h-auto w-full rounded-lg object-cover shadow-card md:aspect-3/4"
          />
        ) : (
          <ImagePlaceholder ratio="4/3" className="relative md:aspect-3/4" />
        )}
      </div>
    </section>
  );
}

export { HeroSplit };
