import { cn } from "@/lib/utils";

function Separator({
  className,
  orientation = "horizontal",
  decorative = true,
}: {
  className?: string;
  orientation?: "horizontal" | "vertical";
  /** A decorative rule is hidden from assistive tech; a real one is announced as a separator. */
  decorative?: boolean;
}) {
  const classes = cn(
    "shrink-0 border-0 bg-border",
    orientation === "horizontal" ? "h-px w-full" : "h-full w-px",
    className,
  );
  if (decorative)
    return (
      <div
        data-slot="separator"
        data-orientation={orientation}
        role="none"
        className={classes}
      />
    );
  return (
    <hr
      data-slot="separator"
      data-orientation={orientation}
      aria-orientation={orientation}
      className={classes}
    />
  );
}

export { Separator };
