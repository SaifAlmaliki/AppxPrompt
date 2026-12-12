import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { SiteFile } from "@/lib/generated-site/files"
import type { SitePlan } from "@/lib/site-protocol"

const mocks = vi.hoisted(() => ({
  user: null as { id: number } | null,
  sessionFails: false,
  /** The stored project. The guard's query only finds it for its owner. */
  project: null as Record<string, unknown> | null,
  run: null as object | null,
  build: null as object | null,
  stored: new Map<string, string>(),
  format: vi.fn(),
  sync: vi.fn(),
  replace: vi.fn(),
  /** Whether a publish is taking its snapshot of the site, after its dead publish was resolved. */
  snapshot: vi.fn(),
}))

vi.mock("@/lib/publish/site/snapshot", () => ({ publishSnapshotRunning: mocks.snapshot }))

vi.mock("@/lib/session", () => ({
  getCurrentUser: async () => {
    if (mocks.sessionFails) throw new Error("auth service down")
    return mocks.user
  },
}))
vi.mock("@/db", () => ({
  projects: { id: "id", userId: "userId", status: "status" },
  db: {
    select: () => ({
      from: () => ({ where: async () => (mocks.project && mocks.project.userId === mocks.user?.id ? [mocks.project] : []) }),
    }),
  },
}))
vi.mock("@/lib/i18n/server", () => ({
  errorResponse: async (key: string, status: number, extra?: object, values?: object) => Response.json({ key, values, ...extra }, { status }),
}))
vi.mock("@/lib/agent/runs", () => ({ getRun: () => mocks.run }))
vi.mock("@/lib/agent/builds", () => ({ activeBuild: async () => mocks.build }))
vi.mock("@/lib/generated-site/store", () => ({
  listSiteFiles: async () => [...mocks.stored].map(([path, content]) => ({ path, content })),
  readSiteFiles: async (_projectId: string, paths: string[]) =>
    paths.filter((path) => mocks.stored.has(path)).map((path) => ({ path, content: mocks.stored.get(path)! })),
  replaceSiteFile: mocks.replace,
}))
vi.mock("@/lib/site-sandbox/runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/site-sandbox/runner")>()),
  getSiteRunner: () => ({ format: mocks.format, sync: mocks.sync }),
}))

import { GET, maxDuration, POST, PUT } from "@/app/api/projects/[projectId]/site-files/route"
import { STAMPED_PROBLEM } from "@/lib/agent/web/validate-site-file"

import { sitePlanFixture } from "../agent/web/fixtures"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const ABOUT = "app/(marketing)/about/page.tsx"
const CARD = "components/shared/service-card.tsx"

const page = (title: string, extra = "") => `${extra}export default function AboutPage() {\n  return <main><h1>${title}</h1></main>\n}\n`
const formatted = (code: string) => `${code}// formatted\n`

function plan(): SitePlan {
  const base = sitePlanFixture()
  return {
    ...base,
    pages: [...base.pages, { id: "about", name: "About", path: "/about", purpose: "Who we are", keyElements: [], kind: "marketing", access: "public" }],
    components: [{ name: "ServiceCard", purpose: "One treatment" }],
  }
}

const params = (projectId = PROJECT) => ({ params: Promise.resolve({ projectId }) })
const put = (body: unknown, projectId?: string) =>
  PUT(new Request("http://x/api", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), params(projectId))
const get = (path: string, projectId?: string) => GET(new Request(`http://x/api?path=${encodeURIComponent(path)}`), params(projectId))

async function expectError(response: Response, status: number, key: string) {
  expect(response.status).toBe(status)
  const body = await response.json()
  expect(body.key).toBe(key)
  return body
}

beforeEach(() => {
  vi.stubEnv("WEB_PROJECTS", "1")
  vi.stubEnv("SANDBOX_PROVIDER", "vercel")
  mocks.user = { id: 7 }
  mocks.sessionFails = false
  mocks.project = { id: PROJECT, userId: 7, platform: "web", status: "ready", plan: plan() }
  mocks.run = null
  mocks.build = null
  mocks.stored = new Map([[ABOUT, page("About")]])
  mocks.format.mockReset()
  mocks.format.mockImplementation(async (_projectId: string, files: SiteFile[]) => files.map((file) => ({ ...file, content: formatted(file.content) })))
  mocks.sync.mockReset()
  mocks.sync.mockResolvedValue(true)
  mocks.replace.mockReset()
  mocks.replace.mockImplementation(async (_projectId: string, path: string, previous: string, content: string) => {
    if (mocks.stored.get(path) !== previous) return false
    mocks.stored.set(path, content)
    return true
  })
  mocks.snapshot.mockReset()
  mocks.snapshot.mockResolvedValue(false)
})

