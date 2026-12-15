// @vitest-environment happy-dom
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { type BookingRequest, BookingWidget, type BookingWidgetProps } from "@/components/sections/booking-widget"
import { type ContactRequest, ContactSection, type ContactSectionProps } from "@/components/sections/contact-section"

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = async (node: ReactNode) => {
  await act(async () => root.render(node))
}
const click = async (element: Element | null) => {
  expect(element).not.toBeNull()
  await act(async () => (element as HTMLElement).click())
}
/** Types into a field the way a person does, so React sees the change. */
const type = async (selector: string, value: string) => {
  const field = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)
  expect(field, selector).not.toBeNull()
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set
    setter?.call(field, value)
    field?.dispatchEvent(new Event("input", { bubbles: true }))
  })
}
const $ = <T extends Element = HTMLElement>(selector: string) => container.querySelector<T>(selector)
const submitButton = () => $<HTMLButtonElement>('button[type="submit"]')
/** The form's own status line (the calendar's month caption is a status region too). */
const status = () => $('[data-slot="form-status"][role="status"]')
/** A button's accessible name: its aria-label, or else the text that's visible or visually hidden (not `invisible`). */
const accessibleName = (button: HTMLElement) => {
  if (button.getAttribute("aria-label")) return button.getAttribute("aria-label") ?? ""
  const copy = button.cloneNode(true) as HTMLElement
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"], .invisible')) hidden.remove()
  return (copy.textContent ?? "").replace(/\s+/g, " ").trim()
}

const bookingLabels: BookingWidgetProps["labels"] = {
  service: "Treatment",
  date: "Day",
  time: "Time",
  name: "Your name",
  email: "Email",
  phone: "Phone",
  notes: "Anything we should know?",
  submit: "Book",
  submitting: "Booking…",
  success: "You're booked in.",
  error: "That didn't go through. Please try again.",
  taken: "Taken",
  required: "Required",
  invalidEmail: "Enter an email address like name@example.com",
  noTimes: "No times left on this day.",
}

const bookingProps = (overrides: Partial<BookingWidgetProps> = {}): BookingWidgetProps => ({
  title: "Book a session",
  services: [
    { id: "assess", name: "Assessment", duration: "60 min", price: "£75" },
    { id: "follow", name: "Follow-up", duration: "45 min", price: "£60" },
  ],
  times: ["09:00", "10:00", "11:00"],
  taken: { "2026-12-07": ["10:00"] },
  today: "2026-12-05",
  // 8 a.m. on Saturday 5 December at the business, before any of the day's times.
  now: new Date("2026-12-05T08:00:00Z"),
  timeZone: "UTC",
  onSubmit: vi.fn(async () => {}),
  labels: bookingLabels,
  ...overrides,
})

const day = (iso: string) => $<HTMLButtonElement>(`button[data-day="${iso}"]`)
const time = (value: string) => $<HTMLButtonElement>(`button[data-time="${value}"]`)

/** Picks a service, 7 December and 09:00, and fills in the details. */
const fillBooking = async () => {
  await click($('input[type="radio"][value="assess"]'))
  await click(day("2026-12-07"))
  await click(time("09:00"))
  await type('input[name="name"]', "Aisha Khan")
  await type('input[name="email"]', "aisha@example.com")
}

