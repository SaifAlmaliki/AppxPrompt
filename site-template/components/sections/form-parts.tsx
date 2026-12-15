"use client";

import {
  CircleAlertIcon,
  CircleCheckIcon,
  LoaderCircleIcon,
} from "lucide-react";
import type * as React from "react";
import { useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

import { Button } from "@/components/ui/button";
import { cn, type StampProps, stampProps } from "@/lib/utils";

const noSubscription = () => () => {};

/**
 * Whether the component is running in the browser yet. The page's language, direction and today's date are only known
 * there, so whatever depends on them waits for this rather than rendering one thing on the server and another after.
 */
function useMounted(): boolean {
  return useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  );
}

/** The page's language (undefined leaves Intl to the browser's) and direction, from `<html lang dir>`. */
function pageLocale(): { lang: string | undefined; dir: "ltr" | "rtl" } {
  const html = document.documentElement;
  return {
    lang: html.lang || undefined,
    dir: html.dir === "rtl" ? "rtl" : "ltr",
  };
}

type FieldProblem = "required" | "invalidEmail";
/** Each field's problem: one of FieldProblem, or a form's own (P), such as a booking's taken time. */
type FieldProblems<F extends string, P extends string = FieldProblem> = Partial<
  Record<F, P>
>;

/**
 * What's wrong with the form's text fields called `names`: a required one left empty (spaces alone count as empty),
 * or an email field that doesn't hold an address. `validity` still works under noValidate, which only stops the
 * browser's own messages.
 */
function textFieldProblems<F extends string>(
  form: HTMLFormElement,
  names: readonly F[],
): FieldProblems<F> {
  const problems: FieldProblems<F> = {};
  for (const name of names) {
    const field = form.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `[name="${name}"]`,
    );
    if (!field) continue;
    if (field.required && !field.value.trim()) problems[name] = "required";
    else if (
      field instanceof HTMLInputElement &&
      field.type === "email" &&
      field.validity.typeMismatch
    )
      problems[name] = "invalidEmail";
  }
  return problems;
}

type ShowOptions<F extends string> = {
  /**
   * The element to focus for a field: undefined for the first control with its name, null when there's nothing to
   * focus (a group with no choices left).
   */
  target?: (name: F) => HTMLElement | null | undefined;
  /** Where focus goes instead when a field has nothing to focus, such as the day picker for a day with no times. */
  fallback?: (name: F) => HTMLElement | null | undefined;
};

/**
 * A form's problems by field. Errors carry no live role: moving focus to the first problem reads its label, its invalid
 * state and its error once, where an alert per field would talk over each other. The one exception is `announced`,
 * the first problem when focus can't move to it (it already has focus, as after Enter in the field, or it has nothing
 * to focus); that field's error renders as an alert, freshly inserted so it's read every time.
 */
function useFieldProblems<F extends string, P extends string = FieldProblem>() {
  const [problems, setProblems] = useState<FieldProblems<F, P>>({});
  const [announced, setAnnounced] = useState<F>();
  const clear = (name: F) =>
    setProblems((current) => {
      if (!current[name]) return current;
      const next = { ...current };
      delete next[name];
      return next;
    });

  /** Shows `found` and takes the visitor to the first problem in `order`. Returns whether there was one. */
  const showProblems = (
    form: HTMLFormElement,
    found: FieldProblems<F, P>,
    order: readonly F[],
    { target, fallback }: ShowOptions<F> = {},
  ): boolean => {
    const first = order.find((name) => found[name]);
    if (first === undefined) {
      setProblems({});
      setAnnounced(undefined);
      return false;
    }
    const own = target?.(first);
    const element =
      own === undefined
        ? form.querySelector<HTMLElement>(`[name="${first}"]`)
        : own;
    const speak = !element || element === document.activeElement;
    // Take the error away first so the alert is a new node, which screen readers read again.
    if (speak) flushSync(() => setProblems({}));
    // Rendered before focus moves, so the focused control's description already holds its error.
    flushSync(() => {
      setProblems(found);
      setAnnounced(speak ? first : undefined);
    });
    const destination = element ?? fallback?.(first);
    if (destination && destination !== document.activeElement)
      destination.focus();
    return true;
  };

  return { problems, announced, clear, showProblems };
}