afterEach(() => vi.unstubAllEnvs())

describe("site-files while a publish takes its snapshot", () => {
  const resync = (body: unknown) =>
    POST(new Request("http://x/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), params())

  it("refuses a save with 409 sitePublishRunning, formatting and storing nothing", async () => {
    mocks.snapshot.mockResolvedValue(true)
    const body = await expectError(await put({ path: ABOUT, code: page("About us"), previous: page("About") }), 409, "sitePublishRunning")
    expect(body.reason).toBe("sitePublishRunning")
    expect(mocks.snapshot).toHaveBeenCalledWith(expect.objectContaining({ id: PROJECT, platform: "web" }))
    expect(mocks.format).not.toHaveBeenCalled()
    expect(mocks.replace).not.toHaveBeenCalled()
  })

  it("refuses a save when a publish began its snapshot while the edit was formatted, and puts the VM back", async () => {
    mocks.snapshot.mockResolvedValueOnce(false).mockResolvedValue(true)
    await expectError(await put({ path: ABOUT, code: page("About us"), previous: page("About") }), 409, "sitePublishRunning")
    expect(mocks.replace).not.toHaveBeenCalled()
    expect(mocks.stored.get(ABOUT)).toBe(page("About"))
    expect(mocks.sync).toHaveBeenCalledWith(PROJECT, [{ path: ABOUT, content: page("About") }])
  })

  it("refuses a resync with 409 sitePublishRunning, writing nothing into the VM", async () => {
    mocks.snapshot.mockResolvedValue(true)
    await expectError(await resync({ path: ABOUT }), 409, "sitePublishRunning")
    expect(mocks.sync).not.toHaveBeenCalled()
  })

  it("saves and resyncs as usual otherwise", async () => {
    expect((await put({ path: ABOUT, code: page("About us"), previous: page("About") })).status).toBe(200)
    expect((await resync({ path: ABOUT })).status).toBe(200)
    expect(mocks.snapshot).toHaveBeenCalled()
  })
})

describe("PUT site-files", () => {
  it("gets the same 300 s as the other routes that wait on the VM", () => {
    expect(maxDuration).toBe(300)
  })

  it("saves the formatted code and syncs it", async () => {
    const code = page("About us")
    const response = await put({ path: ABOUT, code, previous: page("About") })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, code: formatted(code), synced: true })
    expect(mocks.format).toHaveBeenCalledWith(PROJECT, [{ path: ABOUT, content: code }])
    expect(mocks.replace).toHaveBeenCalledWith(PROJECT, ABOUT, page("About"), formatted(code))
    expect(mocks.sync).toHaveBeenCalledWith(PROJECT, [{ path: ABOUT, content: formatted(code) }])
    expect(mocks.replace.mock.invocationCallOrder[0]).toBeLessThan(mocks.sync.mock.invocationCallOrder[0])
  })

  it("still answers ok when the save landed but the sync didn't, saying so", async () => {
    mocks.sync.mockResolvedValue(false)
    const response = await put({ path: ABOUT, code: page("About us"), previous: page("About") })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, synced: false })
    expect(mocks.stored.get(ABOUT)).toBe(formatted(page("About us")))
  })

  it("saves a component", async () => {
    mocks.stored.set(CARD, "export function ServiceCard() {\n  return <p>a</p>\n}\n")
    const code = "export function ServiceCard() {\n  return <p>b</p>\n}\n"
    const response = await put({ path: CARD, code, previous: mocks.stored.get(CARD) })
    expect(response.status).toBe(200)
    expect(mocks.stored.get(CARD)).toBe(formatted(code))
  })

  it("refuses stamped code with 422 and stores nothing", async () => {
    const code = page("About", "").replace("<main>", '<main data-af-source="app/(marketing)/about/page.tsx:2:main">')
    const body = await expectError(await put({ path: ABOUT, code, previous: page("About") }), 422, "editRejected")
    expect(body).toMatchObject({ rejection: "stamped", problem: STAMPED_PROBLEM })
    expect(mocks.format).not.toHaveBeenCalled()
    expect(mocks.replace).not.toHaveBeenCalled()
  })

  it("refuses code that doesn't parse with 422", async () => {
    const body = await expectError(await put({ path: ABOUT, code: "export default function (", previous: page("About") }), 422, "editRejected")
    expect(body.values.problem).toMatch(/doesn't parse/)
    expect(body.rejection).toBe("parse")
    expect(body.problem).toBe(body.values.problem)
    expect(mocks.format).not.toHaveBeenCalled()
  })

  it("answers 503 when the preview isn't running, storing nothing and putting back whatever reached the VM", async () => {
    mocks.format.mockResolvedValue(null)
    await expectError(await put({ path: ABOUT, code: page("About us"), previous: page("About") }), 503, "sitePreviewNeededToSave")
    expect(mocks.replace).not.toHaveBeenCalled()
    expect(mocks.sync).toHaveBeenCalledWith(PROJECT, [{ path: ABOUT, content: page("About") }])
  })

  it("answers 409 fileChanged without formatting when previous isn't what's stored", async () => {
    mocks.stored.set(ABOUT, page("Newer"))
    await expectError(await put({ path: ABOUT, code: page("About us"), previous: page("About") }), 409, "fileChanged")
    expect(mocks.stored.get(ABOUT)).toBe(page("Newer"))
    expect(mocks.format).not.toHaveBeenCalled()
    expect(mocks.sync).not.toHaveBeenCalled()
  })

  it("answers 409 fileChanged without formatting for a planned file that was never stored", async () => {
    await expectError(await put({ path: CARD, code: "export function ServiceCard() {}\n", previous: "" }), 409, "fileChanged")
    expect(mocks.format).not.toHaveBeenCalled()
  })

  it("answers 409 fileChanged when the file changed while it was formatted, and puts the stored file back in the VM", async () => {
    mocks.format.mockImplementation(async (_projectId: string, files: SiteFile[]) => {
      mocks.stored.set(ABOUT, page("Newer"))
      return files.map((file) => ({ ...file, content: formatted(file.content) }))
    })
    await expectError(await put({ path: ABOUT, code: page("About us"), previous: page("About") }), 409, "fileChanged")
    expect(mocks.stored.get(ABOUT)).toBe(page("Newer"))
    expect(mocks.sync).toHaveBeenCalledWith(PROJECT, [{ path: ABOUT, content: page("Newer") }])
  })

  it.each([
    ["the project started building", () => (mocks.project!.status = "building")],
    ["a run started", () => (mocks.run = {})],
    ["a build started", () => (mocks.build = { id: "b1" })],
  ])("answers 409 agentBusyEdit when %s while it was formatted, storing nothing", async (_label, arrange) => {
    mocks.format.mockImplementation(async (_projectId: string, files: SiteFile[]) => {
      arrange()
      return files.map((file) => ({ ...file, content: formatted(file.content) }))
    })
    await expectError(await put({ path: ABOUT, code: page("About us"), previous: page("About") }), 409, "agentBusyEdit")
    expect(mocks.replace).not.toHaveBeenCalled()
    expect(mocks.stored.get(ABOUT)).toBe(page("About"))
    expect(mocks.sync).toHaveBeenCalledWith(PROJECT, [{ path: ABOUT, content: page("About") }])
  })

  it.each([
    ["the project is building", () => (mocks.project!.status = "building")],
    ["a run is active", () => (mocks.run = {})],
    ["a build is active", () => (mocks.build = { id: "b1" })],
  ])("answers 409 while %s", async (_label, arrange) => {
    arrange()
    await expectError(await put({ path: ABOUT, code: page("About us"), previous: page("About") }), 409, "agentBusyEdit")
    expect(mocks.format).not.toHaveBeenCalled()
  })

  it("refuses a generated file (lib/env.ts) and a template file with 422", async () => {
    for (const path of ["lib/env.ts", "app/(marketing)/layout.tsx", "components/ui/button.tsx", "proxy.ts"]) {
      await expectError(await put({ path, code: "export const x = 1\n", previous: "" }), 422, "siteFileNotEditable")
    }
    expect(mocks.format).not.toHaveBeenCalled()
  })

  it("refuses a file over 50,000 bytes of UTF-8, counting bytes rather than characters", async () => {
    // 20,000 Arabic letters are 40,000 bytes: under the limit.
    const fits = page("ب".repeat(20_000))
    expect((await put({ path: ABOUT, code: fits, previous: page("About") })).status).toBe(200)
    // 26,000 are 52,000 bytes, though only 26,000-odd characters.
    const big = page("ب".repeat(26_000))
    expect(big.length).toBeLessThan(50_000)
    await expectError(await put({ path: ABOUT, code: big, previous: page("About") }), 400, "fileTooBigToSave")
  })

  it.each([
    ["no body", null],
    ["a number path", { path: 1, code: "", previous: "" }],
    ["no previous", { path: ABOUT, code: "" }],
    ["a path over 200 characters", { path: `app/${"a".repeat(300)}.tsx`, code: "", previous: "" }],
  ])("answers 400 invalidRequest for %s", async (_label, body) => {
    await expectError(await put(body), 400, "invalidRequest")
  })

  it("404s a mobile project, a viewer, a stranger and a bad id; 401s a signed-out visitor", async () => {
    const body = { path: ABOUT, code: page("About us"), previous: page("About") }
    mocks.project = { id: PROJECT, userId: 7, platform: "ios-android", status: "ready", plan: null }
    await expectError(await put(body), 404, "projectNotFound")
    // A viewer it's shared with: someone else's project.
    mocks.project = { id: PROJECT, userId: 8, platform: "web", status: "ready", plan: plan() }
    await expectError(await put(body), 404, "projectNotFound")
    mocks.project = null
    await expectError(await put(body), 404, "projectNotFound")
    mocks.project = { id: PROJECT, userId: 7, platform: "web", status: "ready", plan: plan() }
    await expectError(await put(body, "not-a-uuid"), 404, "projectNotFound")
    mocks.user = null
    await expectError(await put(body), 401, "signInRequired")
    expect(mocks.format).not.toHaveBeenCalled()
  })

  it("answers 500, not 401, when the session can't be looked up", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    mocks.sessionFails = true
    await expectError(await put({ path: ABOUT, code: page("About us"), previous: page("About") }), 500, "sessionLookupFailed")
    await expectError(await get(ABOUT), 500, "sessionLookupFailed")
    logged.mockRestore()
  })

  it("answers 409 webNotYet with WEB_PROJECTS off", async () => {
    vi.stubEnv("WEB_PROJECTS", "")
    await expectError(await put({ path: ABOUT, code: page("About us"), previous: page("About") }), 409, "webNotYet")
    expect(mocks.format).not.toHaveBeenCalled()
  })

  it("only counts problems the edit added", async () => {
    const bad = `import pad from "left-pad"\n`
    mocks.stored.set(ABOUT, page("About", bad))
    // The file already imported left-pad: an edit that keeps it saves.
    expect((await put({ path: ABOUT, code: page("About us", bad), previous: page("About", bad) })).status).toBe(200)
    // An edit adding another bad import doesn't, and the VM gets the stored file back.
    mocks.sync.mockClear()
    const worse = `${bad}import x from "is-odd"\n`
    const body = await expectError(await put({ path: ABOUT, code: page("Again", worse), previous: mocks.stored.get(ABOUT) }), 422, "editRejected")
    expect(body.values.problem).toMatch(/is-odd/)
    expect(body).toMatchObject({ rejection: "fatal", problem: body.values.problem })
    expect(mocks.stored.get(ABOUT)).toBe(formatted(page("About us", bad)))
    expect(mocks.sync).toHaveBeenCalledWith(PROJECT, [{ path: ABOUT, content: formatted(page("About us", bad)) }])
  })

  describe("a remote image", () => {
    const withImage = (src: string, before = "") =>
      `export default function AboutPage() {\n  return <main>${before}<h1>About</h1>\n<img src="${src}" alt="" /></main>\n}\n`

    beforeEach(() => vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "https://ik.imagekit.io/appx"))

    it("refuses an owner's save that adds one from a host the site doesn't show images from, and stores nothing", async () => {
      const body = await expectError(await put({ path: ABOUT, code: withImage("https://evil.example/x.jpg"), previous: page("About") }), 422, "editRejected")
      expect(body.rejection).toBe("image")
      expect(body.problem).toMatch(/evil\.example\/x\.jpg/)
      expect(mocks.replace).not.toHaveBeenCalled()
      expect(mocks.sync).toHaveBeenCalledWith(PROJECT, [{ path: ABOUT, content: page("About") }])
      await expectError(await put({ path: ABOUT, code: withImage("http://ik.imagekit.io/appx/x.jpg"), previous: page("About") }), 422, "editRejected")
    })

    it("saves one from the site's image host", async () => {
      expect((await put({ path: ABOUT, code: withImage("https://ik.imagekit.io/appx/x.jpg"), previous: page("About") })).status).toBe(200)
    })

    it("keeps saving a file that already had one, even when the edit moves it to another line", async () => {
      mocks.stored.set(ABOUT, withImage("https://evil.example/x.jpg"))
      const code = withImage("https://evil.example/x.jpg", "\n<p>New</p>\n")
      expect((await put({ path: ABOUT, code, previous: mocks.stored.get(ABOUT) })).status).toBe(200)
    })
  })

  it("never blocks an owner's save over a style problem", async () => {
    const code = `export default function AboutPage() {\n  return <main><h1 className="text-[#ff0000] ml-4">About</h1></main>\n}\n`
    expect((await put({ path: ABOUT, code, previous: page("About") })).status).toBe(200)
  })
})

