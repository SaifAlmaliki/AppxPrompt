"use client";

import { addDays, format, parseISO, startOfDay } from "date-fns";
import { type FormEvent, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SectionHeading } from "@/components/ui/section-heading";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

import {
  FormStatus,
  pageLocale,
  SubmitButton,
  useMounted,
  useSubmission,
} from "./form-parts";
import type { HeadingLevel } from "./types";

export type BookingRequest = {
  serviceId: string;
  /** yyyy-MM-dd */
  date: string;
  /** HH:mm */
  time: string;
  name: string;
  email: string;
  phone?: string;
  notes?: string;
  idempotencyKey: string;
};

export type BookingWidgetProps = {
  title: string;
  services: { id: string; name: string; duration?: string; price?: string }[];
  times: string[];
  taken?: Record<string, string[]>;
  today?: string;
  maxDays?: number;
  closedWeekdays?: number[];
  onSubmit: (booking: BookingRequest) => Promise<void>;
  labels: {
    service: string;
    date: string;
    time: string;
    name: string;
    email: string;
    phone: string;
    notes: string;
    submit: string;
    submitting: string;
    success: string;
    error: string;
    taken: string;
    required: string;
    noTimes: string;
  };
  headingLevel?: HeadingLevel;
};

type RequiredField = "service" | "date" | "time" | "name" | "email";
const REQUIRED: RequiredField[] = ["service", "date", "time", "name", "email"];

type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** The first day of the week where `lang` is spoken, where the browser knows it. */
function firstWeekday(lang: string | undefined): Weekday | undefined {
  try {
    const locale = new Intl.Locale(
      lang ?? navigator.language,
    ) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const info = locale.getWeekInfo?.() ?? locale.weekInfo;
    return info ? ((info.firstDay % 7) as Weekday) : undefined;
  } catch {
    return undefined;
  }
}

