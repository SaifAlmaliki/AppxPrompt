// The images route serves websites as it does apps: an AI image costs IMAGE_CREDITS, given back when it fails.
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  user: { id: 7 } as { id: number } | null,
  project: null as Record<string, unknown> | null,
  spend: vi.fn(),
  refund: vi.fn(),
  generate: vi.fn(),
  transform: vi.fn(),
  upload: vi.fn(),
}))

vi.mock("@/lib/session", () => ({ getCurrentUser: async () => mocks.user }))
vi.mock("@/db", () => ({
  projects: { id: "id", userId: "userId", platform: "platform" },
  db: {
    select: () => ({
      from: () => ({ where: async () => (mocks.project && mocks.project.userId === mocks.user?.id ? [mocks.project] : []) }),
    }),
  },
}))
vi.mock("@/lib/i18n/server", () => ({
  errorResponse: async (key: string, status: number, extra?: object, values?: object) => Response.json({ key, values, ...extra }, { status }),
  serverT: async () => (key: string) => key,
}))
vi.mock("@/lib/billing/credits", () => ({
  PlanLimitError: class PlanLimitError extends Error {},
  planLimitResponse: () => Response.json({ code: "credits" }, { status: 402 }),
  spendCredits: mocks.spend,
  refundCredits: mocks.refund,
}))
vi.mock("@/lib/imagekit", () => ({
  ImageKitError: class ImageKitError extends Error {
    status = 502
    translate() {
      return "imagekit said no"
    }
  },
  UPLOADABLE_IMAGE_TYPES: ["image/jpeg", "image/png"],
  generateImage: mocks.generate,
  transformImage: mocks.transform,
  uploadImage: mocks.upload,
}))

import { POST } from "@/app/api/projects/[projectId]/images/route"
import { IMAGE_CREDITS } from "@/lib/plans"

const PROJECT = "11111111-1111-4111-8111-111111111111"
const URL_OUT = "https://ik.imagekit.io/appx/ik-genimg-prompt-sunlit%20room/appxprompt/p/generated-1.jpg?ik-s=abc"

const generate = (prompt = "sunlit physiotherapy treatment room") =>
  POST(
    new Request("http://x/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "generate", prompt }) }),
    { params: Promise.resolve({ projectId: PROJECT }) },
  )

function calls() {
  return {
    spend: mocks.spend.mock.calls.map(([user, credits, details]) => [user, credits, { ...details, reference: typeof details.reference }]),
    refund: mocks.refund.mock.calls.length,
    generate: mocks.generate.mock.calls,
  }
}

beforeEach(() => {
  vi.unstubAllEnvs()
  vi.stubEnv("WEB_PROJECTS", "1")
  vi.stubEnv("SANDBOX_PROVIDER", "vercel")
  mocks.user = { id: 7 }
  mocks.project = { id: PROJECT, userId: 7, platform: "web" }
  for (const mock of [mocks.spend, mocks.refund, mocks.generate, mocks.transform, mocks.upload]) mock.mockReset()
  mocks.generate.mockResolvedValue(URL_OUT)
})

describe("POST /api/projects/[projectId]/images for a website", () => {
  it("lets the owner of a web project generate an image and charges 1 credit", async () => {
    const response = await generate()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ url: URL_OUT })
    expect(IMAGE_CREDITS).toBe(1)
    expect(mocks.spend).toHaveBeenCalledTimes(1)
    expect(mocks.spend.mock.calls[0].slice(0, 2)).toEqual([7, IMAGE_CREDITS])
    expect(mocks.spend.mock.calls[0][2]).toMatchObject({ reason: "image", projectId: PROJECT })
    expect(mocks.generate).toHaveBeenCalledWith(PROJECT, "sunlit physiotherapy treatment room")
    expect(mocks.refund).not.toHaveBeenCalled()
  })

  it("gives the credit back when the image can't be made", async () => {
    mocks.generate.mockRejectedValue(new Error("ImageKit down"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    const response = await generate()
    expect(response.status).toBe(502)
    expect(mocks.refund).toHaveBeenCalledTimes(1)
    expect(mocks.refund.mock.calls[0].slice(0, 2)).toEqual([7, IMAGE_CREDITS])
    vi.restoreAllMocks()
  })

  it("refuses a website with webNotYet while websites are off, charging nothing", async () => {
    vi.stubEnv("WEB_PROJECTS", "0")
    const response = await generate()
    expect(response.status).toBe(409)
    expect((await response.json()).key).toBe("webNotYet")
    expect(mocks.spend).not.toHaveBeenCalled()
    expect(mocks.generate).not.toHaveBeenCalled()
  })

  it("still serves mobile projects exactly as before", async () => {
    mocks.project = { id: PROJECT, userId: 7, platform: "ios-android" }
    const on = await generate()
    const onBody = await on.text()
    const onCalls = calls()

    for (const mock of [mocks.spend, mocks.refund, mocks.generate]) mock.mockClear()
    // Websites being off changes nothing for an app.
    vi.stubEnv("WEB_PROJECTS", "0")
    const off = await generate()
    expect(off.status).toBe(on.status)
    expect(await off.text()).toBe(onBody)
    expect(calls()).toEqual(onCalls)
    expect(onBody).toBe(JSON.stringify({ url: URL_OUT }))
    expect(onCalls.spend).toEqual([[7, IMAGE_CREDITS, { reason: "image", projectId: PROJECT, reference: "string" }]])
  })

  it("returns an address the site can show: https, an allowed next/image host, and in its img-src", async () => {
    vi.stubEnv("IMAGEKIT_URL_ENDPOINT", "https://ik.imagekit.io/appx")
    const { siteHostsFile } = await import("@/lib/generated-site/generate/server")
    const { imageRemotePatterns, parseSiteHosts, securityHeaders } = await import("@/site-template/lib/security-headers")
    const { isSiteImageSrc } = await import("@/lib/site-class-tokens")
    const hosts = parseSiteHosts(siteHostsFile())
    expect(hosts.images).toEqual(["ik.imagekit.io"])
    // The template's own next, as next.config.ts gives it the patterns.
    const { matchRemotePattern } = createRequire(resolve("site-template/package.json"))("next/dist/shared/lib/match-remote-pattern.js")
    const url = new URL(URL_OUT)
    expect(isSiteImageSrc(URL_OUT)).toBe(true)
    expect(imageRemotePatterns(hosts).some((pattern) => matchRemotePattern(pattern, url))).toBe(true)
    const csp = securityHeaders(hosts, false).find((header) => header.key === "Content-Security-Policy")!.value
    expect(csp).toMatch(/img-src [^;]*https:\/\/ik\.imagekit\.io(?:\s|;)/)
  })

  it("branches on the platform rather than refusing websites outright", () => {
    const source = readFileSync("app/api/projects/[projectId]/images/route.ts", "utf8")
    expect(source).not.toContain("mobileOnly(")
    expect(source).toContain("isWebPlatform(")
    expect(source).toContain("webProjectsEnabled()")
  })
})
