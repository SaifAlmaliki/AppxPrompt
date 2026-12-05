"use client";

import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
} from "lucide-react";
import * as React from "react";
import {
  type ChevronProps,
  type DayButtonProps,
  DayPicker,
  getDefaultClassNames,
  type RootProps,
} from "react-day-picker";

import { cn } from "@/lib/utils";

import { buttonVariants } from "./button";

const CHEVRONS = {
  left: ChevronLeftIcon,
  right: ChevronRightIcon,
  up: ChevronUpIcon,
  down: ChevronDownIcon,
} as const;

// DayPicker flips its arrow keys from `dir`, so the calendar always takes one. Its default nav still draws
// previous ← and next → in either direction (only navLayout="around" flips them), so those get mirrored here.
function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  captionLayout = "label",
  components,
  dir,
  navLayout,
  ...props
}: React.ComponentProps<typeof DayPicker> & {
  dir: "ltr" | "rtl";
}) {
  const defaults = getDefaultClassNames();
  const navButton = cn(
    buttonVariants({ variant: "ghost", size: "icon" }),
    "select-none aria-disabled:opacity-50",
    dir === "rtl" && navLayout !== "around" && "[&>svg]:-scale-x-100",
  );

  return (
    <DayPicker
      dir={dir}
      navLayout={navLayout}
      showOutsideDays={showOutsideDays}
      captionLayout={captionLayout}
      className={cn(
        "group/calendar w-fit max-w-full p-1 [--cell-size:--spacing(11)]",
        className,
      )}
      classNames={{
        root: cn("w-fit", defaults.root),
        months: cn("relative flex flex-col gap-6 md:flex-row", defaults.months),
        month: cn("flex w-full flex-col gap-4", defaults.month),
        nav: cn(
          "absolute inset-x-0 top-0 flex w-full items-center justify-between gap-1",
          defaults.nav,
        ),
        button_previous: cn(navButton, defaults.button_previous),
        button_next: cn(navButton, defaults.button_next),
        month_caption: cn(
          "flex h-(--cell-size) w-full items-center justify-center px-(--cell-size)",
          defaults.month_caption,
        ),
        dropdowns: cn(
          "flex h-(--cell-size) w-full items-center justify-center gap-2 font-medium text-base",
          defaults.dropdowns,
        ),
        dropdown_root: cn(
          "relative rounded-md border border-input has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-offset-2 has-focus-visible:ring-offset-background",
          defaults.dropdown_root,
        ),
        dropdown: cn(
          "absolute inset-0 bg-surface opacity-0",
          defaults.dropdown,
        ),
        caption_label: cn(
          "select-none font-medium",
          captionLayout === "label"
            ? "text-base"
            : "flex h-11 items-center gap-1 rounded-md ps-3 pe-2 text-base [&>svg]:size-4 [&>svg]:text-muted-foreground",
          defaults.caption_label,
        ),
        month_grid: cn("w-full border-collapse", defaults.month_grid),
        weekdays: cn("flex", defaults.weekdays),
        weekday: cn(
          "w-(--cell-size) select-none font-normal text-muted-foreground text-sm",
          defaults.weekday,
        ),
        week: cn("mt-1 flex w-full", defaults.week),
        week_number_header: cn(
          "w-(--cell-size) select-none",
          defaults.week_number_header,
        ),
        week_number: cn(
          "select-none text-muted-foreground text-sm",
          defaults.week_number,
        ),
        day: cn(
          "group/day relative size-(--cell-size) select-none p-0 text-center",
          defaults.day,
        ),
        range_start: cn("rounded-s-md bg-surface-muted", defaults.range_start),
        range_middle: cn("rounded-none", defaults.range_middle),
        range_end: cn("rounded-e-md bg-surface-muted", defaults.range_end),
        today: defaults.today,
        outside: cn("text-muted-foreground", defaults.outside),
        disabled: cn("text-muted-foreground opacity-50", defaults.disabled),
        hidden: cn("invisible", defaults.hidden),
        ...classNames,
      }}
      components={{
        Root: CalendarRoot,
        Chevron: CalendarChevron,
        DayButton: CalendarDayButton,
        ...components,
      }}
      {...props}
    />
  );
}

function CalendarRoot({ rootRef, ...props }: RootProps) {
  return <div data-slot="calendar" ref={rootRef} {...props} />;
}

function CalendarChevron({ className, orientation = "left" }: ChevronProps) {
  const Icon = CHEVRONS[orientation];
  return <Icon aria-hidden="true" className={cn("size-5", className)} />;
}

function CalendarDayButton({
  className,
  day,
  modifiers,
  ...props
}: DayButtonProps) {
  const defaults = getDefaultClassNames();
  const ref = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    if (modifiers.focused) ref.current?.focus();
  }, [modifiers.focused]);

  const single =
    modifiers.selected &&
    !modifiers.range_start &&
    !modifiers.range_end &&
    !modifiers.range_middle;

  return (
    <button
      ref={ref}
      type="button"
      data-day={day.isoDate}
      data-selected-single={single || undefined}
      data-range-start={modifiers.range_start || undefined}
      data-range-end={modifiers.range_end || undefined}
      data-range-middle={modifiers.range_middle || undefined}
      className={cn(
        buttonVariants({ variant: "ghost", size: "icon" }),
        "size-(--cell-size) font-normal tabular-nums leading-normal",
        modifiers.today &&
          "font-bold underline decoration-2 decoration-accent underline-offset-4",
        "data-[range-middle=true]:rounded-none data-[range-end=true]:bg-primary data-[range-middle=true]:bg-surface-muted data-[range-start=true]:bg-primary data-[selected-single=true]:bg-primary data-[range-end=true]:text-primary-foreground data-[range-start=true]:text-primary-foreground data-[selected-single=true]:text-primary-foreground data-[range-end=true]:active:bg-primary/80 data-[range-middle=true]:active:bg-border data-[range-start=true]:active:bg-primary/80 data-[selected-single=true]:active:bg-primary/80 data-[range-end=true]:hover:bg-primary/90 data-[range-middle=true]:hover:bg-border/60 data-[range-start=true]:hover:bg-primary/90 data-[selected-single=true]:hover:bg-primary/90",
        "focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        defaults.day_button,
        className,
      )}
      {...props}
    />
  );
}

export { Calendar, CalendarDayButton };