/** Dates and times in the page's language, and the calendar's words from Intl so they follow it too. */
function localeFormats(lang: string | undefined) {
  const month = new Intl.DateTimeFormat(lang, {
    month: "long",
    year: "numeric",
  });
  const dayNumber = new Intl.DateTimeFormat(lang, { day: "numeric" });
  const weekdayShort = new Intl.DateTimeFormat(lang, { weekday: "narrow" });
  const weekdayLong = new Intl.DateTimeFormat(lang, { weekday: "long" });
  const fullDate = new Intl.DateTimeFormat(lang, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const clock = new Intl.DateTimeFormat(lang, {
    hour: "numeric",
    minute: "2-digit",
  });
  const relative = new Intl.RelativeTimeFormat(lang, { numeric: "auto" });
  return {
    date: (date: Date) => fullDate.format(date),
    time: (time: string) => {
      const [hours, minutes] = time.split(":").map(Number);
      return clock.format(new Date(2000, 0, 1, hours, minutes));
    },
    formatters: {
      formatCaption: (date: Date) => month.format(date),
      formatDay: (date: Date) => dayNumber.format(date),
      formatWeekdayName: (date: Date) => weekdayShort.format(date),
    },
    labels: {
      labelGrid: (date: Date) => month.format(date),
      labelNext: () => relative.format(1, "month"),
      labelPrevious: () => relative.format(-1, "month"),
      labelWeekday: (date: Date) => weekdayLong.format(date),
      labelDayButton: (date: Date, modifiers: { today?: boolean }) =>
        modifiers.today
          ? `${fullDate.format(date)}, ${relative.format(0, "day")}`
          : fullDate.format(date),
    },
  };
}

function RequiredMark({ label }: { label: string }) {
  return (
    <>
      <span aria-hidden="true" className="text-danger">
        *
      </span>
      <span className="sr-only">{label}</span>
    </>
  );
}

const LEGEND = "mb-4 flex items-center gap-2 font-display text-xl";
const GROUP_ERROR = "mt-3 font-medium text-danger text-sm";

/**
 * A booking form for one appointment: pick a service, a day on the calendar and a free time, then leave a name and
 * email. Everything is reachable from the keyboard, each missing answer is named under its field, and the result is
 * announced in a status line beside the button.
 */
function BookingWidget({
  title,
  services,
  times,
  taken = {},
  today,
  maxDays = 60,
  closedWeekdays = [],
  onSubmit,
  labels,
  headingLevel = 2,
}: BookingWidgetProps) {
  const id = useId();
  const mounted = useMounted();
  const formRef = useRef<HTMLFormElement>(null);
  const calendarRef = useRef<HTMLDivElement>(null);
  const timesRef = useRef<HTMLDivElement>(null);
  const onlyService = services.length === 1 ? services[0].id : "";
  const [serviceId, setServiceId] = useState(onlyService);
  const [date, setDate] = useState<Date>();
  const [time, setTime] = useState("");
  const [errors, setErrors] = useState<Partial<Record<RequiredField, boolean>>>(
    {},
  );
  const [booked, setBooked] = useState("");
  // One key per booking, kept across retries so the server can drop a repeat; replaced only once one goes through.
  const idempotencyKey = useRef<string | null>(null);
  const { state, submit } = useSubmission(onSubmit);

  const locale = mounted ? pageLocale() : undefined;
  const formats = localeFormats(locale?.lang);
  const first = mounted
    ? startOfDay(today ? parseISO(today) : new Date())
    : undefined;
  const last = first ? addDays(first, maxDays) : undefined;
  const isoDate = date ? format(date, "yyyy-MM-dd") : "";
  const takenTimes = new Set(isoDate ? (taken[isoDate] ?? []) : []);
  const freeTimes = times.filter((t) => !takenTimes.has(t));
  const service = services.find((s) => s.id === serviceId);
  const summary = [
    service?.name,
    date && mounted ? formats.date(date) : undefined,
    time ? (mounted ? formats.time(time) : time) : undefined,
  ].filter(Boolean);

  const clear = (field: RequiredField) =>
    setErrors((current) =>
      current[field] ? { ...current, [field]: false } : current,
    );

  const chooseDate = (next: Date) => {
    setDate(next);
    clear("date");
    if (taken[format(next, "yyyy-MM-dd")]?.includes(time)) setTime("");
  };

  const focusFirst = (field: RequiredField) => {
    if (field === "service") {
      formRef.current
        ?.querySelector<HTMLInputElement>('input[name="service"]')
        ?.focus();
    } else if (field === "date") {
      calendarRef.current
        ?.querySelector<HTMLButtonElement>(
          'button[data-day][tabindex="0"], button[data-day]:not(:disabled)',
        )
        ?.focus();
    } else if (field === "time") {
      timesRef.current
        ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
        ?.focus();
    } else {
      document.getElementById(`${id}-${field}`)?.focus();
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (state === "sending") return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const text = (name: string) => String(data.get(name) ?? "").trim();
    const values = {
      name: text("name"),
      email: text("email"),
      phone: text("phone"),
      notes: text("notes"),
    };
    const answered: Record<RequiredField, boolean> = {
      service: Boolean(service),
      date: Boolean(date),
      time: Boolean(time),
      name: Boolean(values.name),
      email: Boolean(values.email),
    };
    const missing = REQUIRED.filter((field) => !answered[field]);
    setErrors(Object.fromEntries(missing.map((field) => [field, true])));
    if (missing.length > 0 || !date) {
      focusFirst(missing[0]);
      return;
    }

    idempotencyKey.current ??= crypto.randomUUID();
    const booking: BookingRequest = {
      serviceId,
      date: isoDate,
      time,
      name: values.name,
      email: values.email,
      idempotencyKey: idempotencyKey.current,
    };
    if (values.phone) booking.phone = values.phone;
    if (values.notes) booking.notes = values.notes;

    const what = summary.join(" · ");
    if (await submit(booking)) {
      idempotencyKey.current = null;
      setBooked(what);
      form.reset();
      setServiceId(onlyService);
      setDate(undefined);
      setTime("");
    }
  };

  const errorId = (field: RequiredField) =>
    errors[field] ? `${id}-${field}-error` : undefined;

  return (
    <section className="container flex flex-col gap-10 py-16 md:gap-14 md:py-24">
      <SectionHeading title={title} level={headingLevel} />
      <form
        ref={formRef}
        noValidate
        onSubmit={handleSubmit}
        className="grid gap-10 lg:grid-cols-12 lg:gap-12"
      >
        <div className="flex min-w-0 flex-col gap-10 lg:col-span-7">
          <fieldset aria-describedby={errorId("service")} className="min-w-0">
            <legend className={LEGEND}>
              {labels.service}
              <RequiredMark label={labels.required} />
            </legend>
            <ul className="flex flex-col gap-3">
              {services.map((item) => (
                <li key={item.id}>
                  <label className="flex min-h-14 cursor-pointer items-center gap-4 rounded-md border border-border bg-surface px-4 py-3 transition-[border-color,background-color,box-shadow] duration-(--default-transition-duration) ease-standard hover:border-foreground has-checked:border-primary has-checked:bg-surface-muted has-checked:shadow-[inset_0_0_0_1px_var(--color-primary)] has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-offset-2 has-focus-visible:ring-offset-background">
                    <input
                      type="radio"
                      name="service"
                      value={item.id}
                      checked={serviceId === item.id}
                      onChange={() => {
                        setServiceId(item.id);
                        clear("service");
                      }}
                      required
                      className="size-5 shrink-0 accent-primary outline-hidden"
                    />
                    <span className="min-w-0 flex-1 font-medium">
                      {item.name}
                    </span>
                    {item.price || item.duration ? (
                      <span className="shrink-0 text-end">
                        {item.price ? (
                          <span className="font-medium">{item.price}</span>
                        ) : null}
                        {item.price && item.duration ? " " : null}
                        {item.duration ? (
                          <span
                            className={cn(
                              "text-muted-foreground text-sm",
                              item.price && "ms-2",
                            )}
                          >
                            {item.duration}
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                  </label>
                </li>
              ))}
            </ul>
            {errors.service ? (
              <p id={errorId("service")} role="alert" className={GROUP_ERROR}>
                {labels.required}
              </p>
            ) : null}
          </fieldset>

          <div className="grid gap-10 md:grid-cols-[auto_minmax(0,1fr)]">
            <fieldset aria-describedby={errorId("date")} className="min-w-0">
              <legend className={LEGEND}>
                {labels.date}
                <RequiredMark label={labels.required} />
              </legend>
              <div
                ref={calendarRef}
                className="w-fit max-w-full rounded-lg border border-border bg-surface p-2"
              >
                {locale && first && last ? (
                  <Calendar
                    mode="single"
                    required
                    selected={date}
                    onSelect={chooseDate}
                    dir={locale.dir}
                    lang={locale.lang}
                    today={first}
                    defaultMonth={date ?? first}
                    startMonth={first}
                    endMonth={last}
                    disabled={[
                      { before: first },
                      { after: last },
                      { dayOfWeek: closedWeekdays },
                    ]}
                    fixedWeeks
                    weekStartsOn={firstWeekday(locale.lang)}
                    formatters={formats.formatters}
                    labels={formats.labels}
                  />
                ) : (
                  // Holds the calendar's place until the browser knows the page's language and today's date.
                  <Skeleton className="h-94 w-79 max-w-full" />
                )}
              </div>
              {errors.date ? (
                <p id={errorId("date")} role="alert" className={GROUP_ERROR}>
                  {labels.required}
                </p>
              ) : null}
            </fieldset>

            <fieldset aria-describedby={errorId("time")} className="min-w-0">
              <legend className={LEGEND}>
                {labels.time}
                <RequiredMark label={labels.required} />
              </legend>
              <div ref={timesRef}>
                {freeTimes.length > 0 ? (
                  <ul className="grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-2">
                    {times.map((slot) => {
                      const isTaken = takenTimes.has(slot);
                      return (
                        <li key={slot}>
                          <Button
                            variant="outline"
                            data-time={slot}
                            aria-pressed={time === slot}
                            disabled={isTaken}
                            onClick={() => {
                              setTime(slot);
                              clear("time");
                            }}
                            className={cn(
                              "w-full px-3 tabular-nums aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-pressed:hover:bg-primary/90",
                              isTaken && "line-through",
                            )}
                          >
                            {mounted ? formats.time(slot) : slot}
                            {isTaken ? (
                              <>
                                {" "}
                                <span className="sr-only">{labels.taken}</span>
                              </>
                            ) : null}
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="text-muted-foreground">{labels.noTimes}</p>
                )}
              </div>
              {errors.time ? (
                <p id={errorId("time")} role="alert" className={GROUP_ERROR}>
                  {labels.required}
                </p>
              ) : null}
            </fieldset>
          </div>
        </div>

        <div className="min-w-0 lg:col-span-5">
          <div className="flex flex-col gap-6 rounded-lg border border-border bg-surface p-6 md:p-8 lg:sticky lg:top-24">
            <Field
              id={`${id}-name`}
              label={labels.name}
              required
              error={errors.name ? labels.required : undefined}
            >
              {(control) => (
                <Input
                  {...control}
                  name="name"
                  autoComplete="name"
                  onInput={() => clear("name")}
                />
              )}
            </Field>
            <Field
              id={`${id}-email`}
              label={labels.email}
              required
              error={errors.email ? labels.required : undefined}
            >
              {(control) => (
                <Input
                  {...control}
                  type="email"
                  name="email"
                  autoComplete="email"
                  onInput={() => clear("email")}
                />
              )}
            </Field>
            <Field id={`${id}-phone`} label={labels.phone}>
              {(control) => (
                <Input
                  {...control}
                  type="tel"
                  name="phone"
                  autoComplete="tel"
                />
              )}
            </Field>
            <Field id={`${id}-notes`} label={labels.notes}>
              {(control) => <Textarea {...control} name="notes" rows={3} />}
            </Field>
            <div className="flex flex-col gap-4 border-border border-t pt-6">
              <p className="min-h-6 text-muted-foreground">
                {summary.join(" · ")}
              </p>
              <SubmitButton
                state={state}
                label={labels.submit}
                pendingLabel={labels.submitting}
              />
              <FormStatus
                state={state}
                messages={{
                  sending: labels.submitting,
                  sent: labels.success,
                  failed: labels.error,
                }}
              >
                {booked ? (
                  <p className="text-muted-foreground">{booked}</p>
                ) : null}
              </FormStatus>
            </div>
          </div>
        </div>
      </form>
    </section>
  );
}

export { BookingWidget };
