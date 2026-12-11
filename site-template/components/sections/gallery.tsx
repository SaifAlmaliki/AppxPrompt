import Image from "next/image";

import { ImagePlaceholder } from "@/components/ui/image-placeholder";
import { SectionHeading } from "@/components/ui/section-heading";
import { cn, type StampProps, stampProps } from "@/lib/utils";

import type { HeadingLevel, SectionImage } from "./types";

export type GalleryProps = {
  id?: string;
  title: string;
  images: SectionImage[];
  placeholders?: string[];
  variant?: "grid" | "masonry";
  headingLevel?: HeadingLevel;
};

/** Masonry placeholders take turns at these shapes, so the columns still look like mixed photos. */
const MASONRY_RATIOS = ["3/4", "4/3", "1/1"] as const;

/**
 * Photos of the place or the work. "grid" crops them to squares, the first twice the size when there are five or more
 * (fewer would leave holes beside it); "masonry" flows them through CSS columns, each at its own shape. Placeholders,
 * labelled blocks for photos still to come, follow the photos and are hidden from assistive tech.
 */
function Gallery({
  id,
  title,
  images,
  placeholders = [],
  variant = "grid",
  headingLevel = 2,
  ...rest
}: GalleryProps & StampProps) {
  const stamp = stampProps(rest);
  if (variant === "masonry")
    return (
      <section
        {...stamp}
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
          {placeholders.map((label, index) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: the labels may repeat, and the list never reorders
              key={`${index}-${label}`}
              aria-hidden="true"
              className="mb-4 break-inside-avoid md:mb-6"
            >
              <ImagePlaceholder
                ratio={MASONRY_RATIOS[index % MASONRY_RATIOS.length]}
                label={label}
              />
            </li>
          ))}
        </ul>
      </section>
    );

  const large = (index: number) =>
    index === 0 && images.length + placeholders.length >= 5;

  return (
    <section
      {...stamp}
      id={id}
      data-variant="grid"
      className="container flex flex-col gap-10 py-16 md:gap-14 md:py-24"
    >
      <SectionHeading title={title} level={headingLevel} />
      <ul className="grid grid-flow-dense grid-cols-2 gap-4 md:grid-cols-4 md:gap-6">
        {images.map((image, index) => (
          <li
            key={image.src}
            className={cn("min-w-0", large(index) && "col-span-2 row-span-2")}
          >
            <Image
              src={image.src}
              alt={image.alt}
              width={image.width}
              height={image.height}
              sizes={
                large(index)
                  ? "(min-width: 72rem) 34rem, (min-width: 48rem) 50vw, 100vw"
                  : "(min-width: 72rem) 17rem, (min-width: 48rem) 25vw, 50vw"
              }
              className="aspect-square h-full w-full rounded-lg object-cover"
            />
          </li>
        ))}
        {placeholders.map((label, index) => (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: the labels may repeat, and the list never reorders
            key={`${index}-${label}`}
            aria-hidden="true"
            className={cn(
              "min-w-0",
              large(images.length + index) && "col-span-2 row-span-2",
            )}
          >
            <ImagePlaceholder ratio="1/1" label={label} className="h-full" />
          </li>
        ))}
      </ul>
    </section>
  );
}

export { Gallery };
