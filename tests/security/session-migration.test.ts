import { ResponseCookies } from "next/dist/compiled/@edge-runtime/cookies"
import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// The request's cookies, and what the route writes back, through Next's own Set-Cookie serializer.
const state = vi.hoisted(() => ({
  request: {} as Record<string, string>,
  headers: new Headers(),
  set: [] as unknown[][],
  deleted: [] as unknown[],
}))

vi.mock("next/headers", async () => {
  const { ResponseCookies } = await import("next/dist/compiled/@edge-runtime/cookies")
  return {
    cookies: async () => {
      const response = new ResponseCookies(state.headers)
      return {
        get: (name: string) => (name in state.request ? { name, value: state.request[name] } : undefined),
        set: (...args: unknown[]) => {
          state.set.push(args)
          ;(response.set as unknown as (...a: unknown[]) => void)(...args)
        },
        delete: (arg: unknown) => {
          state.deleted.push(arg)
          ;(response.delete as unknown as (a: unknown) => void)(arg)
        },
      }
    },
    headers: async () => ({ get: () => null }),
  }
})

const auth = vi.hoisted(() => ({
  getAuthSession: vi.fn(),
  signOutSession: vi.fn(async () => undefined),
}))
vi.mock("@/lib/cloudhike-auth", () => auth)

const USER_ROW = {
  id: 7,
  authUserId: "auth-7",
  name: "Sam",
  email: "sam@example.com",
  credits: 50,
  monthlyCredits: 0,
  plan: "free",
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
}
const PROJECT_ID = "11111111-1111-4111-8111-111111111111"

vi.mock("@/db", () => {
  const rows = (value: unknown[]) => {
    const chain: Record<string, unknown> = {}
    for (const key of ["values", "onConflictDoNothing", "from", "where", "set"]) chain[key] = () => chain
    chain.returning = async () => value
    chain.then = (resolve: (v: unknown) => void) => resolve(value)
    return chain
  }
  return {
    db: {
      insert: () => rows([USER_ROW]),
      update: () => rows([USER_ROW]),
      select: () => rows([{ id: PROJECT_ID, platform: "ios-android" }]),
    },
    users: {},
    projects: {},
  }
})

vi.mock("@/lib/i18n/server", () => ({
  serverT: async () => (key: string) => key,
  errorResponse: (key: string, status: number) => new Response(key, { status }),
}))
vi.mock("next-intl/server", () => ({ getRequestConfig: (config: unknown) => config }))
vi.mock("@/lib/project-access", () => ({ getProjectAccess: async () => ({ role: "owner" }) }))
vi.mock("@/lib/github/client", () => ({
  isGitHubAvailable: () => true,
  githubAuthorizeUrl: (callback: string, s: string) => `https://github.com/login/oauth/authorize?state=${s}&redirect_uri=${callback}`,
  githubCallbackUrl: (origin: string) => `${origin}/api/github/callback`,
  exchangeGitHubCode: vi.fn(),
}))
vi.mock("@/lib/github/projects", () => ({ saveGitHubConnection: vi.fn() }))
vi.mock("@/lib/cloudhike/client", () => ({
  isCloudHikeAvailable: () => true,
  cloudhikeConnectUrl: (callback: string, s: string) => `https://cloudhike.dev/connect?state=${s}&redirect_uri=${callback}`,
  cloudhikeCallbackUrl: (origin: string) => `${origin}/api/cloudhike/callback`,
  exchangeCloudHikeCode: vi.fn(),
}))
vi.mock("@/lib/cloudhike/backend", () => ({ linkProject: vi.fn(), saveConnection: vi.fn() }))
vi.mock("@/lib/web-projects/flags", () => ({ webProjectsEnabled: () => true }))
vi.mock("@/lib/services/rules", () => ({ unapprovedHosts: () => [] }))
vi.mock("@/lib/services/check", () => ({ exchangeCode: vi.fn() }))
vi.mock("@/lib/services/store", () => ({
  saveRefreshToken: vi.fn(),
  loadServiceSecrets: async () => ({
    definition: {
      slug: "google-calendar",
      authKind: "oauth2",
      oauth: {
        authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenUrl: "https://oauth2.googleapis.com/token",
        scopes: ["openid"],
        params: {},
        clientIdField: "ID",
        clientSecretField: "SECRET",
      },
    },
    approvedHosts: [],
    values: { ID: "client", SECRET: "secret" },
  }),
}))

