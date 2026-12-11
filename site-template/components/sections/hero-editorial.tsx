import { ArrowRightIcon } from "lucide-react";
import Image from "next/image";
import Link from "next/link";

import { ImagePlaceholder } from "@/components/ui/image-placeholder";
import { cn, type StampProps, stampProps } from "@/lib/utils";

import type { NavLink, SectionImage } from "./types";

export type HeroEditorialProps = {
  eyebrow?: string;
  title: string;
  lede: string;
  primary?: NavLink;
  image?: SectionImage;
  caption?: string;
};

/**
 * A magazine opening: a heavy rule, the eyebrow in a narrow rail beside a large headline, the lede indented under it,
 * then a wide photo with its caption.
 */
function HeroEditorial({
  eyebrow,
  title,
  lede,
  primary,
  image,
  caption,
  ...rest
}: HeroEditorialProps & StampProps) {
  return (
    <section
      {...stampProps(rest)}
      className="container py-10 md:py-16 lg:py-20"
    >
      <div className="grid gap-6 border-foreground border-t-2 pt-6 md:grid-cols-12 md:gap-x-8 md:gap-y-10 md:pt-8">
        {eyebrow ? (
          <p className="eyebrow min-w-0 font-medium md:col-span-3">{eyebrow}</p>
        ) : null}
        <h1
          className={cn(
            "min-w-0 text-display md:col-span-9",
            !eyebrow && "md:col-start-4",
          )}
        >
          {title}
        </h1>
        <div className="flex min-w-0 flex-col items-start gap-6 md:col-span-7 md:col-start-4 lg:col-span-6 lg:col-start-4">
          <p className="text-lg text-muted-foreground">{lede}</p>
          {primary ? (
            <Link
              href={primary.href}
              className="inline-flex min-h-11 items-center gap-2 rounded-sm font-medium text-foreground underline decoration-2 decoration-accent underline-offset-8 outline-hidden transition-[text-decoration-color,text-underline-offset] hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              {primary.label}
              <ArrowRightIcon
                aria-hidden="true"
                className="size-5 shrink-0 rtl:-scale-x-100"
              />
            </Link>
          ) : null}
        </div>
      </div>
      <figure className="mt-10 md:mt-16">
        {image ? (
          <Image
            src={image.src}
            alt={image.alt}
            width={image.width}
            height={image.height}
            sizes="(min-width: 72rem) 68rem, 100vw"
            loading="eager"
            fetchPriority="high"
            className="aspect-4/3 h-auto w-full rounded-lg object-cover md:aspect-16/9"
          />
        ) : (
          <ImagePlaceholder ratio="4/3" className="md:aspect-16/9" />
        )}
        {caption ? (
          <figcaption className="mt-3 text-muted-foreground text-sm md:ps-[25%]">
            {caption}
          </figcaption>
        ) : null}
      </figure>
    </section>
  );
}

export { HeroEditorial };
