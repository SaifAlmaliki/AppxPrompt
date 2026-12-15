"use client";

import { addDays, format, max, parseISO, startOfDay } from "date-fns";
import {
  createContext,
  type FormEvent,
  useContext,
  useId,
  useRef,
  useState,
} from "react";
import type { DayButtonProps } from "react-day-picker";

import { Button } from "@/components/ui/button";
import { Calendar, CalendarDayButton } from "@/components/ui/calendar";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SectionHeading } from "@/components/ui/section-heading";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { cn, type StampProps, stampProps } from "@/lib/utils";

import {
  type FieldProblem,
  type FieldProblems,
  FormStatus,
  pageLocale,
  problemMessage,
  SubmitButton,
  textFieldProblems,
  useFieldProblems,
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
  /** The honeypot, as typed: empty for a person. The server drops a booking where it isn't. */
  website?: string;
  idempotencyKey: string;
};

/** What onSubmit resolves: nothing once it's booked, or "taken" when someone else booked the time first. */
// biome-ignore lint/suspicious/noConfusingVoidType: an async onSubmit that returns nothing resolves void.
export type BookingOutcome = void | "taken";

export type BookingWidgetProps = {
  title: string;
  services: { id: string; name: string; duration?: string; price?: string }[];
  times: string[];
  taken?: Record<string, string[]>;
  today?: string;
  maxDays?: number;
  closedWeekdays?: number[];
  now?: Date;
  timeZone?: string;
  onSubmit: (booking: BookingRequest) => Promise<BookingOutcome>;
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
    invalidEmail: string;
    noTimes: string;
  };
  headingLevel?: HeadingLevel;
};

type BookingField = "service" | "date" | "time" | "name" | "email";
type BookingProblem = FieldProblem | "taken";

/** An error that is a refused conflict, as the site's callApi throws for a reused idempotency key. */
function isConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "conflict"
  );
}

/** The order the form reads in, so focus goes to the first problem on the page. */
const FIELD_ORDER: BookingField[] = [
  "service",
  "date",
  "time",
  "name",
  "email",
];

type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

const CLOCK_PARTS = {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
} as const;

/**
 * The date (yyyy-MM-dd) and time (HH:mm) it is at `now` where the business is: in `timeZone`, or the visitor's own
 * when there's none or it isn't one Intl knows. "en-CA" only fixes the parts' digits as Latin; nothing is shown.
 */
function businessClock(
  now: Date,
  timeZone: string | undefined,
): { date: string; time: string } {
  let clock: Intl.DateTimeFormat;
  try {
    clock = new Intl.DateTimeFormat("en-CA", { ...CLOCK_PARTS, timeZone });
  } catch {
    clock = new Intl.DateTimeFormat("en-CA", CLOCK_PARTS);
  }
  const parts = clock.formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value ?? "00";
  return {
    date: `${part("year")}-${part("month")}-${part("day")}`,
    time: `${part("hour")}:${part("minute")}`,
  };
}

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

/** The date error's id while there is one, for the day buttons to be described by. */
const DateErrorContext = createContext<string | undefined>(undefined);

/** The kit's day button, described by the date error; defined once so the days never remount. */
function DescribedDayButton(props: DayButtonProps) {
  const describedBy = useContext(DateErrorContext);
  return <CalendarDayButton {...props} aria-describedby={describedBy} />;
}