const AUTH_USER = { id: "auth-7", name: "Sam", email: "sam@example.com", image: null }
const DAY = 24 * 60 * 60 * 1000

function setCookies(): string[] {
  return state.headers.getSetCookie()
}

/** The Set-Cookie that deletes `name`, checked to be one a browser will apply to a host-only cookie at Path=/. */
function expectDeletion(lines: string[], name: string) {
  const line = lines.find((l) => l.startsWith(`${name}=;`))
  expect(line, `${name} is deleted`).toBeDefined()
  expect(line).toMatch(/; Path=\/(;|$)/)
  expect(line).toMatch(/; Secure(;|$)/)
  expect(line).toMatch(/Expires=Thu, 01 Jan 1970/)
  expect(line).not.toMatch(/domain/i)
}

function responseSetCookies(response: Response): string[] {
  return response.headers.getSetCookie()
}

function signedIn(cookies: Record<string, string>) {
  state.request = cookies
  auth.getAuthSession.mockImplementation(async (token: string) => (token === "revoked" ? null : { user: AUTH_USER }))
}

beforeEach(() => {
  state.request = {}
  state.headers = new Headers()
  state.set = []
  state.deleted = []
  auth.getAuthSession.mockReset()
  auth.signOutSession.mockClear()
  vi.stubEnv("NODE_ENV", "production")
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("GET /api/auth/session", () => {
  it("keeps a legacy session signed in during the window and moves it to __Host-", async () => {
    vi.stubEnv("SESSION_COOKIE_LEGACY_UNTIL", new Date(Date.now() + DAY).toISOString())
    signedIn({ appxprompt_session: "old" })
    const { GET } = await import("@/app/api/auth/session/route")

    const response = await GET()
    expect(response.status).toBe(200)
    expect((await response.json()).user).toMatchObject({ id: 7, email: "sam@example.com" })
    expect(auth.getAuthSession).toHaveBeenCalledWith("old")
    expect(state.set).toEqual([
      ["__Host-appxprompt_session", "old", expect.objectContaining({ secure: true, path: "/", httpOnly: true, sameSite: "lax" })],
    ])
    expect(state.deleted).toEqual([expect.objectContaining({ name: "appxprompt_session", path: "/" })])

    const lines = setCookies()
    const moved = lines.find((l) => l.startsWith("__Host-appxprompt_session=old;"))
    expect(moved).toMatch(/; Path=\/;/)
    expect(moved).toMatch(/; Secure;/)
    expect(moved).toMatch(/; HttpOnly;/)
    expect(moved).not.toMatch(/domain/i)
    expectDeletion(lines, "appxprompt_session")
  })

  it("leaves a __Host- session as it is, and drops a stale legacy cookie beside it", async () => {
    vi.stubEnv("SESSION_COOKIE_LEGACY_UNTIL", new Date(Date.now() + DAY).toISOString())
    signedIn({ "__Host-appxprompt_session": "new" })
    const { GET } = await import("@/app/api/auth/session/route")

    expect((await (await GET()).json()).user).toMatchObject({ id: 7 })
    expect(state.set).toEqual([])
    expect(state.deleted).toEqual([])

    signedIn({ "__Host-appxprompt_session": "new", appxprompt_session: "old" })
    expect((await (await GET()).json()).user).toMatchObject({ id: 7 })
    expect(auth.getAuthSession).toHaveBeenLastCalledWith("new")
    expect(state.set).toEqual([])
    expectDeletion(setCookies(), "appxprompt_session")
  })

  it("shows a legacy-only session as signed out after the window, clears it, and answers 200", async () => {
    vi.stubEnv("SESSION_COOKIE_LEGACY_UNTIL", new Date(Date.now() - DAY).toISOString())
    signedIn({ appxprompt_session: "old" })
    const { GET } = await import("@/app/api/auth/session/route")

    const response = await GET()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ user: null })
    expect(auth.getAuthSession).not.toHaveBeenCalled()
    expect(state.set).toEqual([])
    expectDeletion(setCookies(), "appxprompt_session")
  })

  it("treats an unset window as closed", async () => {
    vi.stubEnv("SESSION_COOKIE_LEGACY_UNTIL", "")
    signedIn({ appxprompt_session: "old" })
    const { GET } = await import("@/app/api/auth/session/route")

    expect(await (await GET()).json()).toEqual({ user: null })
    expect(state.set).toEqual([])
    expectDeletion(setCookies(), "appxprompt_session")
  })

  it("clears both cookies when the session behind them has been revoked", async () => {
    vi.stubEnv("SESSION_COOKIE_LEGACY_UNTIL", new Date(Date.now() + DAY).toISOString())
    signedIn({ appxprompt_session: "revoked" })
    const { GET } = await import("@/app/api/auth/session/route")

    expect(await (await GET()).json()).toEqual({ user: null })
    expect(state.set).toEqual([])
    const lines = setCookies()
    expectDeletion(lines, "__Host-appxprompt_session")
    expectDeletion(lines, "appxprompt_session")
  })

  it("keeps the plain cookie name in development", async () => {
    vi.stubEnv("NODE_ENV", "development")
    signedIn({ appxprompt_session: "dev" })
    const { GET } = await import("@/app/api/auth/session/route")

    expect((await (await GET()).json()).user).toMatchObject({ id: 7 })
    expect(auth.getAuthSession).toHaveBeenCalledWith("dev")
    expect(state.set).toEqual([])
    expect(state.deleted).toEqual([])
  })
})

