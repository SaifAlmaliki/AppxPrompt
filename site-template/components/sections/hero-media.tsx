import { ArrowRightIcon } from "lucide-react";
import Image from "next/image";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { ImagePlaceholder } from "@/components/ui/image-placeholder";
import { type StampProps, stampProps } from "@/lib/utils";

import type { NavLink, SectionImage } from "./types";

export type HeroMediaProps = {
  title: string;
  lede: string;
  primary: NavLink;
  image?: SectionImage;
};

/**
 * A wide photo with the copy on a solid panel cut into its lower start corner, so the text never sits on the picture.
 * Below md the panel overlaps the photo's foot.
 */
function HeroMedia({
  title,
  lede,
  primary,
  image,
  ...rest
}: HeroMediaProps & StampProps) {
  return (
    <section {...stampProps(rest)} className="container py-6 md:py-10">
      <div className="grid md:grid-cols-12 md:items-end">
        <div className="md:col-span-12 md:col-start-1 md:row-start-1">
          {image ? (
            <Image
              src={image.src}
              alt={image.alt}
              width={image.width}
              height={image.height}
              sizes="(min-width: 72rem) 68rem, 100vw"
              loading="eager"
              fetchPriority="high"
              className="aspect-4/3 h-auto w-full rounded-lg object-cover md:aspect-16/9 lg:aspect-21/9"
            />
          ) : (
            <ImagePlaceholder
              ratio="4/3"
              className="md:aspect-16/9 lg:aspect-21/9"
            />
          )}
        </div>
        <div className="relative mx-3 -mt-12 flex min-w-0 flex-col items-start gap-5 rounded-lg bg-background p-6 shadow-card md:col-span-8 md:col-start-1 md:row-start-1 md:mx-0 md:mt-0 md:rounded-none md:rounded-se-lg md:p-10 md:ps-0 md:pb-0 md:shadow-none lg:col-span-7 lg:col-start-1">
          <h1 className="min-w-0 text-display">{title}</h1>
          <p className="max-w-prose text-lg text-muted-foreground">{lede}</p>
          <Button asChild size="lg">
            <Link href={primary.href}>
              {primary.label}
              <ArrowRightIcon aria-hidden="true" className="rtl:-scale-x-100" />
            </Link>
          </Button>
        </div>
      </div>
    </section>
  );
}

export { HeroMedia };