/** The message for a problem, in the site's words. */
function problemMessage<P extends string = FieldProblem>(
  problem: P | undefined,
  labels: Record<P, string>,
): string | undefined {
  return problem ? labels[problem] : undefined;
}

type SubmitState = "idle" | "sending" | "sent" | "failed";

/**
 * Runs `send` once at a time and tracks how it went. Resolves to whether it succeeded, or to "taken" when `send`
 * resolves "taken" (what was asked for has gone, which the form shows at its field, so the status goes back to
 * idle); a second call while one is pending is ignored.
 */
function useSubmission<T>(send: (value: T) => Promise<unknown>) {
  const [state, setState] = useState<SubmitState>("idle");
  const pending = useRef(false);
  const submit = async (value: T): Promise<boolean | "taken"> => {
    if (pending.current) return false;
    pending.current = true;
    setState("sending");
    try {
      if ((await send(value)) === "taken") {
        setState("idle");
        return "taken";
      }
      setState("sent");
      return true;
    } catch {
      setState("failed");
      return false;
    } finally {
      pending.current = false;
    }
  };
  return { state, submit, reset: () => setState("idle") };
}

/**
 * The form's submit button. Until the page hydrates it is disabled outright, since the form can't be checked or sent
 * yet and a disabled default button also stops Enter submitting it natively. While sending it stays focusable but
 * aria-disabled (a disabled button would drop the keyboard focus), and swaps to the pending label; both labels share
 * one grid cell so the button never changes width.
 */
function SubmitButton({
  state,
  ready,
  label,
  pendingLabel,
  className,
  ...rest
}: StampProps & {
  state: SubmitState;
  /** Whether the page has hydrated, so the form's own submit handler is in place. */
  ready: boolean;
  label: string;
  pendingLabel: string;
  className?: string;
}) {
  const pending = state === "sending";
  return (
    <Button
      {...stampProps(rest)}
      type="submit"
      size="lg"
      disabled={!ready || undefined}
      aria-disabled={pending || !ready || undefined}
      className={cn("w-full sm:w-auto", className)}
    >
      <span className="grid">
        <span className={cn("[grid-area:1/1]", pending && "invisible")}>
          {label}
        </span>
        <span
          className={cn(
            "inline-flex items-center justify-center gap-2 [grid-area:1/1]",
            !pending && "invisible",
          )}
        >
          <LoaderCircleIcon
            aria-hidden="true"
            className="size-5 motion-safe:animate-spin"
          />
          {pendingLabel}
        </span>
      </span>
    </Button>
  );
}

/**
 * The polite live region a form reports into. It's rendered from the start (a region added along with its message
 * often isn't read) and keeps a line's height, so the result doesn't push the page about.
 */
function FormStatus({
  state,
  messages,
  children,
  ...rest
}: StampProps & {
  state: SubmitState;
  messages: { sending: string; sent: string; failed: string };
  /** More about a success, such as what was booked. */
  children?: React.ReactNode;
}) {
  return (
    <div
      {...stampProps(rest)}
      data-slot="form-status"
      role="status"
      className="min-h-11"
    >
      {state === "sending" ? (
        <p className="sr-only">{messages.sending}</p>
      ) : state === "sent" ? (
        <div className="flex items-start gap-3 rounded-md border border-border bg-surface-muted p-4">
          <CircleCheckIcon
            aria-hidden="true"
            className="mt-0.5 size-5 shrink-0 text-success"
          />
          <div className="flex min-w-0 flex-col gap-1">
            <p className="font-medium">{messages.sent}</p>
            {children}
          </div>
        </div>
      ) : state === "failed" ? (
        <div className="flex items-start gap-3 rounded-md border border-danger p-4">
          <CircleAlertIcon
            aria-hidden="true"
            className="mt-0.5 size-5 shrink-0 text-danger"
          />
          <p className="min-w-0 font-medium">{messages.failed}</p>
        </div>
      ) : null}
    </div>
  );
}

export {
  type FieldProblem,
  type FieldProblems,
  FormStatus,
  pageLocale,
  problemMessage,
  SubmitButton,
  type SubmitState,
  textFieldProblems,
  useFieldProblems,
  useMounted,
  useSubmission,
};