describe("signing in and out", () => {
  it("sign-out clears both cookies", async () => {
    signedIn({ "__Host-appxprompt_session": "new", appxprompt_session: "old" })
    const { POST } = await import("@/app/api/auth/sign-out/route")

    expect((await POST()).status).toBe(200)
    expect(auth.signOutSession).toHaveBeenCalledWith("new")
    const lines = setCookies()
    expectDeletion(lines, "__Host-appxprompt_session")
    expectDeletion(lines, "appxprompt_session")
  })

  it("signs a legacy session out during the window too", async () => {
    vi.stubEnv("SESSION_COOKIE_LEGACY_UNTIL", new Date(Date.now() + DAY).toISOString())
    signedIn({ appxprompt_session: "old" })
    const { POST } = await import("@/app/api/auth/sign-out/route")

    await POST()
    expect(auth.signOutSession).toHaveBeenCalledWith("old")
    expectDeletion(setCookies(), "__Host-appxprompt_session")
    expectDeletion(setCookies(), "appxprompt_session")
  })

  it("sets the social sign-in state cookie host-only, and clears it once it's used", async () => {
    vi.stubEnv("AUTH_URL", "https://auth.example.com")
    const start = await import("@/app/api/auth/social/[provider]/route")
    const started = await start.GET(new NextRequest("https://appxprompt.com/api/auth/social/github"), {
      params: Promise.resolve({ provider: "github" }),
    })
    const set = responseSetCookies(started).find((l) => l.startsWith("__Host-appxprompt_oauth_state="))
    expect(set).toMatch(/; Path=\/;/)
    expect(set).toMatch(/; Max-Age=600;/)
    expect(set).toMatch(/; Secure;/)
    expect(set).not.toMatch(/domain/i)
    const value = new ResponseCookies(started.headers).get("__Host-appxprompt_oauth_state")!.value

    signedIn({ "__Host-appxprompt_oauth_state": value })
    const complete = await import("@/app/api/auth/social/complete/route")
    const response = await complete.POST(
      new Request("https://appxprompt.com/api/auth/social/complete", {
        method: "POST",
        body: JSON.stringify({ token: "tok", state: value }),
      }),
    )
    expect(response.status).toBe(200)
    const lines = setCookies()
    expectDeletion(lines, "__Host-appxprompt_oauth_state")
    expect(lines.find((l) => l.startsWith("__Host-appxprompt_session=tok;"))).toMatch(/; Path=\/;.*; Secure;/)
  })

  it("refuses a social sign-in with no state cookie, and still clears it", async () => {
    const complete = await import("@/app/api/auth/social/complete/route")
    const response = await complete.POST(
      new Request("https://appxprompt.com/api/auth/social/complete", {
        method: "POST",
        body: JSON.stringify({ token: "tok", state: "s" }),
      }),
    )
    expect(response.status).toBe(400)
    expectDeletion(setCookies(), "__Host-appxprompt_oauth_state")
  })
})

