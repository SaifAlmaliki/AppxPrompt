import type * as React from "react";

import { cn, type StampProps, stampProps } from "@/lib/utils";

import { Label } from "./label";

type FieldControlProps = {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
  required?: boolean;
};

/**
 * A labelled form control with an optional hint and error. The control comes from a render prop so it gets the
 * id, the description ids and the invalid and required states: `{(control) => <Input {...control} />}`.
 */
function Field({
  id,
  label,
  hint,
  error,
  required,
  announce = true,
  className,
  children,
  ...rest
}: StampProps & {
  id: string;
  label: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  required?: boolean;
  /**
   * Announce the error as an alert when it appears (default). A form that moves focus to its first error on submit
   * sets false, so several errors don't talk over each other; the focused control still reads its own.
   */
  announce?: boolean;
  className?: string;
  children: (control: FieldControlProps) => React.ReactNode;
}) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ");
  const control: FieldControlProps = { id };
  if (describedBy) control["aria-describedby"] = describedBy;
  if (error) control["aria-invalid"] = true;
  if (required) control.required = true;

  return (
    <div
      {...stampProps(rest)}
      data-slot="field"
      className={cn("flex flex-col gap-2", className)}
    >
      <Label htmlFor={id}>
        {label}
        {required ? (
          <span aria-hidden="true" className="text-danger">
            *
          </span>
        ) : null}
      </Label>
      {hint ? (
        <p id={hintId} className="text-muted-foreground text-sm">
          {hint}
        </p>
      ) : null}
      {children(control)}
      {error ? (
        <p
          id={errorId}
          role={announce ? "alert" : undefined}
          className="font-medium text-danger text-sm"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}

export { Field, type FieldControlProps };