const DAY_COMPONENTS = { DayButton: DescribedDayButton };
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
  now,
  timeZone,
  onSubmit,
  labels,
  headingLevel = 2,
  ...rest
}: BookingWidgetProps & StampProps) {
  const id = useId();
  const mounted = useMounted();
  const calendarRef = useRef<HTMLDivElement>(null);
  const timesRef = useRef<HTMLDivElement>(null);
  const onlyService = services.length === 1 ? services[0].id : "";
  const [serviceId, setServiceId] = useState(onlyService);
  const [date, setDate] = useState<Date>();
  const [time, setTime] = useState("");
  const { problems, announced, clear, showProblems } = useFieldProblems<
    BookingField,
    BookingProblem
  >();
  const [booked, setBooked] = useState("");
  // One key per booking, kept across retries so the server can drop a repeat; replaced once one goes through, once
  // its time is taken and once the server refuses the key (a conflict), so the next try is a new booking.
  // The server must refuse a repeated key whose details differ (409 conflict); only an identical repeat returns the
  // original booking, so a retry never books twice and a reused key never books something else.
  const idempotencyKey = useRef<string | null>(null);
  const { state, submit } = useSubmission(async (booking: BookingRequest) => {
    try {
      return await onSubmit(booking);
    } catch (error) {
      if (isConflict(error)) idempotencyKey.current = null;
      throw error;
    }
  });

  const locale = mounted ? pageLocale() : undefined;
  const formats = localeFormats(locale?.lang);
  const clock = mounted
    ? businessClock(now ?? new Date(), timeZone)
    : undefined;
  const businessToday = clock ? parseISO(clock.date) : undefined;
  // A `today` baked into the page goes stale, so the calendar never starts before the business's own date.
  const first = businessToday
    ? startOfDay(today ? max([parseISO(today), businessToday]) : businessToday)
    : undefined;
  const last = first ? addDays(first, maxDays) : undefined;
  const isoDate = date ? format(date, "yyyy-MM-dd") : "";
  /** Whether `slot` on `day` (yyyy-MM-dd) has already gone by where the business is. */
  const isPast = (day: string, slot: string) =>
    day === clock?.date && slot <= clock.time;
  const takenTimes = new Set(isoDate ? (taken[isoDate] ?? []) : []);
  const shownTimes = times.filter((t) => !isPast(isoDate, t));
  const freeTimes = shownTimes.filter((t) => !takenTimes.has(t));
  // Someone else booked the chosen time while this visitor filled in the form: drop it, as a new day does.
  if (time && takenTimes.has(time)) setTime("");
  const service = services.find((s) => s.id === serviceId);
  const summary = [
    service?.name,
    date && mounted ? formats.date(date) : undefined,
    time ? (mounted ? formats.time(time) : time) : undefined,
  ].filter(Boolean);

  const chooseDate = (next: Date) => {
    setDate(next);
    clear("date");
    const day = format(next, "yyyy-MM-dd");
    if (taken[day]?.includes(time) || isPast(day, time)) setTime("");
  };

  /** The calendar's own focus target (the selected day, else today, else the first open day), as arrow keys use. */
  const dayTarget = () =>
    calendarRef.current?.querySelector<HTMLButtonElement>(
      'button[data-day][tabindex="0"]',
    ) ??
    calendarRef.current?.querySelector<HTMLButtonElement>(
      "button[data-day]:not(:disabled)",
    ) ??
    null;

  const groupTarget = (field: BookingField) => {
    if (field === "date") return dayTarget();
    if (field === "time")
      return (
        timesRef.current?.querySelector<HTMLButtonElement>(
          "button:not(:disabled)",
        ) ?? null
      );
    return undefined;
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!mounted || state === "sending") return;
    const form = event.currentTarget;
    const found: FieldProblems<BookingField, BookingProblem> =
      textFieldProblems(form, ["name", "email"]);
    if (!service) found.service = "required";
    if (!date) found.date = "required";
    if (!time) found.time = "required";
    const show = (problems: FieldProblems<BookingField, BookingProblem>) =>
      showProblems(form, problems, FIELD_ORDER, {
        target: groupTarget,
        // A day with no times left: the visitor needs another day.
        fallback: (field) => (field === "time" ? dayTarget() : null),
      });
    if (show(found) || !date) return;

    const data = new FormData(form);
    const text = (name: string) => String(data.get(name) ?? "").trim();
    const values = {
      name: text("name"),
      email: text("email"),
      phone: text("phone"),
      notes: text("notes"),
    };
    idempotencyKey.current ??= crypto.randomUUID();
    const booking: BookingRequest = {
      serviceId,
      date: isoDate,
      time,
      name: values.name,
      email: values.email,
      website: String(data.get("website") ?? ""),
      idempotencyKey: idempotencyKey.current,
    };
    if (values.phone) booking.phone = values.phone;
    if (values.notes) booking.notes = values.notes;

    const what = summary.join(" · ");
    const outcome = await submit(booking);
    if (outcome === "taken") {
      // Another visitor got there first: the next try, at another time, is a new booking.
      idempotencyKey.current = null;
      setTime("");
      show({ time: "taken" });
    } else if (outcome) {
      idempotencyKey.current = null;
      setBooked(what);
      form.reset();
      setServiceId(onlyService);
      setDate(undefined);
      setTime("");
    }
  };

  const errorId = (field: BookingField) =>
    problems[field] ? `${id}-${field}-error` : undefined;

  return (
    <section
      {...stampProps(rest)}
      className="container flex flex-col gap-10 py-16 md:gap-14 md:py-24"
    >
      <SectionHeading title={title} level={headingLevel} />
      <form
        method="post"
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
                      aria-describedby={errorId("service")}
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
            {problems.service ? (
              <p
                id={errorId("service")}
                role={announced === "service" ? "alert" : undefined}
                className={GROUP_ERROR}
              >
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
                data-slot="booking-calendar"
                className="w-fit max-w-full sm:rounded-lg sm:border sm:border-border sm:bg-surface sm:p-2"
              >
                {locale && first && last ? (
                  <DateErrorContext value={errorId("date")}>
                    <Calendar
                      // 40 px days and no padding fit a 280 px column (a 320 px phone); the kit's 44 px from sm.
                      className="p-0 [--cell-size:--spacing(10)] sm:p-1 sm:[--cell-size:--spacing(11)]"
                      components={DAY_COMPONENTS}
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
                  </DateErrorContext>
                ) : (
                  // Holds the calendar's place until the browser knows the page's language and today's date.
                  <Skeleton className="h-85 w-70 max-w-full sm:h-94 sm:w-79" />
                )}
              </div>
              {problems.date ? (
                <p
                  id={errorId("date")}
                  role={announced === "date" ? "alert" : undefined}
                  className={GROUP_ERROR}
                >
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
                    {shownTimes.map((slot) => {
                      const isTaken = takenTimes.has(slot);
                      return (
                        <li key={slot}>
                          <Button
                            variant="outline"
                            data-time={slot}
                            aria-pressed={time === slot}
                            aria-describedby={errorId("time")}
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
              {problems.time ? (
                <p
                  id={errorId("time")}
                  role={announced === "time" ? "alert" : undefined}
                  className={GROUP_ERROR}
                >
                  {problemMessage(problems.time, labels)}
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
              announce={announced === "name"}
              error={problemMessage(problems.name, labels)}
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
              announce={announced === "email"}
              error={problemMessage(problems.email, labels)}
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
            {/* A field only bots fill in: off-screen, out of the tab order and hidden from assistive tech. */}
            <div aria-hidden="true" className="sr-only">
              <input
                type="text"
                name="website"
                tabIndex={-1}
                autoComplete="off"
                aria-hidden="true"
              />
            </div>
            <div className="flex flex-col gap-4 border-border border-t pt-6">
              <p
                data-slot="booking-summary"
                aria-live="polite"
                aria-atomic="true"
                className="min-h-6 text-muted-foreground"
              >
                {summary.join(" · ")}
              </p>
              <SubmitButton
                state={state}
                ready={mounted}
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