describe("the locale cookie", () => {
  it("reads __Host-appxprompt-locale first, then the legacy name", async () => {
    const { requestLocale } = await import("@/i18n/request")
    state.request = { "__Host-appxprompt-locale": "ar", "appxprompt-locale": "en" }
    expect(await requestLocale()).toBe("ar")
    state.request = { "appxprompt-locale": "ar" }
    expect(await requestLocale()).toBe("ar")
    state.request = { "__Host-appxprompt-locale": "fr", "appxprompt-locale": "ar" }
    expect(await requestLocale()).toBe("ar")
    state.request = {}
    expect(await requestLocale()).toBe("en")
  })
})

describe("connect state cookies", () => {
  const CASES = [
    {
      name: "__Host-appxprompt_github_state",
      start: async () =>
        (await import("@/app/api/projects/[projectId]/github/connect/route")).GET(
          new NextRequest(`https://appxprompt.com/api/projects/${PROJECT_ID}/github/connect`),
          { params: Promise.resolve({ projectId: PROJECT_ID }) },
        ),
      callback: async () =>
        (await import("@/app/api/github/callback/route")).GET(new NextRequest("https://appxprompt.com/api/github/callback?state=x")),
      maxAge: 1800,
    },
    {
      name: "__Host-appxprompt_cloudhike_state",
      start: async () =>
        (await import("@/app/api/projects/[projectId]/backend/connect/route")).GET(
          new NextRequest(`https://appxprompt.com/api/projects/${PROJECT_ID}/backend/connect`),
          { params: Promise.resolve({ projectId: PROJECT_ID }) },
        ),
      callback: async () =>
        (await import("@/app/api/cloudhike/callback/route")).GET(new NextRequest("https://appxprompt.com/api/cloudhike/callback?state=x")),
      maxAge: 1800,
    },
    {
      name: "__Host-appxprompt_service_oauth_state",
      start: async () =>
        (await import("@/app/api/projects/[projectId]/services/[slug]/oauth/start/route")).GET(
          new NextRequest(`https://appxprompt.com/api/projects/${PROJECT_ID}/services/google-calendar/oauth/start`),
          { params: Promise.resolve({ projectId: PROJECT_ID, slug: "google-calendar" }) },
        ),
      callback: async () =>
        (await import("@/app/api/oauth/callback/route")).GET(new NextRequest("https://appxprompt.com/api/oauth/callback?state=x")),
      maxAge: 1800,
    },
  ]

  for (const c of CASES) {
    it(`sets ${c.name} at Path=/ for its real lifetime, and the callback deletes it at Path=/ with Secure`, async () => {
      signedIn({ "__Host-appxprompt_session": "new" })
      const started = await c.start()
      expect(started.status).toBe(307)
      const set = responseSetCookies(started).find((l) => l.startsWith(`${c.name}=`))
      expect(set, c.name).toBeDefined()
      expect(set).toMatch(/; Path=\/;/)
      expect(set).toMatch(new RegExp(`; Max-Age=${c.maxAge};`))
      expect(set).toMatch(/; Secure;/)
      expect(set).toMatch(/; HttpOnly;/)
      expect(set).not.toMatch(/domain/i)

      const back = await c.callback()
      expectDeletion(responseSetCookies(back), c.name)
    })
  }
})
