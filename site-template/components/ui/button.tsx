import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type * as React from "react";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md font-medium text-base outline-hidden transition-[color,background-color,border-color,box-shadow,translate] duration-(--default-transition-duration) ease-standard focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 motion-safe:active:translate-y-px [&_svg:not([class*='size-'])]:size-5 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground hover:bg-primary/90 active:bg-primary/80",
        outline:
          "border border-border bg-transparent text-foreground hover:border-foreground hover:bg-surface-muted active:bg-border/60",
        ghost: "text-foreground hover:bg-surface-muted active:bg-border/60",
        link: "text-primary underline decoration-1 underline-offset-4 hover:decoration-2 active:text-primary/80",
        destructive:
          "bg-danger text-background hover:bg-danger/90 active:bg-danger/80",
      },
      size: {
        default: "h-11 px-5 has-[>svg]:px-4",
        lg: "h-12 px-7 has-[>svg]:px-6",
        icon: "size-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

type ButtonProps = React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  };

function Button({
  className,
  variant,
  size,
  asChild = false,
  type = "button",
  ...props
}: ButtonProps) {
  const classes = cn(buttonVariants({ variant, size, className }));
  if (asChild)
    return <Slot.Root data-slot="button" className={classes} {...props} />;
  return (
    <button data-slot="button" type={type} className={classes} {...props} />
  );
}

export { Button, buttonVariants };
