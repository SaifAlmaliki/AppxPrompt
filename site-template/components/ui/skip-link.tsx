import type * as React from "react";

import { cn, type StampProps, stampProps } from "@/lib/utils";

/** The page's first focusable element: hidden until a keyboard user reaches it, then shown above everything. */
function SkipLink({
  href,
  children,
  className,
  ...rest
}: StampProps & {
  href: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <a
      {...stampProps(rest)}
      href={href}
      className={cn(
        "sr-only rounded-md bg-primary px-5 font-medium text-primary-foreground outline-hidden focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        className,
      )}
    >
      {children}
    </a>
  );
}

export { SkipLink };
