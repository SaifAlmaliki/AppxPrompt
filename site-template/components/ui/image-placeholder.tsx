import { ImageIcon } from "lucide-react";

import { cn, type StampProps, stampProps } from "@/lib/utils";

const RATIOS = {
  "16/9": "aspect-16/9",
  "4/3": "aspect-4/3",
  "1/1": "aspect-square",
  "3/4": "aspect-3/4",
} as const;

/** Stands in for a photo a section doesn't have yet. It's decoration, so it's hidden from assistive tech. */
function ImagePlaceholder({
  ratio,
  label,
  className,
  ...rest
}: StampProps & {
  ratio: keyof typeof RATIOS;
  label?: string;
  className?: string;
}) {
  return (
    <div
      {...stampProps(rest)}
      aria-hidden="true"
      data-slot="image-placeholder"
      className={cn(
        "relative flex w-full items-center justify-center overflow-hidden rounded-lg border border-border bg-surface-muted text-muted-foreground",
        RATIOS[ratio],
        className,
      )}
    >
      <ImageIcon className="size-8 opacity-60" strokeWidth={1.25} />
      {label ? (
        <span className="eyebrow absolute start-4 bottom-4 max-w-[80%] truncate">
          {label}
        </span>
      ) : null}
    </div>
  );
}

export { ImagePlaceholder };
