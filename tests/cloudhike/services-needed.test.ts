import { beforeEach, describe, expect, it, vi } from "vitest"

import type { SiteFile } from "@/lib/generated-site/files"

const mocks = vi.hoisted(() => ({
  /** The screens' code, for a mobile project. */
  screens: [] as { code: string | null }[],
  /** The stored site files, for a website. */
  siteFiles: [] as SiteFile[],
  listSiteFiles: vi.fn(),
}))

vi.mock("@/db", () => ({
  cloudhikeConnections: {},
  projectBackends: {},
  projects: {},
  screens: { code: "code", projectId: "projectId" },
  db: { select: () => ({ from: () => ({ where: async () => mocks.screens }) }) },
}))
vi.mock("@/lib/generated-site/store", () => ({ listSiteFiles: mocks.listSiteFiles }))
vi.mock("@/lib/generated-site/refresh", () => ({ siteBackendChanged: vi.fn() }))
vi.mock("@/lib/agent/changes", () => ({ mergePlan: vi.fn() }))
vi.mock("@/lib/agent/web/site-plan", () => ({ mergeSitePlan: vi.fn() }))
vi.mock("@/lib/cloudhike/gateway", () => ({ closeAppConnection: vi.fn(), prepareAppDatabase: vi.fn() }))
vi.mock("@/lib/cloudhike/crypto", () => ({ seal: (value: string) => value, unseal: (value: string) => value }))
vi.mock("@/lib/services/server-key", () => ({ rotateServerKey: vi.fn() }))
vi.mock("@/lib/i18n/server", () => ({ chatLocale: () => "en", translatorFor: () => (key: string) => key }))

import type { Project } from "@/db"
import { servicesNeededBy, servicesTheCodeNeeds } from "@/lib/cloudhike/backend"
import { generatedSiteFiles } from "@/lib/generated-site/site-files"

import { SITE_PLAN_FIXTURE } from "../generated-site/site-plan-fixture"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const project = (platform: Project["platform"]) => ({ id: PROJECT, platform, plan: null }) as unknown as Project

beforeEach(() => {
  mocks.screens = []
  mocks.siteFiles = []
  mocks.listSiteFiles.mockReset()
  mocks.listSiteFiles.mockImplementation(async () => mocks.siteFiles)
})

describe("servicesNeededBy", () => {
  it("always needs the database, and sign-in and storage when the code uses them", () => {
    expect(servicesNeededBy(["const { user } = useAuth()"], false)).toEqual(["postgres", "auth"])
    expect(servicesNeededBy(["uploadFile(uri)"], false)).toEqual(["postgres", "storage"])
    expect(servicesNeededBy(["<SignedInOnly>"], false)).toEqual(["postgres"])
    expect(servicesNeededBy(["<SignedInOnly>"], true)).toEqual(["postgres", "auth"])
    expect(servicesNeededBy([], true)).toEqual(["postgres"])
    expect(servicesNeededBy([], false)).toEqual(["postgres"])
  })

  it("gives mobile code what it gave before websites", () => {
    expect(servicesNeededBy(["useAuth()", "await uploadFile(photo)"], false)).toEqual(["postgres", "auth", "storage"])
    expect(servicesNeededBy(["const x = 1", "useAuthor()", "reuploadFiles()"], false)).toEqual(["postgres"])
    // A name is never made of the end of one screen and the start of the next.
    expect(servicesNeededBy(["use", "Auth()", "upload", "File()"], false)).toEqual(["postgres"])
    expect(servicesNeededBy(["useAuth", "useAuth()"], false)).toEqual(["postgres", "auth"])
    expect(servicesNeededBy(["useAuth uploadFile", ""], false)).toEqual(["postgres", "auth", "storage"])
  })

  it("never deploys storage for a website, whose uploads come later (UPLOADS-LATER)", () => {
    expect(servicesNeededBy(["useAuth uploadFile", ""], true)).toEqual(["postgres", "auth"])
    expect(servicesNeededBy(["await uploadFile(file)"], true)).toEqual(["postgres"])
  })
})

describe("servicesTheCodeNeeds", () => {
  it("reads a mobile app's screens, as before", async () => {
    mocks.screens = [{ code: "useAuth()" }, { code: null }, { code: "uploadFile(uri)" }]
    expect(await servicesTheCodeNeeds(project("ios-android"))).toEqual(["postgres", "auth", "storage"])
    mocks.screens = [{ code: "<SignedInOnly>" }]
    expect(await servicesTheCodeNeeds(project("ios"))).toEqual(["postgres"])
    expect(mocks.listSiteFiles).not.toHaveBeenCalled()
  })

  it("ignores the generated hooks when deciding services", async () => {
    const generated = generatedSiteFiles(SITE_PLAN_FIXTURE)
    // The generated backend files define useAuth and uploadFile, so they'd ask for everything.
    expect(generated.some((file) => /\buseAuth\b/.test(file.content))).toBe(true)
    expect(generated.some((file) => /\buploadFile\b/.test(file.content))).toBe(true)
    mocks.siteFiles = [...generated, { path: "components/ui/form.tsx", content: "useAuth(); uploadFile(f)" }]
    expect(await servicesTheCodeNeeds(project("web"))).toEqual(["postgres"])
    expect(mocks.listSiteFiles).toHaveBeenCalledWith(PROJECT)
  })

  it("reads a website's own pages and components", async () => {
    mocks.siteFiles = [
      ...generatedSiteFiles(SITE_PLAN_FIXTURE),
      { path: "app/(app)/account/bookings/page.tsx", content: "<SignedInOnly><Bookings /></SignedInOnly>" },
      { path: "components/booking/photo-upload.tsx", content: "await uploadFile(file)" },
    ]
    // A website's uploads aren't ready yet (UPLOADS-LATER), so its uploadFile asks for nothing.
    expect(await servicesTheCodeNeeds(project("web"))).toEqual(["postgres", "auth"])
  })
})
