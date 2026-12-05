import type * as React from "react";

import { cn } from "@/lib/utils";

// Fixed Latin values read left to right even on an Arabic page; free text follows what's typed.
const LTR_TYPES = new Set(["email", "tel", "url", "password", "number"]);

function Input({
  className,
  type,
  dir,
  ...props
}: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      dir={dir ?? (type && LTR_TYPES.has(type) ? "ltr" : "auto")}
      data-slot="input"
      className={cn(
        "dark:scheme-dark flex min-h-11 w-full min-w-0 rounded-md border border-input bg-surface px-3 py-2 text-base text-foreground outline-hidden transition-[color,box-shadow] file:me-3 file:border-0 file:bg-transparent file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
