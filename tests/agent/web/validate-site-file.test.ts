import { readdirSync, readFileSync } from "node:fs"

import { parse } from "@babel/parser"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  BADGE_PROBLEM,
  packageOf,
  scannedForTokens,
  siteFileCheck,
  siteFileKind,
  siteFileProblems,
} from "@/lib/agent/web/validate-site-file"
import type { SiteFile } from "@/lib/generated-site/files"
import { SITE_TOOLING_PACKAGES } from "@/lib/generated-site/packages"
import { samplePlan, sampleSiteFiles } from "@/lib/generated-site/sample-site"
import { SECTION_LIBRARY, SITE_SECTION_FILES, SITE_TEMPLATE_EXPORTS, SITE_UI_KIT_FILES } from "@/lib/generated-site/sections"
import type { SitePlan } from "@/lib/site-protocol"

import { sitePlanFixture } from "./fixtures"

// The fixture plus a signed-in page (refused at plan time for now, but checked for Phase 5) and one component.
const base = sitePlanFixture()
const plan: SitePlan = {
  ...base,
  pages: [
    ...base.pages,
    {
      id: "account",
      name: "Account",
      path: "/account",
      purpose: "See your bookings",
      keyElements: ["bookings"],
      kind: "app",
      access: "signed-in",
    },
  ],
  components: [{ name: "ContactForm", feature: "contact", purpose: "The contact form" }],
}
const ctx = { plan, existing: [] as SiteFile[] }

const OPEN_GRAPH = `openGraph: {
    title: "Harbour Physio",
    description: "Sports and spinal physiotherapy in Leith.",
    siteName: siteConfig.name,
    type: "website",
    locale: "en_US",
    images: [{ url: "/opengraph-image", width: 1200, height: 630, alt: siteConfig.name }],
  },`

const PAGE_IMPORTS = `import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";

import { HeroStatement } from "@/components/sections/hero-statement";
import { Pricing } from "@/components/sections/pricing";
import { Button } from "@/components/ui/button";
import { SectionHeading } from "@/components/ui/section-heading";
import { siteConfig } from "@/lib/site-config";
import { cn } from "@/lib/utils";`

/** The home page, with `snippet` as one more import line or as JSX after its hero. */
function page(snippet: string): SiteFile {
  const isImport = /^(?:import|export) /.test(snippet)
  return {
    path: "app/(marketing)/page.tsx",
    content: `${PAGE_IMPORTS}
${isImport ? snippet : ""}

export const metadata: Metadata = {
  description: "Sports and spinal physiotherapy in Leith.",
  ${OPEN_GRAPH}
};

export default function HomePage() {
  return (
    <>
      <HeroStatement title="Physiotherapy in Leith" />
      ${isImport ? "" : snippet}
    </>
  );
}
`,
  }
}

function signedInPage(metadata: string): SiteFile {
  return {
    path: "app/(app)/account/page.tsx",
    content: `import { SignedInOnly } from "@/components/appx/signed-in-only";
import { HeroStatement } from "@/components/sections/hero-statement";

${metadata};

export default function AccountPage() {
  return (
    <SignedInOnly>
      <HeroStatement title="Your account" />
    </SignedInOnly>
  );
}
`,
  }
}

function ownerPage(body: string): SiteFile {
  return {
    path: "app/(admin)/admin/page.tsx",
    content: `import { SectionHeading } from "@/components/ui/section-heading";

export const metadata = { title: "Admin" };

export default function AdminPage() {
  return (
    <section className="container py-16">
      ${body}
    </section>
  );
}
`,
  }
}

function component(snippet: string, body = "<p>Write to us</p>"): SiteFile {
  return {
    path: "components/contact/contact-form.tsx",
    content: `${snippet}

export function ContactForm() {
  return ${body};
}
`,
  }
}

const clientComponent = (snippet: string, body?: string) => component(`"use client";\n\n${snippet}`, body)

const goodMarketingPage: SiteFile = {
  path: "app/(marketing)/services/page.tsx",
  content: `import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";

import { HeroSplit } from "@/components/sections/hero-split";
import { ServiceList } from "@/components/sections/service-list";
import type { NavLink } from "@/components/sections/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SectionHeading } from "@/components/ui/section-heading";
import { siteConfig } from "@/lib/site-config";
import { cn } from "@/lib/utils";

export const metadata: Metadata = {
  title: "Treatments",
  description: "Assessments and follow-up treatments at Harbour Physio in Leith.",
  ${OPEN_GRAPH}
};

const booking: NavLink = { label: "Book a first assessment", href: "/services" };

export default function TreatmentsPage() {
  return (
    <>
      <HeroSplit
        title="Treatments for runners and desk workers"
        lede="Sixty minutes to find the cause, then a plan you can follow at home."
        primary={booking}
        image={{ src: "/clinic.jpg", alt: "A physiotherapist guiding a runner through a knee stretch", width: 1200, height: 900 }}
      />
      <ServiceList
        title="Prices"
        services={[{ name: "First assessment", description: "Questions, tests and a plan.", price: "£65", duration: "60 min" }]}
      />
      <section className="container py-16 md:py-24">
        <SectionHeading title="How a visit goes" lede="Call #1 is a short chat on the phone." />
        <div className="mt-8 grid gap-6 md:grid-cols-2">
          <Card className="shadow-card">
            <CardHeader>
              <CardTitle>The first visit</CardTitle>
            </CardHeader>
            <CardContent className="text-muted-foreground">We start at the left entrance.</CardContent>
          </Card>
        </div>
        <Image
          src="/room.jpg"
          alt="The treatment room"
          width={1200}
          height={900}
          sizes="(min-width: 768px) 50vw, 100vw"
          className="mt-8 w-full rounded-lg md:w-[640px]"
        />
        <div className="mt-8 flex flex-wrap gap-x-4 gap-y-2 text-start">
          <Link
            href="/"
            className={cn(
              "inline-flex min-h-11 items-center ps-2 text-primary underline-offset-4 hover:underline",
              "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
            )}
          >
            Back to the home page
          </Link>
          <a href="tel:+441315550100" className="inline-flex min-h-11 items-center">
            Call the clinic
          </a>
          <Button asChild size="lg">
            <Link href="/services">Book a first assessment</Link>
          </Button>
        </div>
      </section>
    </>
  );
}
`,
}

