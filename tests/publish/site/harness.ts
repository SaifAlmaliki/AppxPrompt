// A site publisher over the in-memory fakes, for tests that drive whole publishes.

import { vi } from "vitest"

import type { SitePublish } from "@/db/schema"
import type { SiteFile } from "@/lib/generated-site/files"
import type { SitesConfig } from "@/lib/publish/site/config"
import type { OwnershipAnswer } from "@/lib/publish/site/ownership"
import { createSitePublisher, type SitePublishDeps } from "@/lib/publish/site/publish"

import { blankSitePublish, fakeClock, fakeJobs, fakeVercel, memorySitePublishStore } from "./fakes"
import { FREE_USER, SITE_PROJECT } from "./fixtures"

export const ID = SITE_PROJECT.id
export const CONFIG: SitesConfig = { token: "t", teamId: "team", domain: "appxprompt.com", holdingProject: "prj_holding", shared: false, protectedProjects: new Set() }
export const START = Date.parse("2026-12-12T10:00:00.000Z")
export const HOST = "physio-clinic-x7k2.appxprompt.com"

const ENV_TS =
  'import { createEnv } from "@t3-oss/env-nextjs"\nimport { z } from "zod"\nexport const env = createEnv({ server: { SITE_URL: z.string().optional() }, client: {}, runtimeEnv: {} })\n'
const TEMPLATE: SiteFile[] = [
  {
    path: "app/layout.tsx",
    content: 'import "./globals.css"\nexport default function L({ children }: { children: React.ReactNode }) {\n  return <html lang="en"><body>{children}</body></html>\n}\n',
  },
  { path: "package.json", content: "{}\n" },
  { path: "lib/env.ts", content: ENV_TS },
]
const HOME = { path: "app/(marketing)/page.tsx", content: "export default function Home() {\n  return <main>Hi</main>\n}\n" }

export function publisherHarness(over: Partial<SitePublishDeps> = {}) {
  const store = memorySitePublishStore()
  const vercel = fakeVercel()
  const clock = fakeClock(START)
  const jobs = fakeJobs(clock)
  /** What AppxPrompt's ownership check answers for every custom domain. */
  const ownership = { answer: "match" as OwnershipAnswer, asked: [] as [string, string][] }
  const deps: SitePublishDeps = {
    store,
    sites: () => ({
      vercel: vercel.vercel,
      config: CONFIG,
      ownership: async (projectId, primary) => {
        ownership.asked.push([projectId, primary])
        return ownership.answer
      },
    }),
    publishingAvailable: () => true,
    loadProject: async () => SITE_PROJECT,
    siteFiles: async () => [{ ...HOME }],
    builtPages: async () => 2,
    template: () => ({ text: TEMPLATE, binary: [] }),
    refreshGenerated: vi.fn(async () => {}),
    openVm: vi.fn(async () => "running" as const),
    gate: vi.fn(async () => ({ ok: true as const })),
    runtimeSecrets: async () => ({}),
    services: async () => ({ credentials: {}, allowedHosts: [], secretNames: [] }),
    ownerPlan: async () => "free",
    agentBusy: async () => false,
    enqueue: jobs.enqueue,
    now: clock.now,
    randomSuffix: () => "x7k2",
    ...over,
  }
  const publisher = createSitePublisher(deps)
  const settle = () => jobs.drain(publisher.advance)
  const seed = (values: Partial<SitePublish>) => store.rows.set(ID, { ...blankSitePublish(ID), ...values })
  /** Publishes and takes the deployment live. */
  const goLive = async (user = FREE_USER) => {
    await publisher.start(SITE_PROJECT, user)
    await settle()
    vercel.state((await store.get(ID))!.deploymentId!, "ready")
    clock.advance(15_000)
    const live = await publisher.refresh(ID)
    clock.advance(15_000)
    return live!
  }
  return { store, vercel, clock, jobs, deps, publisher, settle, seed, goLive, ownership }
}
