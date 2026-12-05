import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { SiteHeader } from "@/components/sections/site-header"

vi.mock("next/navigation", () => ({ usePathname: () => "/" }))

// The real Sheet portals its content, which a server render never shows; this one renders it in place, so the menu's
// contents can be read.
vi.mock("@/components/ui/sheet", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>
  return {
    Sheet: Pass,
    SheetTrigger: Pass,
    SheetHeader: Pass,
    SheetFooter: Pass,
    SheetTitle: Pass,
    SheetContent: ({ children }: { children?: ReactNode }) => <div data-sheet="">{children}</div>,
  }
})

const labels = { menu: "Menu", closeMenu: "Close menu", primaryNav: "Main navigation", theme: "Dark mode" }
const many = Array.from({ length: 8 }, (_, i) => ({ label: `Page ${i + 1}`, href: `/page-${i + 1}` }))
const count = (text: string, part: string) => text.split(part).length - 1
// Nothing inside the menu renders a <div>, so its first </div> closes it.
const sheet = (markup: string) => /<div data-sheet="">[\s\S]*?<\/div>/.exec(markup)?.[0] ?? ""

describe("the header's menu", () => {
  it.each(["bar", "centered", "split"] as const)(
    "lists every link in the %s layout, however many the desktop shows",
    (variant) => {
      const out = html(
        <SiteHeader siteName="Physio" links={many} cta={{ label: "Book", href: "/book" }} variant={variant} labels={labels} />,
      )
      const menu = sheet(out)
      for (const link of many) expect(menu).toContain(`href="${link.href}"`)
      expect(menu).toMatch(/<nav[^>]*aria-label="Main navigation"/)
      expect(menu).toContain('href="/book"')
      expect(count(menu, "<a")).toBe(many.length + 1)
    },
  )
})

function html(node: ReactNode) {
  return renderToStaticMarkup(node)
}
