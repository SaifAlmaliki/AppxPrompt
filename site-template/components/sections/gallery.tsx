import Image from "next/image";

import { SectionHeading } from "@/components/ui/section-heading";
import { cn } from "@/lib/utils";

import type { HeadingLevel, SectionImage } from "./types";

export type GalleryProps = {
  id?: string;
  title: string;
  images: SectionImage[];
  variant?: "grid" | "masonry";
  headingLevel?: HeadingLevel;
};

/**
 * Photos of the place or the work. "grid" crops them to squares, the first twice the size when there are five or more
 * (fewer would leave holes beside it); "masonry" flows them through CSS columns, each at its own shape.
 */
function Gallery({
  id,
  title,
  images,
  variant = "grid",
  headingLevel = 2,
}: GalleryProps) {
  if (variant === "masonry")
    return (
      <section
        id={id}
        data-variant="masonry"
        className="container flex flex-col gap-10 py-16 md:gap-14 md:py-24"
      >
        <SectionHeading title={title} level={headingLevel} />
        <ul className="columns-2 gap-4 md:columns-3 md:gap-6">
          {images.map((image) => (
            <li key={image.src} className="mb-4 break-inside-avoid md:mb-6">
              <Image
                src={image.src}
                alt={image.alt}
                width={image.width}
                height={image.height}
                sizes="(min-width: 72rem) 22rem, (min-width: 48rem) 31vw, 48vw"
                className="h-auto w-full rounded-lg"
              />
            </li>
          ))}
        </ul>
      </section>
    );

  return (
    <section
      id={id}
      data-variant="grid"
      className="container flex flex-col gap-10 py-16 md:gap-14 md:py-24"
    >
      <SectionHeading title={title} level={headingLevel} />
      <ul className="grid grid-flow-dense grid-cols-2 gap-4 md:grid-cols-4 md:gap-6">
        {images.map((image, index) => {
          const large = index === 0 && images.length >= 5;
          return (
            <li
              key={image.src}
              className={cn("min-w-0", large && "col-span-2 row-span-2")}
            >
              <Image
                src={image.src}
                alt={image.alt}
                width={image.width}
                height={image.height}
                sizes={
                  large
                    ? "(min-width: 72rem) 34rem, (min-width: 48rem) 50vw, 100vw"
                    : "(min-width: 72rem) 17rem, (min-width: 48rem) 25vw, 50vw"
                }
                className="aspect-square h-full w-full rounded-lg object-cover"
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export { Gallery };
