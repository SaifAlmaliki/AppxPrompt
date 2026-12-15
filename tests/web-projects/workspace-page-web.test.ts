// The workspace page's website branch: what the owner and a shared viewer are handed. A viewer gets no server code,
// no server routes and no services.
import { beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({
  role: "owner" as "owner" | "viewer",
  files: [] as { path: string; content: string }[],
  integrations: true,
  listServerRoutes: vi.fn(async () => [] as unknown[]),
  listServiceSummaries: vi.fn(async () => [] as unknown[]),
}))

vi.mock("@/db", async () => {
  const chain: Record<string, unknown> = {}
  for (const method of ["select", "from", "where", "orderBy", "limit"]) chain[method] = () => chain
  chain.then = (resolve: (rows: unknown[]) => unknown) => Promise.resolve([]).then(resolve)
  const schema = await import("@/db/schema")
  return { ...schema, db: chain }
})
vi.mock("@/lib/session", () => ({ getCurrentUser: vi.fn(async () => ({ id: 7, credits: 40, plan: "free" })) }))
vi.mock("@/lib/project-access", () => ({
  getProjectAccess: vi.fn(async () => ({
    project: { id: "p1", userId: 7, title: "Harbour Physio", status: "ready", platform: "web", plan: null },
    role: m.role,
  })),
}))
vi.mock("@/lib/agent/web/pages-store", () => ({ listSitePages: vi.fn(async () => []), toProjectPage: vi.fn() }))
vi.mock("@/lib/cloudhike/backend", () => ({ getBackendStatus: vi.fn(async () => ({ state: "disconnected" })) }))
vi.mock("@/lib/generated-site/generate/server", () => ({ siteImageHosts: () => [] }))
vi.mock("@/lib/generated-site/store", () => ({ listSiteFiles: vi.fn(async () => m.files) }))
vi.mock("@/lib/i18n/server", () => ({ serverT: async () => (key: string) => key }))
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }))
vi.mock("@/lib/imagekit", () => ({ isImageKitEnabled: () => false }))
vi.mock("@/lib/storage", () => ({ getObjectUrl: vi.fn() }))
vi.mock("@/lib/sandbox/allowed", () => ({ sandboxAllowedFor: () => true }))
vi.mock("@/lib/sandbox/token", () => ({ createSandboxToken: () => "token" }))
vi.mock("@/lib/services/flags", () => ({ integrationsEnabled: () => m.integrations }))
vi.mock("@/lib/server-routes/gate", () => ({ ifIntegrations: async <T,>(read: () => Promise<T[]>) => (m.integrations ? read() : []) }))
vi.mock("@/lib/server-routes/store", () => ({ listServerRoutes: m.listServerRoutes }))
vi.mock("@/lib/services/store", () => ({ listServiceSummaries: m.listServiceSummaries }))
vi.mock("@/components/home/logo", () => ({ Logo: () => null }))
vi.mock("@/components/workspace/site/site-workspace", () => ({ SiteWorkspace: () => null }))
vi.mock("@/components/workspace/workspace-layout", () => ({ WorkspaceLayout: () => null }))

import WorkspacePage from "@/app/workspace/[projectId]/page"
import { SiteWorkspace } from "@/components/workspace/site/site-workspace"

const ROUTE = {
  projectId: "p1",
  path: "app/api/book/route.ts",
  kind: "function",
  purpose: "Books a visit",
  code: "export const POST = route(async () => ok({}))",
  status: "done",
  selfTest: "passed",
  selfTestDetail: null,
}
const SERVICE = { slug: "openai", name: "OpenAI", status: "missing" }
const FILES = [
  { path: "app/(marketing)/page.tsx", content: "home" },
  { path: "app/api/book/route.ts", content: "route code" },
  { path: "server/bookings.ts", content: "helper code" },
  { path: "server/http.ts", content: "kit" },
  { path: "lib/env.ts", content: "env" },
  { path: "lib/api.ts", content: "client" },
]

type SiteProps = React.ComponentProps<typeof SiteWorkspace>

async function siteProps(searchParams: Record<string, string> = {}): Promise<SiteProps> {
  const page = (await WorkspacePage({ params: Promise.resolve({ projectId: "p1" }), searchParams: Promise.resolve(searchParams) })) as React.ReactElement<{
    children: React.ReactElement<SiteProps>
  }>
  const site = page.props.children
  expect(site.type).toBe(SiteWorkspace)
  return site.props
}

beforeEach(() => {
  m.role = "owner"
  m.files = FILES
  m.integrations = true
  m.listServerRoutes.mockReset().mockResolvedValue([ROUTE])
  m.listServiceSummaries.mockReset().mockResolvedValue([SERVICE])
})

describe("the workspace page's website branch", () => {
  it("hands the owner the server routes, the services and every file", async () => {
    const props = await siteProps()
    expect(props.serverRoutes).toEqual([
      { path: ROUTE.path, kind: "function", purpose: ROUTE.purpose, status: "done", code: ROUTE.code, selfTest: "passed", selfTestDetail: null },
    ])
    expect(props.services).toEqual([SERVICE])
    expect(props.integrations).toBe(true)
    expect(props.readOnly).toBe(false)
    expect(props.files.map((file) => file.path)).toEqual(FILES.map((file) => file.path))
  })

  it("hands a shared viewer no server routes, no services, and no route, helper or env code", async () => {
    m.role = "viewer"
    const props = await siteProps({ service: "openai", serviceResult: "connected" })
    expect(props.serverRoutes).toEqual([])
    expect(props.services).toEqual([])
    expect(props.serviceConnect).toBeNull()
    expect(props.readOnly).toBe(true)
    expect(props.files.map((file) => file.path)).toEqual(["app/(marketing)/page.tsx", "lib/api.ts"])
    expect(JSON.stringify(props)).not.toMatch(/route code|helper code|"kit"|"env"|Books a visit|OpenAI/)
    expect(m.listServerRoutes).not.toHaveBeenCalled()
    expect(m.listServiceSummaries).not.toHaveBeenCalled()
  })

  it("passes the owner's trip back from a service's sign-in, for one of the site's services only", async () => {
    expect((await siteProps({ service: "openai", serviceResult: "connected" })).serviceConnect).toEqual({ slug: "openai", result: "connected" })
    expect((await siteProps({ service: "stripe", serviceResult: "connected" })).serviceConnect).toBeNull()
    expect((await siteProps({ service: "openai", serviceResult: "made-up" })).serviceConnect).toBeNull()
  })

  it("lists no routes or services while the integrations are off", async () => {
    m.integrations = false
    const props = await siteProps()
    expect(props.serverRoutes).toEqual([])
    expect(props.services).toEqual([])
    expect(props.integrations).toBe(false)
  })
})