describe("BookingWidget", () => {
  it("disables taken times and names them", async () => {
    await render(<BookingWidget {...bookingProps()} />)
    await click(day("2026-12-07"))
    const taken = time("10:00")
    expect(taken?.disabled).toBe(true)
    expect(accessibleName(taken as HTMLElement)).toContain("Taken")
    expect(time("09:00")?.disabled).toBe(false)
    expect(accessibleName(time("09:00") as HTMLElement)).not.toContain("Taken")
  })

  it("chooses times as pressed toggle buttons, one at a time", async () => {
    await render(<BookingWidget {...bookingProps()} />)
    await click(time("09:00"))
    expect(time("09:00")?.getAttribute("aria-pressed")).toBe("true")
    expect(time("11:00")?.getAttribute("aria-pressed")).toBe("false")
    await click(time("11:00"))
    expect(time("09:00")?.getAttribute("aria-pressed")).toBe("false")
    expect(time("11:00")?.getAttribute("aria-pressed")).toBe("true")
    expect(time("11:00")?.type).toBe("button")
  })

  it("drops a chosen time that turns out to be taken on the newly chosen day", async () => {
    await render(<BookingWidget {...bookingProps()} />)
    await click(time("10:00"))
    await click(day("2026-12-07"))
    expect(time("10:00")?.getAttribute("aria-pressed")).toBe("false")
  })

  it("says so when a day has no times left", async () => {
    await render(<BookingWidget {...bookingProps({ taken: { "2026-12-07": ["09:00", "10:00", "11:00"] } })} />)
    await click(day("2026-12-07"))
    expect(container.textContent).toContain("No times left on this day.")
    expect(time("09:00")).toBeNull()
  })

  it("hides the times already past today at the business, and keeps later ones", async () => {
    await render(<BookingWidget {...bookingProps({ now: new Date("2026-12-05T10:30:00Z") })} />)
    await click(day("2026-12-05"))
    expect(time("09:00")).toBeNull()
    expect(time("10:00")).toBeNull()
    expect(time("11:00")?.disabled).toBe(false)
    expect(container.textContent).not.toContain("Taken")
    // Another day keeps all its times.
    await click(day("2026-12-07"))
    expect(time("09:00")).not.toBeNull()
  })

  it("drops a chosen time that has passed when today is chosen", async () => {
    await render(<BookingWidget {...bookingProps({ now: new Date("2026-12-05T10:30:00Z") })} />)
    await click(time("09:00"))
    await click(day("2026-12-05"))
    await click(day("2026-12-07"))
    expect(time("09:00")?.getAttribute("aria-pressed")).toBe("false")
  })

  it("reads the time in the business's time zone, so the same moment leaves different times", async () => {
    const at = new Date("2026-12-05T10:30:00Z")
    // 05:30 in New York: every time is still ahead.
    await render(<BookingWidget {...bookingProps({ now: at, timeZone: "America/New_York" })} />)
    await click(day("2026-12-05"))
    expect(["09:00", "10:00", "11:00"].map((t) => time(t) !== null)).toEqual([true, true, true])
    // 14:30 in Dubai: the day is over.
    await render(<BookingWidget {...bookingProps({ now: at, timeZone: "Asia/Dubai" })} />)
    await click(day("2026-12-05"))
    expect(time("11:00")).toBeNull()
    expect(container.textContent).toContain("No times left on this day.")
  })

  it("starts the calendar on the business's date, not a stale today", async () => {
    await render(<BookingWidget {...bookingProps({ today: "2026-12-01", maxDays: 3 })} />)
    expect(day("2026-12-04")?.disabled).toBe(true)
    expect(day("2026-12-05")?.disabled).toBe(false)
    expect(day("2026-12-08")?.disabled).toBe(false)
    expect(day("2026-12-09")?.disabled).toBe(true)
    // 22:30 UTC on the 5th is already the 6th in Dubai.
    await render(<BookingWidget {...bookingProps({ now: new Date("2026-12-05T22:30:00Z"), timeZone: "Asia/Dubai" })} />)
    expect(day("2026-12-05")?.disabled).toBe(true)
    expect(day("2026-12-06")?.disabled).toBe(false)
  })

  it("refuses to submit without a name and email, naming each and moving to the first", async () => {
    const onSubmit = vi.fn(async () => {})
    await render(<BookingWidget {...bookingProps({ onSubmit })} />)
    await click($('input[type="radio"][value="assess"]'))
    await click(day("2026-12-07"))
    await click(time("09:00"))
    await type('input[name="name"]', "   ")
    await click(submitButton())
    expect(onSubmit).not.toHaveBeenCalled()
    for (const name of ["name", "email"]) {
      const field = $<HTMLInputElement>(`input[name="${name}"]`)
      expect(field?.getAttribute("aria-invalid")).toBe("true")
      const error = document.getElementById(field?.getAttribute("aria-describedby") ?? "")
      expect(error?.textContent).toBe("Required")
    }
    expect(document.activeElement).toBe($('input[name="name"]'))
  })

  it("announces a failed check once, through the focus, not an alert per field", async () => {
    await render(<BookingWidget {...bookingProps()} />)
    await click(submitButton())
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(0)
    // Focus lands on the first problem, which is described by its error.
    const focused = document.activeElement as HTMLElement
    expect(focused).toBe($('input[type="radio"][value="assess"]'))
    const error = document.getElementById(focused.getAttribute("aria-describedby") ?? "")
    expect(error?.textContent).toBe("Required")
    // The time buttons carry their group's error too.
    expect(document.getElementById(time("09:00")?.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Required")
  })

  it("refuses an email address that isn't one", async () => {
    const onSubmit = vi.fn(async () => {})
    await render(<BookingWidget {...bookingProps({ onSubmit })} />)
    await fillBooking()
    await type('input[name="email"]', "aisha@")
    await click(submitButton())
    expect(onSubmit).not.toHaveBeenCalled()
    const email = $<HTMLInputElement>('input[name="email"]')
    expect(document.getElementById(email?.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      "Enter an email address like name@example.com",
    )
    expect(document.activeElement).toBe(email)
  })

  it("confirms each choice politely in the summary line", async () => {
    await render(<BookingWidget {...bookingProps()} />)
    const summary = $('[data-slot="booking-summary"]')
    expect(summary?.getAttribute("aria-live")).toBe("polite")
    expect(summary?.getAttribute("aria-atomic")).toBe("true")
    await click($('input[type="radio"][value="assess"]'))
    expect(summary?.textContent).toContain("Assessment")
  })

  it("fits the calendar in a 280 px column below sm (40 px days, no frame) and frames it with 44 px days from sm", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server")
    const server = renderToStaticMarkup(<BookingWidget {...bookingProps()} />)
    const classesOf = (tag: string) => /class="([^"]*)"/.exec(tag)?.[1].split(" ") ?? []
    const frame = classesOf(/<div\b[^>]*data-slot="booking-calendar"[^>]*>/.exec(server)?.[0] ?? "")
    expect(frame).toEqual(expect.arrayContaining(["sm:rounded-lg", "sm:border", "sm:p-2"]))
    expect(frame).not.toContain("border")
    expect(frame.filter((c) => /^p-|^rounded/.test(c))).toEqual([])
    // Before hydration a placeholder holds the calendar's exact size.
    // Below sm: 7 × 40 px days, no padding = 280 px (w-70); 40 px caption + gap-4 + 20 px weekdays + 6 × (4 + 40) = 340 px (h-85).
    // From sm: 7 × 44 px + p-1 = 316 px (w-79); 44 + 16 + 20 + 6 × (4 + 44) + 8 = 376 px (h-94).
    const skeleton = classesOf(/<div\b[^>]*data-slot="skeleton"[^>]*>/.exec(server)?.[0] ?? "")
    expect(skeleton).toEqual(expect.arrayContaining(["w-70", "h-85", "sm:w-79", "sm:h-94"]))

    await render(<BookingWidget {...bookingProps()} />)
    const calendar = $('[data-slot="calendar"]')
    const classes = calendar?.className.split(" ") ?? []
    expect(classes).toEqual(
      expect.arrayContaining(["p-0", "[--cell-size:--spacing(10)]", "sm:p-1", "sm:[--cell-size:--spacing(11)]"]),
    )
    expect(classes).not.toContain("p-1")
    expect(classes).not.toContain("[--cell-size:--spacing(11)]")
    expect(calendar?.querySelectorAll("tbody tr")).toHaveLength(6)
    expect(calendar?.querySelectorAll("tbody tr:first-child td")).toHaveLength(7)
  })

  it("announces the error of the field focus is already in, once more on each try", async () => {
    const onSubmit = vi.fn(async () => {})
    await render(<BookingWidget {...bookingProps({ onSubmit })} />)
    await fillBooking()
    await type('input[name="email"]', "aisha@")
    const email = $<HTMLInputElement>('input[name="email"]')
    email?.focus()
    // Enter in the field.
    await act(async () => $<HTMLFormElement>("form")?.requestSubmit())
    expect(onSubmit).not.toHaveBeenCalled()
    const alerts = [...container.querySelectorAll('[role="alert"]')]
    expect(alerts).toHaveLength(1)
    expect(alerts[0].id).toBe(email?.getAttribute("aria-describedby"))
    expect(alerts[0].textContent).toBe("Enter an email address like name@example.com")
    expect(document.activeElement).toBe(email)
    await act(async () => $<HTMLFormElement>("form")?.requestSubmit())
    const again = container.querySelectorAll('[role="alert"]')
    expect(again).toHaveLength(1)
    // A fresh node, so it's read again.
    expect(again[0]).not.toBe(alerts[0])
  })

  it("sends focus to the calendar and announces the missing time when the day has none left", async () => {
    await render(<BookingWidget {...bookingProps({ taken: { "2026-12-07": ["09:00", "10:00", "11:00"] } })} />)
    await click($('input[type="radio"][value="assess"]'))
    await click(day("2026-12-07"))
    await type('input[name="name"]', "Aisha Khan")
    await type('input[name="email"]', "aisha@example.com")
    await click(submitButton())
    expect((document.activeElement as HTMLElement).matches("button[data-day]")).toBe(true)
    const alerts = [...container.querySelectorAll('[role="alert"]')]
    expect(alerts).toHaveLength(1)
    expect(alerts[0].textContent).toBe("Required")
    expect(alerts[0].id).toBe(alerts[0].closest("fieldset")?.getAttribute("aria-describedby"))
    expect(alerts[0].closest("fieldset")?.querySelector("legend")?.textContent).toContain("Time")
  })

  it("describes the focused day with the date error, on the calendar's own focus target", async () => {
    await render(<BookingWidget {...bookingProps()} />)
    await click($('input[type="radio"][value="assess"]'))
    await click(submitButton())
    const focused = document.activeElement as HTMLElement
    expect(focused.matches('button[data-day][tabindex="0"]')).toBe(true)
    expect(focused.getAttribute("data-day")).toBe("2026-12-05")
    expect(document.getElementById(focused.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Required")
    await click(day("2026-12-07"))
    expect(container.querySelector("button[data-day][aria-describedby]")).toBeNull()
  })

  it("can't be sent before it hydrates, and posts rather than putting the details in the URL", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server")
    const server = renderToStaticMarkup(<BookingWidget {...bookingProps()} />)
    expect(server).toMatch(/<form\b[^>]*method="post"/)
    expect(server).not.toMatch(/<form\b[^>]*action=/)
    const button = /<button\b[^>]*type="submit"[^>]*>/.exec(server)?.[0] ?? ""
    expect(button).toContain('aria-disabled="true"')
    expect(button).toMatch(/\bdisabled=""/)
    await render(<BookingWidget {...bookingProps()} />)
    expect(submitButton()?.getAttribute("aria-disabled")).toBeNull()
    expect(submitButton()?.disabled).toBe(false)
  })

  it("asks for a service, a day and a time too, and marks them required in words", async () => {
    const onSubmit = vi.fn(async () => {})
    await render(<BookingWidget {...bookingProps({ onSubmit })} />)
    await type('input[name="name"]', "Aisha Khan")
    await type('input[name="email"]', "aisha@example.com")
    await click(submitButton())
    expect(onSubmit).not.toHaveBeenCalled()
    const groups = [...container.querySelectorAll("fieldset")]
    expect(groups).toHaveLength(3)
    for (const group of groups) {
      const error = document.getElementById(group.getAttribute("aria-describedby") ?? "")
      expect(error?.textContent).toBe("Required")
      const legend = group.querySelector("legend")
      expect(legend?.querySelector('[aria-hidden="true"]')?.textContent).toBe("*")
      expect(legend?.querySelector(".sr-only")?.textContent).toBe("Required")
    }
  })

  it("sends the booking with the chosen service, day and time", async () => {
    const onSubmit = vi.fn(async (_: BookingRequest) => {})
    await render(<BookingWidget {...bookingProps({ onSubmit })} />)
    await fillBooking()
    await type('input[name="phone"]', "+44 7700 900123")
    await click(submitButton())
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0]).toEqual({
      serviceId: "assess",
      date: "2026-12-07",
      time: "09:00",
      name: "Aisha Khan",
      email: "aisha@example.com",
      phone: "+44 7700 900123",
      website: "",
      idempotencyKey: expect.any(String),
    })
    expect(status()?.textContent).toContain("You're booked in.")
  })

  it("sends the booking honeypot, out of the tab order", async () => {
    const onSubmit = vi.fn(async (_: BookingRequest) => {})
    await render(<BookingWidget {...bookingProps({ onSubmit })} />)
    const trap = $<HTMLInputElement>('input[name="website"]')
    expect(trap?.getAttribute("tabindex")).toBe("-1")
    expect(trap?.getAttribute("autocomplete")).toBe("off")
    expect(trap?.closest('[aria-hidden="true"]')).not.toBeNull()
    expect(trap?.closest(".sr-only")).not.toBeNull()
    await fillBooking()
    await click(submitButton())
    expect(onSubmit.mock.calls[0][0].website).toBe("")

    // A bot's value is passed on as typed, for the server to drop.
    await fillBooking()
    await type('input[name="website"]', "https://spam.example")
    await click(submitButton())
    expect(onSubmit.mock.calls[1][0].website).toBe("https://spam.example")
  })

  it("clears the chosen time when it becomes taken", async () => {
    const onSubmit = vi.fn(async (_: BookingRequest) => {})
    await render(<BookingWidget {...bookingProps({ onSubmit })} />)
    await fillBooking()
    expect(time("09:00")?.getAttribute("aria-pressed")).toBe("true")
    // Another day's times filling up leaves the choice alone.
    await render(<BookingWidget {...bookingProps({ onSubmit, taken: { "2026-12-07": ["10:00"], "2026-12-08": ["09:00"] } })} />)
    expect(time("09:00")?.getAttribute("aria-pressed")).toBe("true")
    // Someone else books 09:00 on the chosen day while this visitor fills in the form.
    await render(<BookingWidget {...bookingProps({ onSubmit, taken: { "2026-12-07": ["09:00", "10:00"] } })} />)
    expect(time("09:00")?.disabled).toBe(true)
    expect(container.querySelector('button[data-time][aria-pressed="true"]')).toBeNull()
    await click(submitButton())
    expect(onSubmit).not.toHaveBeenCalled()
    const group = time("11:00")?.closest("fieldset")
    expect(document.getElementById(group?.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Required")
    expect(document.activeElement).toBe(time("11:00"))
  })

  it("shows the taken label and starts a new key when onSubmit answers taken", async () => {
    const onSubmit = vi
      .fn(async (_: BookingRequest): Promise<"taken" | undefined> => undefined)
      .mockResolvedValueOnce("taken")
      .mockResolvedValueOnce(undefined)
    await render(<BookingWidget {...bookingProps({ onSubmit })} />)
    await fillBooking()
    await click(submitButton())
    expect(onSubmit).toHaveBeenCalledTimes(1)
    // The time is the problem: named under the times, focus on them, and the choice cleared.
    expect(container.querySelector('button[data-time][aria-pressed="true"]')).toBeNull()
    const focused = document.activeElement as HTMLElement
    expect(focused.matches("button[data-time]")).toBe(true)
    const error = document.getElementById(focused.getAttribute("aria-describedby") ?? "")
    expect(error?.textContent).toBe("Taken")
    expect(error?.id).toBe(focused.closest("fieldset")?.getAttribute("aria-describedby"))
    // Neither booked nor failed, and what was typed stays.
    expect(status()?.textContent).toBe("")
    expect($<HTMLInputElement>('input[name="name"]')?.value).toBe("Aisha Khan")

    await click(time("11:00"))
    expect(document.getElementById(focused.closest("fieldset")?.getAttribute("aria-describedby") ?? "")).toBeNull()
    await click(submitButton())
    expect(onSubmit).toHaveBeenCalledTimes(2)
    const [first, second] = onSubmit.mock.calls.map(([booking]) => booking)
    expect(second.time).toBe("11:00")
    expect(second.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/)
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey)
    expect(status()?.textContent).toContain("You're booked in.")
  })

  it("shows the error and starts a new key when a submit is refused as a conflict", async () => {
    const reused = Object.assign(new Error("This request was already sent with different details."), {
      code: "conflict",
      field: "idempotencyKey",
    })
    const onSubmit = vi
      .fn(async (_: BookingRequest) => {})
      .mockRejectedValueOnce(reused)
      .mockResolvedValueOnce(undefined)
    await render(<BookingWidget {...bookingProps({ onSubmit })} />)
    await fillBooking()
    await click(submitButton())
    expect(status()?.textContent).toContain("That didn't go through. Please try again.")
    expect(time("09:00")?.getAttribute("aria-pressed")).toBe("true")
    await click(submitButton())
    const [first, second] = onSubmit.mock.calls.map(([booking]) => booking.idempotencyKey)
    expect(second).not.toBe(first)
  })

  it("sends one idempotency key across a failed and a retried submit", async () => {
    const onSubmit = vi
      .fn(async (_: BookingRequest) => {})
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(undefined)
    await render(<BookingWidget {...bookingProps({ onSubmit })} />)
    await fillBooking()
    await click(submitButton())
    expect(status()?.textContent).toContain("That didn't go through. Please try again.")
    expect($<HTMLInputElement>('input[name="name"]')?.value).toBe("Aisha Khan")
    expect(time("09:00")?.getAttribute("aria-pressed")).toBe("true")
    await click(submitButton())
    expect(onSubmit).toHaveBeenCalledTimes(2)
    const [first, second] = onSubmit.mock.calls.map(([booking]) => booking.idempotencyKey)
    expect(first).toMatch(/^[0-9a-f-]{36}$/)
    expect(second).toBe(first)
    expect(status()?.textContent).toContain("You're booked in.")

    // The next booking is a new one.
    await fillBooking()
    await click(submitButton())
    expect(onSubmit.mock.calls[2][0].idempotencyKey).not.toBe(first)
  })

  it("disables submit while sending", async () => {
    let finish = () => {}
    const onSubmit = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    await render(<BookingWidget {...bookingProps({ onSubmit })} />)
    await fillBooking()
    await click(submitButton())
    expect(submitButton()?.getAttribute("aria-disabled")).toBe("true")
    expect(accessibleName(submitButton() as HTMLElement)).toBe("Booking…")
    expect(status()?.textContent).toContain("Booking…")
    await click(submitButton())
    expect(onSubmit).toHaveBeenCalledTimes(1)
    await act(async () => finish())
    expect(submitButton()?.getAttribute("aria-disabled")).toBeNull()
    expect(accessibleName(submitButton() as HTMLElement)).toBe("Book")
  })

  it("disables closed weekdays and days past maxDays", async () => {
    // 5 December 2026 is a Saturday; Sundays are closed.
    await render(<BookingWidget {...bookingProps({ maxDays: 3, closedWeekdays: [0] })} />)
    expect(day("2026-12-04")?.disabled).toBe(true)
    expect(day("2026-12-05")?.disabled).toBe(false)
    expect(day("2026-12-06")?.disabled).toBe(true)
    expect(day("2026-12-07")?.disabled).toBe(false)
    expect(day("2026-12-08")?.disabled).toBe(false)
    expect(day("2026-12-09")?.disabled).toBe(true)
  })

  it("keeps the result in a status region that is there from the start", async () => {
    await render(<BookingWidget {...bookingProps()} />)
    expect(status()).not.toBeNull()
    expect(status()?.textContent).toBe("")
  })

  it("labels every field and reads phone and email left to right", async () => {
    await render(<BookingWidget {...bookingProps()} />)
    for (const name of ["name", "email", "phone", "notes"]) {
      const field = $(`[name="${name}"]`)
      expect(field?.id, name).toBeTruthy()
      expect($(`label[for="${field?.id}"]`), name).not.toBeNull()
    }
    expect($('input[name="email"]')?.getAttribute("dir")).toBe("ltr")
    expect($('input[name="phone"]')?.getAttribute("dir")).toBe("ltr")
    expect($('input[name="email"]')?.getAttribute("autocomplete")).toBe("email")
    expect($('input[name="name"]')?.hasAttribute("required")).toBe(true)
    expect($('input[name="phone"]')?.hasAttribute("required")).toBe(false)
  })

  it("takes the calendar's direction and language from the page", async () => {
    document.documentElement.dir = "rtl"
    document.documentElement.lang = "ar"
    try {
      await render(<BookingWidget {...bookingProps()} />)
      const calendar = $('[data-slot="calendar"]')
      expect(calendar?.getAttribute("dir")).toBe("rtl")
      expect(calendar?.getAttribute("lang")).toBe("ar")
    } finally {
      document.documentElement.removeAttribute("dir")
      document.documentElement.removeAttribute("lang")
    }
  })
})

