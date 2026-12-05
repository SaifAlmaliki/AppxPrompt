import type * as React from "react";

import { cn } from "@/lib/utils";

function Textarea({
  className,
  dir = "auto",
  rows = 4,
  ...props
}: React.ComponentProps<"textarea">) {
  return (
    <textarea
      dir={dir}
      rows={rows}
      data-slot="textarea"
      className={cn(
        "dark:scheme-dark flex min-h-11 w-full min-w-0 resize-y rounded-md border border-input bg-surface px-3 py-2 text-base text-foreground outline-hidden transition-[color,box-shadow] placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
