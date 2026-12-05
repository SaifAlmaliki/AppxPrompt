"use client";

import {
  CircleAlertIcon,
  CircleCheckIcon,
  LoaderCircleIcon,
} from "lucide-react";
import type * as React from "react";
import { useRef, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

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

type SubmitState = "idle" | "sending" | "sent" | "failed";

/**
 * Runs `send` once at a time and tracks how it went. Resolves to whether it succeeded; a second call while one is
 * pending is ignored.
 */
function useSubmission<T>(send: (value: T) => Promise<void>) {
  const [state, setState] = useState<SubmitState>("idle");
  const pending = useRef(false);
  const submit = async (value: T): Promise<boolean> => {
    if (pending.current) return false;
    pending.current = true;
    setState("sending");
    try {
      await send(value);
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
 * The form's submit button. While sending it stays focusable but aria-disabled (a disabled button would drop the
 * keyboard focus), and swaps to the pending label; both labels share one grid cell so the button never changes width.
 */
function SubmitButton({
  state,
  label,
  pendingLabel,
  className,
}: {
  state: SubmitState;
  label: string;
  pendingLabel: string;
  className?: string;
}) {
  const pending = state === "sending";
  return (
    <Button
      type="submit"
      size="lg"
      aria-disabled={pending || undefined}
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
}: {
  state: SubmitState;
  messages: { sending: string; sent: string; failed: string };
  /** More about a success, such as what was booked. */
  children?: React.ReactNode;
}) {
  return (
    <div data-slot="form-status" role="status" className="min-h-11">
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
  FormStatus,
  pageLocale,
  SubmitButton,
  type SubmitState,
  useMounted,
  useSubmission,
};
