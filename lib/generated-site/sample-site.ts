// A small starter website, written into a new website project until it has a design of its own.

import type { SiteFile } from "@/lib/generated-site/files"
import { isWebPlatform, type ProjectPlatform } from "@/lib/projects"

const GLOBALS_CSS = `@import "tailwindcss";

:root {
  --background: oklch(0.985 0.006 85);
  --foreground: oklch(0.23 0.02 250);
  --muted: oklch(0.96 0.01 85);
  --muted-foreground: oklch(0.48 0.02 250);
  --primary: oklch(0.44 0.08 180);
  --primary-foreground: oklch(0.985 0.006 85);
  --border: oklch(0.9 0.012 85);
}

@theme inline {
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-muted: var(--muted);
  --color-muted-foreground: var(--muted-foreground);
  --color-primary: var(--primary);
  --color-primary-foreground: var(--primary-foreground);
  --color-border: var(--border);
  --font-sans: ui-sans-serif, system-ui, sans-serif;
  --font-display: ui-serif, Georgia, Cambria, "Times New Roman", serif;
}
`

/** The files a new project starts with: the sample site for a website, nothing for a mobile app. */
export function newProjectSeed(platform: ProjectPlatform, title: string): SiteFile[] {
  return isWebPlatform(platform) ? sampleSiteFiles(title) : []
}

/** The sample site, with `siteName` written into its code only as an escaped string literal. */
export function sampleSiteFiles(siteName: string): SiteFile[] {
  const name = JSON.stringify(siteName)
  const titleTemplate = JSON.stringify(`%s · ${siteName}`)

  return [
    {
      path: "app/layout.tsx",
      content: `import type { Metadata } from "next";
import type { ReactNode } from "react";

import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";

import "./globals.css";

export const metadata: Metadata = {
  title: { default: ${name}, template: ${titleTemplate} },
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body className="flex min-h-dvh flex-col bg-background font-sans text-foreground antialiased">
        <SiteHeader />
        <main className="flex-1">{children}</main>
        <SiteFooter />
      </body>
    </html>
  );
}
`,
    },
    { path: "app/globals.css", content: GLOBALS_CSS },
    {
      path: "app/(marketing)/page.tsx",
      content: `import Link from "next/link";

const services = [
  {
    title: "First consultation",
    description: "An unhurried conversation to understand what you need and how we can help.",
  },
  {
    title: "A plan made for you",
    description: "Clear next steps built around your goals, your schedule and your budget.",
  },
  {
    title: "Ongoing support",
    description: "Regular check-ins and adjustments, so progress keeps moving the right way.",
  },
];

export default function HomePage() {
  return (
    <>
      <section className="mx-auto max-w-5xl px-6 py-24 sm:py-32">
        <p className="text-sm font-medium uppercase tracking-widest text-primary">Welcome</p>
        <h1 className="mt-4 max-w-3xl font-display text-5xl leading-tight tracking-tight sm:text-6xl">{${name}}</h1>
        <p className="mt-6 max-w-2xl text-lg text-muted-foreground">
          Thoughtful, personal service from people who care about getting it right.
        </p>
        <div className="mt-10 flex flex-wrap gap-4">
          <Link
            href="/about"
            className="rounded-full bg-primary px-6 py-3 text-sm font-medium text-primary-foreground transition hover:opacity-90"
          >
            Get to know us
          </Link>
        </div>
      </section>

      <section className="border-y border-border bg-muted">
        <div className="mx-auto max-w-5xl px-6 py-20">
          <h2 className="font-display text-3xl tracking-tight">What we offer</h2>
          <div className="mt-10 grid gap-10 sm:grid-cols-3">
            {services.map((service) => (
              <div key={service.title}>
                <h3 className="text-lg font-semibold">{service.title}</h3>
                <p className="mt-3 text-muted-foreground">{service.description}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-5xl px-6 py-24 text-center">
        <h2 className="font-display text-3xl tracking-tight sm:text-4xl">Ready when you are</h2>
        <p className="mx-auto mt-4 max-w-xl text-muted-foreground">
          Tell us a little about what you are looking for, and we will take it from there.
        </p>
        <Link
          href="/about"
          className="mt-8 inline-block rounded-full border border-border px-6 py-3 text-sm font-medium transition hover:bg-muted"
        >
          Get in touch
        </Link>
      </section>
    </>
  );
}
`,
    },
    {
      path: "app/(marketing)/about/page.tsx",
      content: `import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "About",
};

export default function AboutPage() {
  return (
    <section className="mx-auto max-w-3xl px-6 py-24">
      <p className="text-sm font-medium uppercase tracking-widest text-primary">About</p>
      <h1 className="mt-4 font-display text-4xl tracking-tight sm:text-5xl">{${name}}</h1>
      <div className="mt-8 space-y-6 text-lg text-muted-foreground">
        <p>We started with a simple idea: everyone deserves care that is attentive, honest and easy to arrange.</p>
        <p>
          Every visit begins by listening. From there we work alongside you, explain each step, and keep things
          moving at a pace that suits you.
        </p>
      </div>
    </section>
  );
}
`,
    },
    {
      path: "components/site-header.tsx",
      content: `import Link from "next/link";

export function SiteHeader() {
  return (
    <header className="border-b border-border">
      <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-5">
        <Link href="/" className="font-display text-lg tracking-tight">
          {${name}}
        </Link>
        <nav className="flex gap-6 text-sm text-muted-foreground">
          <Link href="/" className="transition hover:text-foreground">
            Home
          </Link>
          <Link href="/about" className="transition hover:text-foreground">
            About
          </Link>
        </nav>
      </div>
    </header>
  );
}
`,
    },
    {
      path: "components/site-footer.tsx",
      content: `export function SiteFooter() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex max-w-5xl flex-col gap-2 px-6 py-10 text-sm text-muted-foreground sm:flex-row sm:justify-between">
        <p>
          © {new Date().getFullYear()} {${name}}
        </p>
        <p>All rights reserved.</p>
      </div>
    </footer>
  );
}
`,
    },
  ]
}
