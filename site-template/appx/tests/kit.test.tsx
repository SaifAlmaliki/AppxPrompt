import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Field } from "@/components/ui/field"
import { ImagePlaceholder } from "@/components/ui/image-placeholder"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { NativeSelect } from "@/components/ui/native-select"
import { SectionHeading } from "@/components/ui/section-heading"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { SkipLink } from "@/components/ui/skip-link"
import { Textarea } from "@/components/ui/textarea"
import { ThemeProvider } from "@/components/ui/theme-provider"
import { ThemeToggle } from "@/components/ui/theme-toggle"

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}))

const html = (node: ReactNode) => renderToStaticMarkup(node)

describe("Field", () => {
  it("labels the control and describes it with the hint and the error", () => {
    expect(
      html(
        <Field id="email" label="Email" hint="We reply within a day" error="Enter an email">
          {(c) => <Input {...c} />}
        </Field>,
      ),
    ).toMatch(/<label[^>]*for="email"[\s\S]*aria-describedby="email-hint email-error"[\s\S]*aria-invalid="true"/)
  })

  it("renders the hint and the error with their ids, the error as an alert", () => {
    const out = html(
      <Field id="email" label="Email" hint="We reply within a day" error="Enter an email">
        {(c) => <Input {...c} />}
      </Field>,
    )
    expect(out).toMatch(/id="email-hint"[^>]*>We reply within a day</)
    expect(out).toMatch(/<p[^>]*id="email-error"[^>]*role="alert"|<p[^>]*role="alert"[^>]*id="email-error"/)
  })

  it("leaves the announcing to the form when told, still describing the control with the error", () => {
    const out = html(
      <Field id="email" label="Email" error="Enter an email" announce={false}>
        {(c) => <Input {...c} />}
      </Field>,
    )
    expect(out).not.toContain('role="alert"')
    expect(out).toMatch(/<p[^>]*id="email-error"[^>]*>Enter an email</)
    expect(out).toMatch(
      /aria-describedby="email-error"[^>]*aria-invalid="true"|aria-invalid="true"[^>]*aria-describedby="email-error"/,
    )
  })

  it("leaves a plain field undescribed and valid", () => {
    const out = html(
      <Field id="name" label="Name">
        {(c) => <Input {...c} />}
      </Field>,
    )
    expect(out).not.toContain("aria-describedby=")
    expect(out).not.toContain("aria-invalid=")
    expect(out).not.toContain('role="alert"')
  })

  it("passes required to the control", () => {
    expect(
      html(
        <Field id="name" label="Name" required>
          {(c) => <Input {...c} />}
        </Field>,
      ),
    ).toMatch(/<input[^>]*required=""/)
  })
})

describe("SectionHeading", () => {
  it("renders the heading level asked for", () => {
    expect(html(<SectionHeading title="Services" level={3} />)).toMatch(/^<div[^>]*><h3/)
    expect(html(<SectionHeading title="Services" />)).toMatch(/<h2[^>]*>Services<\/h2>/)
    expect(html(<SectionHeading title="Services" level={1} />)).toMatch(/<h1/)
  })

  it("adds the eyebrow and the lede, and can centre", () => {
    const out = html(<SectionHeading eyebrow="What we do" title="Services" lede="Care that fits" align="center" />)
    expect(out).toContain("What we do")
    expect(out).toContain("Care that fits")
    expect(out).toContain("text-center")
  })
})

describe("Button", () => {
  it("is a plain button unless told otherwise", () => {
    expect(html(<Button>Book</Button>)).toMatch(/^<button[^>]*type="button"/)
    expect(html(<Button type="submit">Send</Button>)).toMatch(/^<button[^>]*type="submit"/)
  })

  it("puts its look on the child with asChild, without a button type", () => {
    const out = html(
      <Button asChild>
        <a href="/book">Book</a>
      </Button>,
    )
    expect(out).toMatch(/^<a[^>]*href="\/book"/)
    expect(out).not.toContain("type=")
    expect(out).toContain("h-11")
  })

  it("has a 44 px icon size", () => {
    expect(html(<Button size="icon" aria-label="Menu" />)).toContain("size-11")
  })
})

describe("ThemeToggle", () => {
  it("is a toggle button with the same markup before and after the theme is known", () => {
    const out = html(<ThemeToggle label="Dark mode" />)
    expect(out).toMatch(/aria-pressed=/)
    expect(out).toMatch(/aria-pressed="false"/)
    expect(out).toContain('aria-label="Dark mode"')
    expect(out).toMatch(/^<button[^>]*type="button"/)
    expect(
      html(
        <ThemeProvider attribute="class" defaultTheme="dark" enableSystem={false}>
          <ThemeToggle label="Dark mode" />
        </ThemeProvider>,
      ),
    ).toContain(out)
  })
})

