"use client";

import { ClockIcon, MailIcon, MapPinIcon, PhoneIcon } from "lucide-react";
import { type FormEvent, useId } from "react";

import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { SectionHeading } from "@/components/ui/section-heading";
import { Textarea } from "@/components/ui/textarea";
import { cn, type StampProps, stampProps } from "@/lib/utils";

import {
  FormStatus,
  problemMessage,
  SubmitButton,
  textFieldProblems,
  useFieldProblems,
  useMounted,
  useSubmission,
} from "./form-parts";
import type { HeadingLevel } from "./types";

export type ContactRequest = {
  name: string;
  email: string;
  message: string;
  /** The honeypot: people never see it, so the server drops any message where it isn't empty. */
  website: string;
};

export type ContactSectionProps = {
  title: string;
  lede?: string;
  details?: {
    address?: string;
    phone?: string;
    email?: string;
    hours?: string[];
  };
  onSubmit: (message: ContactRequest) => Promise<void>;
  labels: {
    name: string;
    email: string;
    message: string;
    submit: string;
    submitting: string;
    success: string;
    error: string;
    required: string;
    invalidEmail: string;
  };
  headingLevel?: HeadingLevel;
};

const FIELDS = ["name", "email", "message"] as const;
type ContactField = (typeof FIELDS)[number];

const DETAIL = "flex items-start gap-3";
const DETAIL_ICON = "mt-3 size-5 shrink-0 text-muted-foreground";
const LINK =
  "inline-flex min-h-11 items-center rounded-sm underline decoration-1 underline-offset-4 outline-hidden hover:decoration-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

/**
 * The contact page's section: the heading, a line on how to reach the business and its details in an `<address>`
 * beside a short message form. The form reports in a status line and keeps what was typed if sending fails.
 */
function ContactSection({
  title,
  lede,
  details,
  onSubmit,
  labels,
  headingLevel = 2,
  ...rest
}: ContactSectionProps & StampProps) {
  const id = useId();
  const { state, submit } = useSubmission(onSubmit);
  const mounted = useMounted();
  const { problems, announced, clear, showProblems } =
    useFieldProblems<ContactField>();
  const hasDetails = Boolean(
    details?.address ||
      details?.phone ||
      details?.email ||
      details?.hours?.length,
  );

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!mounted || state === "sending") return;
    const form = event.currentTarget;
    if (showProblems(form, textFieldProblems(form, FIELDS), FIELDS)) return;
    const data = new FormData(form);
    const text = (name: string) => String(data.get(name) ?? "").trim();
    const sent = await submit({
      name: text("name"),
      email: text("email"),
      message: text("message"),
      website: String(data.get("website") ?? ""),
    });
    if (sent === true) form.reset();
  };

  return (
    <section
      {...stampProps(rest)}
      className="container grid gap-10 py-16 md:py-24 lg:grid-cols-12 lg:gap-12"
    >
      <div className="flex min-w-0 flex-col gap-8 lg:col-span-5">
        <SectionHeading title={title} lede={lede} level={headingLevel} />
        {details && hasDetails ? (
          <address className="flex flex-col gap-3 not-italic">
            {details.address ? (
              <div className={DETAIL}>
                <MapPinIcon aria-hidden="true" className={DETAIL_ICON} />
                <p className="min-w-0 whitespace-pre-line py-2.5">
                  {details.address}
                </p>
              </div>
            ) : null}
            {details.phone ? (
              <div className={DETAIL}>
                <PhoneIcon aria-hidden="true" className={DETAIL_ICON} />
                <a
                  href={`tel:${details.phone.replace(/[^\d+]/g, "")}`}
                  dir="ltr"
                  className={LINK}
                >
                  {details.phone}
                </a>
              </div>
            ) : null}
            {details.email ? (
              <div className={DETAIL}>
                <MailIcon aria-hidden="true" className={DETAIL_ICON} />
                <a
                  href={`mailto:${details.email}`}
                  dir="ltr"
                  className={cn(LINK, "min-w-0 break-all")}
                >
                  {details.email}
                </a>
              </div>
            ) : null}
            {details.hours?.length ? (
              <div className={DETAIL}>
                <ClockIcon aria-hidden="true" className={DETAIL_ICON} />
                <ul className="flex min-w-0 flex-col gap-1 py-2.5 text-muted-foreground">
                  {details.hours.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </address>
        ) : null}
      </div>

      <form
        method="post"
        noValidate
        onSubmit={handleSubmit}
        className="flex min-w-0 flex-col gap-6 rounded-lg border border-border bg-surface p-6 md:p-8 lg:col-span-7"
      >
        <div className="grid gap-6 sm:grid-cols-2">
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
        </div>
        <Field
          id={`${id}-message`}
          label={labels.message}
          required
          announce={announced === "message"}
          error={problemMessage(problems.message, labels)}
        >
          {(control) => (
            <Textarea
              {...control}
              name="message"
              rows={6}
              onInput={() => clear("message")}
            />
          )}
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
        <div className="flex flex-col gap-4">
          <SubmitButton
            state={state}
            ready={mounted}
            label={labels.submit}
            pendingLabel={labels.submitting}
            className="sm:self-start"
          />
          <FormStatus
            state={state}
            messages={{
              sending: labels.submitting,
              sent: labels.success,
              failed: labels.error,
            }}
          />
        </div>
      </form>
    </section>
  );
}

export { ContactSection };