const marketingPageWithoutOpenGraph: SiteFile = {
  path: "app/(marketing)/services/page.tsx",
  content: `import { HeroStatement } from "@/components/sections/hero-statement";

export const metadata = { title: "Treatments", description: "Assessments and treatments in Leith." };

export default function TreatmentsPage() {
  return <HeroStatement title="Treatments" />;
}
`,
}

const fatal = (file: SiteFile, context = ctx) => siteFileCheck(file, context).fatal
const style = (file: SiteFile, context = ctx) => siteFileCheck(file, context).style
const styleText = (file: SiteFile, context = ctx) => style(file, context).join("\n")

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("the brief's cases", () => {
  it("passes a good marketing page", () => {
    expect(siteFileProblems(goodMarketingPage, ctx)).toEqual([])
  })

  it("refuses paths that aren't the agent's", () => {
    expect(siteFileCheck({ path: "app/globals.css", content: "x" }, ctx).fatal[0]).toMatch(/can't edit/)
    expect(siteFileCheck({ path: "proxy.ts", content: "x" }, ctx).fatal).not.toEqual([])
  })

  it("refuses a file that has the preview's source stamps, which only the VM's copy may have", () => {
    const stamped = { ...goodMarketingPage, content: goodMarketingPage.content.replace("<section", '<section data-af-source="x:1:section"') }
    expect(stamped.content).not.toBe(goodMarketingPage.content)
    expect(fatal(stamped)).toEqual([expect.stringMatching(/data-af-source/)])
  })

  it("refuses a file that touches the published site's badge, which only publishing adds", () => {
    for (const code of [
      '<style>{".appx-badge { display: none }"}</style>',
      'document.querySelector("a[href*=\'ref=badge\']")?.remove()',
      "AppxBadge",
      "Made with AppxPrompt",
      "صُنع باستخدام AppxPrompt",
      "z-[2147483000]",
    ]) {
      const tampered = { ...goodMarketingPage, content: goodMarketingPage.content.replace("</section>", `<p>{${JSON.stringify(code)}}</p></section>`) }
      expect(tampered.content, code).not.toBe(goodMarketingPage.content)
      expect(fatal(tampered), code).toContain(BADGE_PROBLEM)
    }
    expect(fatal(goodMarketingPage)).not.toContain(BADGE_PROBLEM)
  })

  it("checks imports", () => {
    expect(fatal(page(`import fs from "node:fs"`))[0]).toMatch(/node:fs/)
    expect(fatal(page(`import x from "left-pad"`))[0]).toMatch(/left-pad/)
    expect(fatal(page(`import { z } from "zod"`))).toEqual([])
    expect(fatal(clientComponent(`import { env } from "@/lib/env"`))[0]).toMatch(/client/)
    expect(fatal(page(`import { Hero } from "@/components/sections/nope"`))[0]).toMatch(/doesn't exist/)
  })

  it("checks style", () => {
    expect(style(page(`<div className="bg-blue-500" />`))[0]).toMatch(/token/)
    expect(styleText(page(`<h1>A</h1><h1>B</h1>`))).toMatch(/one h1/)
    expect(styleText(page(`<h1>A</h1><h3>B</h3>`))).toMatch(/skips/)
    expect(styleText(page(`<Image src="/a.jpg" width={1} height={1} />`))).toMatch(/alt/)
    expect(styleText(marketingPageWithoutOpenGraph)).toMatch(/openGraph/)
    expect(styleText(page(`<div onClick={f}>x</div>`))).toMatch(/button/)
    expect(styleText(page(`<div className="w-[720px]" />`))).toMatch(/360/)
    expect(style(page(`<div className="md:w-[720px]" />`))).toEqual([])
    expect(style(page(`<p>Unlock your potential 🚀</p>`))).toHaveLength(2)
    expect(styleText(page(`<div className="backdrop-blur-md" />`))).toMatch(/glass/)
    expect(styleText(page(`<div className="ml-4 text-left" />`))).toMatch(/ms-4/)
    expect(styleText(page(`<div className={cn("pr-2", x)} />`))).toMatch(/pe-/)
    expect(style(page(`<p>Call #123, the left entrance, bg-blue-500 in our brochure</p>`))).toEqual([])
    expect(styleText(page(`<Pricing title="Plans" tiers={[{ ...tier, highlighted: true }]} />`))).toMatch(/highlightLabel/)
    expect(style(page(`<Pricing title="Plans" highlightLabel="Most popular" tiers={[{ ...tier, highlighted: true }]} />`))).toEqual([])
    expect(styleText(signedInPage(`export const metadata = { title: "Account" }`))).toMatch(/index: false/)
    expect(style(signedInPage(`export const metadata = { title: "Account", robots: { index: false, follow: false } }`))).toEqual([])
  })

  it("knows which files a whole-tree token scan reads", () => {
    for (const p of ["lib/site-config.ts", "lib/backend/seed.ts", "lib/schemas/booking.ts"]) expect(scannedForTokens(p)).toBe(false)
    expect(scannedForTokens("app/(marketing)/page.tsx")).toBe(true)
    expect(scannedForTokens("lib/backend/index.ts")).toBe(true)
  })

  it("names packages", () => {
    expect(packageOf("@radix-ui/react-slot/dist")).toBe("@radix-ui/react-slot")
    expect(packageOf("next/link")).toBe("next")
    expect(packageOf("zod")).toBe("zod")
  })

  it("lists the kit's and the sections' files", () => {
    expect([...SITE_UI_KIT_FILES].sort()).toEqual(
      readdirSync("site-template/components/ui")
        .map((f) => `components/ui/${f}`)
        .sort(),
    )
    expect([...SITE_SECTION_FILES].sort()).toEqual(
      readdirSync("site-template/components/sections")
        .map((f) => `components/sections/${f}`)
        .sort(),
    )
  })

  it("lists the template's dev tools", () => {
    const pkg = JSON.parse(readFileSync("site-template/package.json", "utf8"))
    expect([...SITE_TOOLING_PACKAGES].sort()).toEqual(Object.keys(pkg.devDependencies).sort())
  })
})

describe("siteFileKind", () => {
  it("names the plan's pages and components", () => {
    expect(siteFileKind("app/(marketing)/page.tsx", plan)).toBe("page")
    expect(siteFileKind("app/(admin)/admin/page.tsx", plan)).toBe("page")
    expect(siteFileKind("components/contact/contact-form.tsx", plan)).toBe("component")
  })

  it("is null for anything else", () => {
    expect(siteFileKind("app/(marketing)/about/page.tsx", plan)).toBeNull()
    expect(siteFileKind("app/(marketing)/layout.tsx", plan)).toBeNull()
    expect(siteFileKind("components/ui/button.tsx", plan)).toBeNull()
    expect(siteFileKind("components/contact/other.tsx", plan)).toBeNull()
    expect(siteFileKind("lib/site-config.ts", plan)).toBeNull()
  })
})

describe("fatal problems", () => {
  it("refuses template-owned, generated and unplanned paths", () => {
    expect(fatal({ path: "components/ui/button.tsx", content: "x" })[0]).toMatch(/can't edit.*template/)
    expect(fatal({ path: "app/(marketing)/layout.tsx", content: "x" })[0]).toMatch(/can't edit.*generated/)
    expect(fatal({ path: "lib/backend/index.ts", content: "x" })[0]).toMatch(/generated/)
    expect(fatal({ path: "app/(marketing)/about/page.tsx", content: "x" })[0]).toMatch(/isn't one of the plan's/)
    expect(fatal({ path: "../escape.tsx", content: "x" })).toHaveLength(1)
  })

  it("refuses a file that doesn't parse", () => {
    expect(fatal({ path: "app/(marketing)/page.tsx", content: "export default function P( {" })[0]).toMatch(/doesn't parse/)
  })

  it("needs a page's default export", () => {
    const content = page("<p>x</p>").content.replace("export default function HomePage", "function HomePage")
    expect(fatal({ path: "app/(marketing)/page.tsx", content })[0]).toMatch(/default export/)
  })

  it("needs a component's named export", () => {
    expect(fatal(component("")).join()).toBe("")
    expect(fatal({ path: "components/contact/contact-form.tsx", content: "export function Other() { return null }" })[0]).toMatch(
      /named export ContactForm/,
    )
    expect(fatal({ path: "components/contact/contact-form.tsx", content: "function ContactForm() { return null }\nexport { ContactForm }" })).toEqual(
      [],
    )
    expect(fatal({ path: "components/contact/contact-form.tsx", content: "export const ContactForm = () => null" })).toEqual([])
  })

  it("refuses dev tools, and packages the site doesn't have", () => {
    expect(fatal(page(`import ts from "typescript"`))[0]).toMatch(/typescript is a dev tool/)
    expect(fatal(page(`import { it } from "vitest"`))[0]).toMatch(/vitest is a dev tool/)
    expect(fatal(page(`import type { Node } from "@types/node"`))[0]).toMatch(/dev tool/)
    expect(fatal(page(`import fs from "fs"`))[0]).toMatch(/isn't one of the site's packages/)
    expect(fatal(page(`export * from "axios"`))[0]).toMatch(/axios/)
    expect(fatal(page(`import { format } from "date-fns"`))).toEqual([])
    expect(fatal(page(`import { Slot } from "radix-ui"`))).toEqual([])
  })

  it("refuses relative imports", () => {
    expect(fatal(page(`import { x } from "./x"`))[0]).toMatch(/relative/)
    expect(fatal(page(`import { x } from "../lib/utils"`))[0]).toMatch(/relative/)
  })

  it("resolves @/ imports among the site's files", () => {
    expect(fatal(page(`import type { NavLink } from "@/components/sections/types"`))).toEqual([])
    expect(fatal(page(`import { SubmitButton } from "@/components/sections/form-parts"`))).toEqual([])
    expect(fatal(page(`import { Card } from "@/components/ui/card"`))).toEqual([])
    expect(fatal(page(`import type { Service } from "@/lib/types"`))).toEqual([])
    expect(fatal(page(`import { serviceSchema } from "@/lib/schemas/services"`))).toEqual([])
    expect(fatal(page(`import { useCollection } from "@/lib/backend"`))).toEqual([])
    expect(fatal(page(`import { ContactForm } from "@/components/contact/contact-form"`))[0]).toMatch(/doesn't exist/)
    const existing = [{ path: "components/contact/contact-form.tsx", content: "export function ContactForm() {}" }]
    expect(fatal(page(`import { ContactForm } from "@/components/contact/contact-form"`), { plan, existing })).toEqual([])
    expect(fatal(page(`import { x } from "@/lib/nope"`))[0]).toMatch(/@\/lib\/nope/)
  })

  it("keeps server-only code out of client components", () => {
    expect(fatal(clientComponent(`import "server-only"`))[0]).toMatch(/client component/)
    expect(fatal(clientComponent(`import { fetchWithTimeout } from "@/server/http"`))[0]).toMatch(/client component/)
    expect(fatal(clientComponent(`import { data } from "@/server/data"`))[0]).toMatch(/client component/)
    expect(fatal(clientComponent(`import { useCollection } from "@/lib/backend"`))).toEqual([])
    expect(fatal(clientComponent(`import { siteConfig } from "@/lib/site-config"`))).toEqual([])
    // A server component may hold server-only code, but settings are read only in server/ and app/api/.
    expect(fatal(component(`import { env } from "@/lib/env"`))).toEqual([expect.stringMatching(/^Read settings only in server code/)])
  })

  it("follows a client component's imports through the site's own files", () => {
    const existing = [{ path: "components/shared/keys.ts", content: `import { env } from "@/lib/env";\nexport const key = env.X;` }]
    expect(fatal(clientComponent(`import { key } from "@/components/shared/keys"`), { plan, existing })[0]).toMatch(/@\/lib\/env/)
  })

  it("keeps routes, their helpers, server/http and server/auth out of pages and components", () => {
    const helper = [{ path: "server/availability.ts", content: "export const openSlots = () => [];" }]
    const route = [{ path: "app/api/chat/route.ts", content: "export const POST = () => new Response();" }]
    for (const [code, existing] of [
      [`import { openSlots } from "@/server/availability"`, helper],
      [`import { POST } from "@/app/api/chat/route"`, route],
      [`import { requireCredential } from "@/server/http"`, []],
      [`import { requireCaller } from "@/server/auth"`, []],
    ] as const) {
      for (const file of [page(code), component(code)]) {
        const problems = fatal(file, { plan, existing: [...existing] })
        expect(problems, `${file.path}: ${code}`).toEqual([expect.stringMatching(/^It imports .*server code, which a page or component never imports/)])
      }
    }
    // A type is gone by build time, and pages read shared records through server/data as before.
    expect(fatal(page(`import type { Caller } from "@/server/auth"`))).toEqual([])
    expect(fatal(page(`import { data } from "@/server/data"`))).toEqual([])
    // From server/owner, a page only takes isOwnerSession.
    expect(fatal(page(`import { isOwnerSession } from "@/server/owner"`))).toEqual([])
    for (const code of [`import { signSiteToken } from "@/server/owner"`, `import * as owner from "@/server/owner"`, `export { OWNER_COOKIE } from "@/server/owner"`]) {
      expect(fatal(page(code)), code).toEqual([expect.stringMatching(/only takes isOwnerSession/)])
    }
    // @/lib/env keeps its own message.
    expect(fatal(page(`import { env } from "@/lib/env"`))).toEqual([expect.stringMatching(/^Read settings only in server code/)])
  })

  it("never lets a page or component read a credential from process.env", () => {
    const CREDENTIAL = "Pages never read credentials: call a server function instead."
    const body = (expression: string) => `<p>{String(${expression})}</p>`
    for (const code of [
      `process.env.OPENAI_API_KEY`,
      `process.env["OPENAI_API_KEY"]`,
      `process.env[\`OPENAI_API_KEY\`]`,
      `process?.env?.OPENAI_API_KEY`,
      `process.env[name]`,
      `process.env`,
      `Object.keys(process.env)`,
      `process["env"].STRIPE_SECRET_KEY`,
      `JSON.stringify(process.env)`,
    ]) {
      for (const file of [page(body(code)), component("const name = \"X\";", body(code)), clientComponent("const name = \"X\";", body(code))]) {
        expect(fatal(file), `${file.path}: ${code}`).toContain(CREDENTIAL)
      }
    }
    for (const code of [
      `const { OPENAI_API_KEY } = process.env;`,
      // Any destructuring takes process.env apart as a whole, so even NODE_ENV is read as process.env.NODE_ENV.
      `const { NODE_ENV } = process.env;`,
      `const { env } = process;`,
      `const { env: { OPENAI_API_KEY } } = process;`,
      `const p = process;`,
      `const all = { process };`,
    ]) {
      expect(fatal(component(code)), code).toContain(CREDENTIAL)
    }
  })

  it("lets a page read NODE_ENV and NEXT_PUBLIC_ settings, and mention process.env in words", () => {
    for (const code of [`process.env.NODE_ENV`, `process.env.NEXT_PUBLIC_SITE_NAME`, `process.env["NEXT_PUBLIC_X"]`, `process?.env?.NODE_ENV`]) {
      expect(fatal(page(`<p>{String(${code})}</p>`)), code).toEqual([])
      expect(fatal(clientComponent("", `<p>{String(${code})}</p>`)), code).toEqual([])
    }
    expect(fatal(component(`if (typeof process !== "undefined") console.log("server");`))).toEqual([])
    expect(fatal(component(`// Never read process.env.OPENAI_API_KEY here.\n/* process.env */`))).toEqual([])
    expect(fatal(page(`<p>{"Settings live in process.env.OPENAI_API_KEY on the server"}</p>`))).toEqual([])
    expect(fatal(page("<p>{`process.env.SECRET`}</p>"))).toEqual([])
  })

  it("follows a page's imports through the site's own files to server code", () => {
    const existing = [
      { path: "components/shared/slots.ts", content: `import { openSlots } from "@/server/availability";\nexport const slots = openSlots();` },
      { path: "server/availability.ts", content: "export const openSlots = () => [];" },
      { path: "components/shared/site-url.ts", content: `import { env } from "@/lib/env";\nexport const siteUrl = env.SITE_URL;` },
    ]
    expect(fatal(page(`import { slots } from "@/components/shared/slots"`), { plan, existing })).toEqual([
      expect.stringMatching(/server\/availability.*@\/components\/shared\/slots/),
    ])
    expect(fatal(page(`import { siteUrl } from "@/components/shared/site-url"`), { plan, existing })).toEqual([expect.stringMatching(/@\/lib\/env/)])
    // server/data is generated, so what it imports itself isn't followed.
    expect(fatal(page(`import { useCollection } from "@/lib/backend"`), { plan, existing })).toEqual([])
  })
})

describe("token checks", () => {
  it("reports literal colours on the attribute's line", () => {
    const problems = style(page(`<div\n        className="p-4 bg-blue-500"\n      />`))
    const line = page(`<div\n        className="p-4 bg-blue-500"\n      />`).content.split("\n").findIndex((l) => l.includes("bg-blue-500")) + 1
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(new RegExp(`^${line}: bg-blue-500 `))
  })

  it("checks style values, template literals and cva", () => {
    expect(styleText(page(`<div style={{ color: "#fff" }} />`))).toMatch(/#fff/)
    expect(styleText(page("<div className={`p-4 ${a ? \"text-white\" : \"\"}`} />"))).toMatch(/text-white/)
    expect(styleText(page(`<div className={clsx("bg-[#123456]")} />`))).toMatch(/bg-\[#123456\]/)
    expect(styleText(component(`const v = cva("p-2", { variants: { tone: { loud: "bg-red-500" } } })`))).toMatch(/bg-red-500/)
    expect(style(page(`<div className="bg-primary text-primary-foreground border-border" />`))).toEqual([])
  })

  it("reports cn() inside className once", () => {
    expect(style(page(`<div className={cn("bg-blue-500", x)} />`))).toHaveLength(1)
  })

  it("names the logical class for each physical one", () => {
    const text = styleText(page(`<div className="ml-4 text-left md:-mr-2 rounded-l-lg border-r space-x-4 float-right" />`))
    for (const logical of ["ms-4", "text-start", "md:-me-2", "rounded-s-lg", "border-e", "gap-x-4", "float-end"]) expect(text).toContain(logical)
    expect(style(page(`<div className="ms-4 pe-2 text-end rounded-lg border-s left-1/2" />`))).toEqual([])
  })

  it("reports font-[…] once, as a font", () => {
    const problems = style(page(`<p className="font-[Inter]">x</p>`))
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/font-display/)
    expect(style(page(`<p className="font-display font-sans">x</p>`))).toEqual([])
  })

  it("bans gradients and gradient text", () => {
    expect(styleText(page(`<div className="bg-linear-to-r" />`))).toMatch(/gradient/)
    expect(styleText(page(`<div className="bg-gradient-to-r" />`))).toMatch(/gradient/)
    expect(styleText(page(`<p className="bg-clip-text">x</p>`))).toMatch(/gradient text/)
  })
})

describe("fonts", () => {
  it("refuses fontFamily and next/font", () => {
    expect(styleText(page(`<p style={{ fontFamily: "Inter" }}>x</p>`))).toMatch(/fontFamily/)
    expect(styleText(page(`import { Inter } from "next/font/google"`))).toMatch(/next\/font/)
  })
})

describe("headings", () => {
  it("needs one h1 on a page", () => {
    const noHero = { path: "app/(marketing)/page.tsx", content: page("").content.replace(`<HeroStatement title="Physiotherapy in Leith" />`, "<h2>A</h2>") }
    expect(styleText(noHero)).toMatch(/no h1/)
    expect(styleText(page(`<HeroSplit title="Again" lede="x" primary={l} />`))).toMatch(/one h1/)
  })

  it("counts SectionHeading level={1} as the h1", () => {
    expect(style(ownerPage(`<SectionHeading level={1} title="Enquiries" /><h2>Today</h2>`))).toEqual([])
    expect(styleText(ownerPage(`<SectionHeading title="Enquiries" />`))).toMatch(/no h1/)
  })

  it("judges skips at sections' heading levels", () => {
    expect(style(page(`<Pricing title="Plans" tiers={[]} />`))).toEqual([])
    expect(styleText(page(`<Pricing title="Plans" tiers={[]} headingLevel={3} />`))).toMatch(/skips/)
    expect(style(page(`<SectionHeading title="A" /><Faq title="B" items={[]} headingLevel={3} />`))).toEqual([])
    expect(styleText(page(`<CardTitle>Alone</CardTitle>`))).toMatch(/skips/)
    expect(style(page(`<h2>A</h2><h3>B</h3><h2>C</h2>`))).toEqual([])
  })

  it("keeps h1s out of components", () => {
    expect(styleText(component("", "<h1>Hi</h1>"))).toMatch(/never renders an h1/)
    expect(styleText(component("", `<SectionHeading level={1} title="Hi" />`))).toMatch(/never renders an h1/)
    expect(style(component("", "<h3>Hi</h3>"))).toEqual([])
  })
})

describe("images", () => {
  it("needs alt on img and Image", () => {
    expect(styleText(page(`<img src="/a.jpg" />`))).toMatch(/alt/)
    expect(style(page(`<Image src="/a.jpg" alt="" width={1} height={1} />`))).toEqual([])
  })

  it("refuses remote images the site's config doesn't allow", () => {
    vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "https://ik.imagekit.io/demo")
    expect(styleText(page(`<Image src="https://images.example.com/a.jpg" alt="A room" width={1} height={1} />`))).toMatch(
      /images\.example\.com/,
    )
    expect(styleText(page(`<HeroSplit title="x" lede="y" primary={l} image={{ src: "https://images.example.com/a.jpg", alt: "", width: 1, height: 1 }} />`))).toMatch(
      /images\.example\.com/,
    )
    expect(style(page(`<Image src="https://ik.imagekit.io/demo/a.jpg" alt="A room" width={1} height={1} />`))).toEqual([])
  })
})

describe("metadata", () => {
  it("needs a marketing page's metadata", () => {
    const content = marketingPageWithoutOpenGraph.content.replace(/export const metadata[^\n]*\n/, "")
    expect(styleText({ path: marketingPageWithoutOpenGraph.path, content })).toMatch(/no metadata/)
    const titled = marketingPageWithoutOpenGraph.content.replace(`title: "Treatments", `, "")
    expect(styleText({ path: marketingPageWithoutOpenGraph.path, content: titled })).toMatch(/has no title or openGraph/)
  })

  it("lets the home page leave its title to the layout", () => {
    expect(styleText(page(""))).not.toMatch(/title/)
  })

  it("accepts generateMetadata", () => {
    const content = marketingPageWithoutOpenGraph.content.replace(
      /export const metadata[^\n]*\n/,
      "export async function generateMetadata() { return {} }\n",
    )
    expect(style({ path: marketingPageWithoutOpenGraph.path, content })).toEqual([])
  })

  it("refuses a page marked use client", () => {
    expect(styleText({ path: goodMarketingPage.path, content: `"use client";\n${goodMarketingPage.content}` })).toMatch(/Server Component/)
  })

  it("keeps signed-in pages out of search", () => {
    expect(styleText(signedInPage(`export const metadata = { title: "Account", robots: { index: true, follow: false } }`))).toMatch(
      /index: false/,
    )
    expect(styleText(signedInPage(`const x = 1`))).toMatch(/index: false/)
  })
})

describe("interactive elements", () => {
  it("allows onClick only on real controls and components", () => {
    expect(style(page(`<button type="button" onClick={f}>x</button><Button onClick={f}>y</Button>`))).toEqual([])
  })

  it("needs a's href, and Link for internal ones", () => {
    expect(styleText(page(`<a className="underline">x</a>`))).toMatch(/href/)
    expect(styleText(page(`<a href="/services">x</a>`))).toMatch(/Link/)
    expect(style(page(`<a href="mailto:hi@example.com">x</a><a href="https://example.com" rel="noopener noreferrer">y</a>`))).toEqual([])
  })

  it("keeps a focus style with outline-none", () => {
    expect(styleText(page(`<button type="button" className="min-h-11 outline-none">x</button>`))).toMatch(/focus-visible/)
    expect(style(page(`<button type="button" className="min-h-11 outline-none focus-visible:outline-2">x</button>`))).toEqual([])
  })

  it("keeps controls 44 px tall", () => {
    expect(styleText(page(`<button type="button" className="h-9">x</button>`))).toMatch(/44 px/)
    expect(styleText(page(`<Link href="/" className="h-8">x</Link>`))).toMatch(/44 px/)
    expect(style(page(`<button type="button" className="h-9 min-h-11">x</button>`))).toEqual([])
    expect(style(page(`<div className="h-9" />`))).toEqual([])
    // A kit component's sizing is the kit's.
    expect(style(page(`<Button className="h-9">x</Button>`))).toEqual([])
  })
})

describe("fixed widths", () => {
  it("refuses wide fixed widths without a breakpoint", () => {
    expect(styleText(page(`<div className="min-w-[400px]" />`))).toMatch(/360/)
    expect(styleText(page(`<div className="w-96" />`))).toMatch(/360/)
    expect(styleText(page(`<div className="hover:w-[720px]" />`))).toMatch(/360/)
    expect(styleText(page(`<div style={{ width: 720 }} />`))).toMatch(/360/)
    expect(styleText(page(`<div style={{ minWidth: "500px" }} />`))).toMatch(/360/)
    expect(style(page(`<div className="w-80 w-[360px] lg:w-96 md:hover:w-[900px]" style={{ width: 300 }} />`))).toEqual([])
  })
})

describe("copy", () => {
  it("refuses emoji and filler in text, but not symbols", () => {
    expect(styleText(page(`<HeroSplit title="Lorem ipsum" lede="x" primary={l} />`))).toMatch(/lorem ipsum/i)
    expect(style(page(`<p>© 2026 Harbour Physio™</p>`))).toEqual([])
  })
})

describe("types", () => {
  it("refuses any", () => {
    expect(styleText(component(`const a: any = 1`))).toMatch(/any/)
    expect(styleText(component(`const a = b as any`))).toMatch(/any/)
    expect(styleText(component(`const list: Array<any> = []`))).toMatch(/any/)
    expect(style(component(`const a: unknown = 1`))).toEqual([])
  })
})

describe("pricing", () => {
  it("reads tiers from a const in the file", () => {
    const tiers = `const tiers = [{ name: "A", highlighted: true }] as const`
    const file = (attrs: string) => ({
      path: "app/(marketing)/page.tsx",
      content: page(`<Pricing title="Plans" tiers={tiers} ${attrs} />`).content.replace("export const metadata", `${tiers};\n\nexport const metadata`),
    })
    expect(styleText(file(""))).toMatch(/highlightLabel/)
    expect(style(file(`highlightLabel="Most popular"`))).toEqual([])
  })
})

describe("imported names", () => {
  const withComponent = {
    plan,
    existing: [{ path: "components/contact/contact-form.tsx", content: "export type ContactFormProps = {};\nexport function ContactForm() {}" }],
  }

  it("refuses a default import of a file without a default export", () => {
    expect(fatal(page(`import HeroSplit from "@/components/sections/hero-split"`))).toEqual([
      "@/components/sections/hero-split has no default export; import { HeroSplit } from it.",
    ])
    expect(fatal(page(`import Form from "@/components/contact/contact-form"`), withComponent)[0]).toMatch(
      /no default export; import \{ ContactForm \}/,
    )
  })

  it("refuses names a file doesn't export", () => {
    expect(fatal(page(`import { CardBody } from "@/components/ui/card"`))[0]).toMatch(/has no export CardBody, so import one it has: Card, /)
    expect(fatal(page(`import type { Image } from "@/components/sections/types"`))[0]).toMatch(/no export Image/)
    expect(fatal(page(`import { ContactFrom } from "@/components/contact/contact-form"`), withComponent)[0]).toMatch(/no export ContactFrom/)
    expect(fatal(page(`import { sitConfig } from "@/lib/site-config"`))[0]).toMatch(/no export sitConfig/)
  })

  it("passes names the file has", () => {
    expect(fatal(page(`import { Card, CardTitle } from "@/components/ui/card"`))).toEqual([])
    expect(fatal(page(`import * as Cards from "@/components/ui/card"`))).toEqual([])
    expect(fatal(page(`import type { NavLink, SectionImage } from "@/components/sections/types"`))).toEqual([])
    expect(fatal(page(`import { type ContactFormProps, ContactForm as Form } from "@/components/contact/contact-form"`), withComponent)).toEqual([])
    expect(fatal(component(`import { siteConfig } from "@/lib/site-config"`))).toEqual([])
  })

  it("finds what the generated backend and SignedInOnly export", () => {
    expect(fatal(page(`import { BackendError, backend, getBackend, useCollection } from "@/lib/backend"`))).toEqual([])
    expect(fatal(page(`import { SignedInOnly } from "@/components/appx/signed-in-only"`))).toEqual([])
    expect(fatal(page(`import { describeList } from "@/lib/backend/list-state"`))).toEqual([])
    expect(fatal(page(`import { BackendError } from "@/lib/backend/types"`))).toEqual([])
    expect(fatal(page(`import { SignedIn } from "@/components/appx/signed-in-only"`))[0]).toMatch(/no export SignedIn, so import one it has: SignedInOnly/)
    expect(fatal(page(`import { getBackend } from "@/lib/backend/hooks"`))[0]).toMatch(/no export getBackend/)
  })

  it("doesn't judge a file whose exports can't be told", () => {
    const existing = [
      { path: "components/contact/contact-form.tsx", content: `export * from "@/components/ui/card";` },
      { path: "components/shared/broken.tsx", content: "export function (" },
    ]
    expect(fatal(page(`import { Anything } from "@/components/contact/contact-form"`), { plan, existing })).toEqual([])
    expect(fatal(page(`import Broken from "@/components/shared/broken"`), { plan, existing })).toEqual([])
  })

  it("keeps SITE_TEMPLATE_EXPORTS equal to the template's files", () => {
    const parsed: Record<string, string[]> = {}
    for (const dir of ["components/ui", "components/sections"]) {
      for (const name of readdirSync(`site-template/${dir}`)) {
        const program = parse(readFileSync(`site-template/${dir}/${name}`, "utf8"), { sourceType: "module", plugins: ["typescript", "jsx"] })
          .program
        const names: string[] = []
        for (const node of program.body) {
          if (node.type === "ExportDefaultDeclaration") names.push("default")
          if (node.type === "ExportAllDeclaration") names.push(`* from ${node.source.value}`)
          if (node.type !== "ExportNamedDeclaration") continue
          const declaration = node.declaration
          if (declaration && "id" in declaration && declaration.id?.type === "Identifier") names.push(declaration.id.name)
          if (declaration?.type === "VariableDeclaration") {
            for (const declarator of declaration.declarations) if (declarator.id.type === "Identifier") names.push(declarator.id.name)
          }
          for (const specifier of node.specifiers) {
            names.push(specifier.exported.type === "Identifier" ? specifier.exported.name : specifier.exported.value)
          }
        }
        parsed[`${dir}/${name}`] = names.sort()
      }
    }
    const listed = Object.fromEntries(Object.entries(SITE_TEMPLATE_EXPORTS).map(([path, names]) => [path, [...names].sort()]))
    expect(listed).toEqual(parsed)
  })
})

describe("page imports", () => {
  const existing = [{ path: "app/(marketing)/services/page.tsx", content: goodMarketingPage.content }]

  it("refuses importing a page", () => {
    const checked = siteFileCheck(page(`import TreatmentsPage from "@/app/(marketing)/services/page"`), { plan, existing })
    expect(checked.fatal).toEqual([])
    expect(checked.style.join()).toMatch(/pages aren't shared/)
  })

  it("passes importing a component", () => {
    const withComponent = [...existing, { path: "components/contact/contact-form.tsx", content: "export function ContactForm() {}" }]
    expect(style(page(`import { ContactForm } from "@/components/contact/contact-form"`), { plan, existing: withComponent })).toEqual([])
  })
})

describe("remote images beyond next/image's own check", () => {
  it("checks a plain img and an unoptimized Image against the CSP's hosts", () => {
    vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "https://ik.imagekit.io/demo")
    expect(styleText(page(`<img src="https://images.example.com/a.jpg" alt="A room" />`))).toMatch(/images\.example\.com/)
    expect(styleText(page(`<Image unoptimized src="https://images.example.com/a.jpg" alt="A room" width={1} height={1} />`))).toMatch(
      /images\.example\.com/,
    )
    expect(style(page(`<img src="https://ik.imagekit.io/demo/a.jpg" alt="A room" />`))).toEqual([])
    expect(style(page(`<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt="" />`))).toEqual([])
  })

  it("checks src only in objects passed as an image", () => {
    const remote = "https://images.example.com/a.jpg"
    expect(styleText(page(`<Gallery title="Rooms" images={[{ src: "${remote}", alt: "", width: 1, height: 1 }]} />`))).toMatch(/images\.example/)
    expect(styleText(page(`<Team title="Us" members={[{ name: "A", role: "B", image: { src: "${remote}", alt: "", width: 1, height: 1 } }]} />`))).toMatch(
      /images\.example/,
    )
    const typed = page("<p>x</p>").content.replace(
      "export const metadata",
      `const photo: SectionImage = { src: "${remote}", alt: "", width: 1, height: 1 };\n\nexport const metadata`,
    )
    expect(styleText({ path: "app/(marketing)/page.tsx", content: typed })).toMatch(/images\.example/)
    const named = page(`<HeroSplit title="x" lede="y" primary={l} image={photo} />`).content.replace(
      "export const metadata",
      `const photo = { src: "${remote}", alt: "", width: 1, height: 1 };\n\nexport const metadata`,
    )
    expect(styleText({ path: "app/(marketing)/page.tsx", content: named })).toMatch(/images\.example/)
    const other = page("<p>x</p>").content.replace("export const metadata", `const video = { src: "${remote}" };\n\nexport const metadata`)
    expect(style({ path: "app/(marketing)/page.tsx", content: other })).toEqual([])
  })
})

describe("class names as clsx keys", () => {
  it("checks the keys of cn and clsx objects", () => {
    expect(styleText(page(`<div className={cn("p-2", { "ml-2": active })} />`))).toMatch(/ms-2/)
    expect(styleText(component(`const classes = clsx({ "bg-blue-500": loud })`))).toMatch(/bg-blue-500/)
    expect(styleText(page(`<button type="button" className={cn({ "h-9": compact })}>x</button>`))).toMatch(/44 px/)
  })

  it("leaves cva's keys and ordinary objects alone", () => {
    expect(style(page(`<div className={cn("p-2", { "ms-2": active })} />`))).toEqual([])
    expect(style(component(`const v = cva("p-2", { variants: { tone: { "text-left": "p-1" } } })`))).toEqual([])
    expect(style(component(`const labels = { "ml-2": "x" }`))).toEqual([])
  })
})

describe("the sample site", () => {
  it.each(["en", "ar"] as const)("passes every page and component (%s)", (locale) => {
    const sample = samplePlan("Harbour Physio", { locale })
    const files = sampleSiteFiles("Harbour Physio", { locale })
    const written = files.filter((file) => siteFileKind(file.path, sample) !== null)
    expect(written).toHaveLength(7)
    for (const file of written) expect(siteFileProblems(file, { plan: sample, existing: files }), file.path).toEqual([])
  })
})

describe("the section library's heading levels", () => {
  it("match the template: heroes are h1s, the rest default to headingLevel 2", () => {
    for (const entry of SECTION_LIBRARY) {
      const source = readFileSync(`site-template/${entry.file}`, "utf8")
      if (entry.name.startsWith("Hero")) expect(source, entry.name).toMatch(/<h1\b/)
      else if (entry.props.includes("headingLevel?")) expect(source, entry.name).toMatch(/headingLevel = 2/)
    }
  })

  it("match the kit's heading parts: SectionHeading defaults to 2, CardTitle and AccordionTrigger to 3", () => {
    expect(readFileSync("site-template/components/ui/section-heading.tsx", "utf8")).toMatch(/level = 2,/)
    expect(readFileSync("site-template/components/ui/card.tsx", "utf8")).toMatch(/level = 3,/)
    expect(readFileSync("site-template/components/ui/accordion.tsx", "utf8")).toMatch(/level = 3,/)
  })
})