describe("PUT site-files refusals", () => {
  it("names each refusal's reason, so the editor can say what to do about it", async () => {
    mocks.project!.status = "building"
    expect((await expectError(await put({ path: ABOUT, code: page("A"), previous: page("About") }), 409, "agentBusyEdit")).reason).toBe("agentBusyEdit")
    mocks.project!.status = "ready"
    expect((await expectError(await put({ path: ABOUT, code: page("A"), previous: page("Old") }), 409, "fileChanged")).reason).toBe("fileChanged")
    expect((await expectError(await put({ path: ABOUT, code: "export default function (", previous: page("About") }), 422, "editRejected")).reason).toBe("editRejected")
    const big = `// ${"x".repeat(50_001)}\n`
    expect((await expectError(await put({ path: ABOUT, code: big, previous: page("About") }), 400, "fileTooBigToSave")).reason).toBe("fileTooBigToSave")
    mocks.format.mockResolvedValueOnce(null)
    expect((await expectError(await put({ path: ABOUT, code: page("A"), previous: page("About") }), 503, "sitePreviewNeededToSave")).reason).toBe("sitePreviewNeededToSave")
  })
})

describe("POST site-files (resync)", () => {
  const resync = (body: unknown, projectId?: string) =>
    POST(new Request("http://x/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), params(projectId))

  it("writes the stored file into the preview again, formatting nothing", async () => {
    const response = await resync({ path: ABOUT })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ synced: true })
    expect(mocks.sync).toHaveBeenCalledWith(PROJECT, [{ path: ABOUT, content: page("About") }])
    expect(mocks.format).not.toHaveBeenCalled()
  })

  it("says when the preview didn't take it", async () => {
    mocks.sync.mockResolvedValueOnce(false)
    expect(await (await resync({ path: ABOUT })).json()).toEqual({ synced: false })
    mocks.sync.mockRejectedValueOnce(new Error("vm gone"))
    expect(await (await resync({ path: ABOUT })).json()).toEqual({ synced: false })
  })

  it("refuses a file that isn't editable or stored, a bad body, a busy agent and someone who isn't the owner", async () => {
    mocks.stored.set("lib/env.ts", "export const env = {}\n")
    await expectError(await resync({ path: "lib/env.ts" }), 404, "siteFileNotEditable")
    await expectError(await resync({ path: CARD }), 404, "siteFileNotEditable")
    await expectError(await resync({ path: 3 }), 400, "invalidRequest")
    mocks.run = { id: "run" }
    await expectError(await resync({ path: ABOUT }), 409, "agentBusyEdit")
    mocks.run = null
    mocks.project = { id: PROJECT, userId: 8, platform: "web", status: "ready", plan: plan() }
    await expectError(await resync({ path: ABOUT }), 404, "projectNotFound")
    expect(mocks.sync).not.toHaveBeenCalled()
  })
})

describe("GET site-files", () => {
  it("answers an editable file's stored content", async () => {
    const response = await get(ABOUT)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ path: ABOUT, content: page("About") })
  })

  it("404s a file that isn't editable or isn't stored", async () => {
    mocks.stored.set("lib/env.ts", "export const env = {}\n")
    await expectError(await get("lib/env.ts"), 404, "siteFileNotEditable")
    await expectError(await get(CARD), 404, "siteFileNotEditable")
  })

  it("404s someone who isn't the owner", async () => {
    mocks.project = { id: PROJECT, userId: 8, platform: "web", status: "ready", plan: plan() }
    await expectError(await get(ABOUT), 404, "projectNotFound")
  })
})
