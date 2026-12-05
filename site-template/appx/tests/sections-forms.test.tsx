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

  it("refuses to submit without a name and email", async () => {
    const onSubmit = vi.fn(async () => {})
    await render(<BookingWidget {...bookingProps({ onSubmit })} />)
    await click($('input[type="radio"][value="assess"]'))
    await click(day("2026-12-07"))
    await click(time("09:00"))
    await click(submitButton())
    expect(onSubmit).not.toHaveBeenCalled()
    for (const name of ["name", "email"]) {
      const field = $<HTMLInputElement>(`input[name="${name}"]`)
      expect(field?.getAttribute("aria-invalid")).toBe("true")
      const error = document.getElementById(field?.getAttribute("aria-describedby") ?? "")
      expect(error?.textContent).toBe("Required")
      expect(error?.getAttribute("role")).toBe("alert")
    }
    expect(document.activeElement).toBe($('input[name="name"]'))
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
      idempotencyKey: expect.any(String),
    })
    expect(status()?.textContent).toContain("You're booked in.")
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