const contactLabels: ContactSectionProps["labels"] = {
  name: "Your name",
  email: "Email",
  message: "Message",
  submit: "Send",
  submitting: "Sending…",
  success: "Thanks, we'll be in touch.",
  error: "That didn't send. Please try again.",
  required: "Required",
  invalidEmail: "Enter an email address like name@example.com",
}

const contactProps = (overrides: Partial<ContactSectionProps> = {}): ContactSectionProps => ({
  title: "Get in touch",
  lede: "We reply within a day.",
  details: {
    address: "12 Harbour Street\nBristol",
    phone: "+44 117 496 0000",
    email: "hello@example.com",
    hours: ["Mon–Fri 8–6"],
  },
  onSubmit: vi.fn(async () => {}),
  labels: contactLabels,
  ...overrides,
})

const fillContact = async () => {
  await type('input[name="name"]', "Tom Reed")
  await type('input[name="email"]', "tom@example.com")
  await type('textarea[name="message"]', "Do you do evening sessions?")
}

describe("ContactSection", () => {
  it("checks the form itself, naming each empty or blank field and moving to the first", async () => {
    const onSubmit = vi.fn(async () => {})
    await render(<ContactSection {...contactProps({ onSubmit })} />)
    expect($<HTMLFormElement>("form")?.noValidate).toBe(true)
    await type('textarea[name="message"]', "   \n ")
    await click(submitButton())
    expect(onSubmit).not.toHaveBeenCalled()
    for (const selector of ['input[name="name"]', 'input[name="email"]', 'textarea[name="message"]']) {
      const field = $(selector)
      expect(field?.getAttribute("aria-invalid"), selector).toBe("true")
      expect(document.getElementById(field?.getAttribute("aria-describedby") ?? "")?.textContent, selector).toBe("Required")
    }
    expect(container.querySelectorAll('[role="alert"]')).toHaveLength(0)
    expect(document.activeElement).toBe($('input[name="name"]'))
    // Answering a field clears its error.
    await type('input[name="name"]', "Tom")
    expect($('input[name="name"]')?.getAttribute("aria-invalid")).toBeNull()
  })

  it("refuses an email address that isn't one", async () => {
    const onSubmit = vi.fn(async () => {})
    await render(<ContactSection {...contactProps({ onSubmit })} />)
    await fillContact()
    await type('input[name="email"]', "tom@")
    await click(submitButton())
    expect(onSubmit).not.toHaveBeenCalled()
    const email = $('input[name="email"]')
    expect(document.getElementById(email?.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      "Enter an email address like name@example.com",
    )
    expect(document.activeElement).toBe(email)
  })

  it("announces only the error of the field focus is already in", async () => {
    const onSubmit = vi.fn(async () => {})
    await render(<ContactSection {...contactProps({ onSubmit })} />)
    await type('input[name="name"]', "Tom Reed")
    await type('input[name="email"]', "tom@")
    const email = $('input[name="email"]')
    email?.focus()
    await act(async () => $<HTMLFormElement>("form")?.requestSubmit())
    expect(onSubmit).not.toHaveBeenCalled()
    const alerts = [...container.querySelectorAll('[role="alert"]')]
    expect(alerts).toHaveLength(1)
    expect(alerts[0].id).toBe(email?.getAttribute("aria-describedby"))
    // The empty message is shown too, but left for when focus reaches it.
    const message = $('textarea[name="message"]')
    expect(document.getElementById(message?.getAttribute("aria-describedby") ?? "")?.textContent).toBe("Required")
    expect(document.activeElement).toBe(email)
  })

  it("can't be sent before it hydrates, and posts rather than putting the details in the URL", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server")
    const server = renderToStaticMarkup(<ContactSection {...contactProps()} />)
    expect(server).toMatch(/<form\b[^>]*method="post"/)
    expect(server).not.toMatch(/<form\b[^>]*action=/)
    const button = /<button\b[^>]*type="submit"[^>]*>/.exec(server)?.[0] ?? ""
    expect(button).toContain('aria-disabled="true"')
    expect(button).toMatch(/\bdisabled=""/)
    await render(<ContactSection {...contactProps()} />)
    expect(submitButton()?.getAttribute("aria-disabled")).toBeNull()
  })

  it("keeps the honeypot out of the tab order and the accessibility tree", async () => {
    await render(<ContactSection {...contactProps()} />)
    const trap = $<HTMLInputElement>('input[name="website"]')
    expect(trap?.getAttribute("tabindex")).toBe("-1")
    expect(trap?.getAttribute("aria-hidden")).toBe("true")
    expect(trap?.getAttribute("autocomplete")).toBe("off")
    expect(trap?.closest(".sr-only")).not.toBeNull()
  })

  it("passes the honeypot value through so the server can reject bots", async () => {
    const onSubmit = vi.fn(async (_: ContactRequest) => {})
    await render(<ContactSection {...contactProps({ onSubmit })} />)
    await fillContact()
    await type('input[name="website"]', "https://spam.example")
    await click(submitButton())
    expect(onSubmit).toHaveBeenCalledWith({
      name: "Tom Reed",
      email: "tom@example.com",
      message: "Do you do evening sessions?",
      website: "https://spam.example",
    })
  })

  it("sends an empty honeypot for people, then says it's sent", async () => {
    const onSubmit = vi.fn(async (_: ContactRequest) => {})
    await render(<ContactSection {...contactProps({ onSubmit })} />)
    await fillContact()
    await click(submitButton())
    expect(onSubmit.mock.calls[0][0].website).toBe("")
    expect(status()?.textContent).toContain("Thanks, we'll be in touch.")
    expect($<HTMLTextAreaElement>('textarea[name="message"]')?.value).toBe("")
  })

  it("keeps the message after a failure and disables submit while sending", async () => {
    let fail = (_: Error) => {}
    const onSubmit = vi.fn(() => new Promise<void>((_, reject) => (fail = reject)))
    await render(<ContactSection {...contactProps({ onSubmit })} />)
    await fillContact()
    await click(submitButton())
    expect(submitButton()?.getAttribute("aria-disabled")).toBe("true")
    expect(accessibleName(submitButton() as HTMLElement)).toBe("Sending…")
    await click(submitButton())
    expect(onSubmit).toHaveBeenCalledTimes(1)
    await act(async () => fail(new Error("offline")))
    expect(status()?.textContent).toContain("That didn't send. Please try again.")
    expect($<HTMLTextAreaElement>('textarea[name="message"]')?.value).toBe("Do you do evening sessions?")
    expect(submitButton()?.getAttribute("aria-disabled")).toBeNull()
  })

  it("sets the contact details in an address, with phone and email as links", async () => {
    await render(<ContactSection {...contactProps()} />)
    const address = $("address")
    expect(address?.textContent).toContain("12 Harbour Street")
    expect(address?.querySelector('a[href="tel:+441174960000"]')?.textContent).toBe("+44 117 496 0000")
    expect(address?.querySelector('a[href="mailto:hello@example.com"]')).not.toBeNull()
    expect(address?.textContent).toContain("Mon–Fri 8–6")
    expect($("h2")?.textContent).toBe("Get in touch")
  })

  it("leaves the address out without details, and nests under a heading when asked", async () => {
    await render(<ContactSection {...contactProps({ details: undefined, headingLevel: 3 })} />)
    expect($("address")).toBeNull()
    expect($("h3")?.textContent).toBe("Get in touch")
    expect($("h2")).toBeNull()
  })

  it("labels every field and marks them required", async () => {
    await render(<ContactSection {...contactProps()} />)
    for (const name of ["name", "email", "message"]) {
      const field = $(`[name="${name}"]`)
      expect($(`label[for="${field?.id}"]`), name).not.toBeNull()
      expect(field?.hasAttribute("required"), name).toBe(true)
    }
    expect(status()).not.toBeNull()
  })
})