describe("the other kit pieces", () => {
  it("SkipLink links to the target", () => {
    expect(html(<SkipLink href="#main">Skip to content</SkipLink>)).toMatch(/^<a[^>]*href="#main"[^>]*>Skip to content<\/a>$/)
  })

  it("ImagePlaceholder is hidden from assistive tech and keeps its ratio", () => {
    const out = html(<ImagePlaceholder ratio="4/3" label="Studio" />)
    expect(out).toMatch(/aria-hidden="true"/)
    expect(out).toContain("aspect-4/3")
  })

  it("Checkbox is a checkbox", () => {
    expect(html(<Checkbox id="terms" />)).toMatch(/role="checkbox"/)
  })

  it("NativeSelect is a select with its options", () => {
    const out = html(
      <NativeSelect id="time" defaultValue="b">
        <option value="a">Morning</option>
        <option value="b">Afternoon</option>
      </NativeSelect>,
    )
    expect(out).toMatch(/<select[^>]*id="time"/)
    expect(out).toContain("Afternoon")
  })

  it("Input and Textarea take a direction from what's typed, emails stay left-to-right", () => {
    expect(html(<Input id="n" />)).toContain('dir="auto"')
    expect(html(<Input id="e" type="email" />)).toContain('dir="ltr"')
    expect(html(<Input id="e" dir="rtl" />)).toContain('dir="rtl"')
    expect(html(<Textarea id="m" />)).toContain('dir="auto"')
  })

  it("Accordion renders its trigger as a collapsed button", () => {
    const out = html(
      <Accordion type="single" collapsible>
        <AccordionItem value="a">
          <AccordionTrigger>Question</AccordionTrigger>
          <AccordionContent>Answer</AccordionContent>
        </AccordionItem>
      </Accordion>,
    )
    expect(out).toMatch(/<h3[^>]*>\s*<button[^>]*aria-expanded="false"/)
  })

  it("Calendar passes the reading direction to the grid", () => {
    const out = html(<Calendar dir="rtl" mode="single" defaultMonth={new Date(2026, 0, 1)} />)
    expect(out).toMatch(/dir="rtl"/)
  })

  // DayPicker's default nav always draws previous ← and next →, whatever `dir` is; the "around" layout flips them itself.
  const navButton = (out: string, which: "previous" | "next") =>
    new RegExp(`<button[^>]*class="[^"]*rdp-button_${which}[^"]*"`).exec(out)?.[0] ?? ""

  it("Calendar points the month arrows the reading way in right-to-left", () => {
    const rtl = html(<Calendar dir="rtl" mode="single" defaultMonth={new Date(2026, 0, 1)} />)
    expect(navButton(rtl, "previous")).toContain("[&amp;&gt;svg]:-scale-x-100")
    expect(navButton(rtl, "next")).toContain("[&amp;&gt;svg]:-scale-x-100")
    const ltr = html(<Calendar dir="ltr" mode="single" defaultMonth={new Date(2026, 0, 1)} />)
    expect(navButton(ltr, "previous")).not.toBe("")
    expect(navButton(ltr, "previous")).not.toContain("-scale-x-100")
    const around = html(<Calendar dir="rtl" navLayout="around" mode="single" defaultMonth={new Date(2026, 0, 1)} />)
    expect(navButton(around, "previous")).not.toBe("")
    expect(navButton(around, "previous")).not.toContain("-scale-x-100")
  })

  it("Calendar's month and year dropdowns are 44 px targets", () => {
    const out = html(
      <Calendar
        dir="ltr"
        mode="single"
        captionLayout="dropdown"
        startMonth={new Date(2025, 0, 1)}
        endMonth={new Date(2027, 11, 1)}
        defaultMonth={new Date(2026, 0, 1)}
      />,
    )
    const labels = [...out.matchAll(/class="([^"]*rdp-caption_label[^"]*)"/g)].map((m) => m[1])
    expect(labels).toHaveLength(2)
    for (const label of labels) expect(label).toMatch(/\bh-11\b/)
    expect(out).not.toMatch(/class="[^"]*\bh-10\b/)
  })

  it("AccordionTrigger takes a heading level", () => {
    const item = (level?: 2 | 3 | 4) =>
      html(
        <Accordion type="single" collapsible>
          <AccordionItem value="a">
            <AccordionTrigger level={level}>Question</AccordionTrigger>
            <AccordionContent>Answer</AccordionContent>
          </AccordionItem>
        </Accordion>,
      )
    expect(item(2)).toMatch(/<h2[^>]*>\s*<button[^>]*aria-expanded="false"/)
    expect(item(4)).toMatch(/<h4[^>]*>\s*<button/)
    expect(item()).toMatch(/<h3[^>]*>\s*<button/)
  })

  it("Card, Badge, Label, Separator and Skeleton render", () => {
    const out = html(
      <Card>
        <CardHeader>
          <CardTitle>Massage</CardTitle>
          <CardDescription>60 minutes</CardDescription>
        </CardHeader>
        <CardContent>
          <Badge>New</Badge>
          <Label htmlFor="x">Label</Label>
          <Separator />
          <Skeleton className="h-4" />
        </CardContent>
        <CardFooter />
      </Card>,
    )
    expect(out).toMatch(/<h3[^>]*>Massage<\/h3>/)
    expect(out).toMatch(/<label[^>]*for="x"/)
    expect(out).toContain('role="none"')
  })
})
