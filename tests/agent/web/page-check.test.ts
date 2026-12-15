import { randomBytes } from "node:crypto"

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createPageChecker, DEV_ERROR_LINE, pageCheckProblem, pageRelevantFiles } from "@/lib/agent/web/page-check"
import { cleanSiteOutput, cleanToolOutput, siteOutputSecrets } from "@/lib/agent/web/tool-output"
import type { SiteFile } from "@/lib/generated-site/files"
import { type SiteExecResult, SiteNotRunningError, type SiteResponse } from "@/lib/site-sandbox/runner"
import { siteInternalSecret, siteOwnerSecret, sitePreviewSecret } from "@/lib/site-sandbox/token"
import { DEV_LOG_PATH } from "@/site-template/appx/launch-config.mjs"

// A server key as newServerKey makes them: 43 characters of base64url, which no key pattern matches.
const SERVER_KEY = randomBytes(32).toString("base64url")

const store = vi.hoisted(() => ({
  loadProjectEnvironment: vi.fn(async (_projectId: string): Promise<{ env: Record<string, string>; secretNames: string[] }> => ({
    env: {},
    secretNames: [],
  })),
}))

vi.mock("@/lib/services/store", () => store)

const PAGE = "app/(marketing)/page.tsx"
const ok = (stdout: string): SiteExecResult => ({ exitCode: 0, stdout, stderr: "" })
const response = (status: number, body = "<html>"): SiteResponse => ({ status, headers: {}, body })

describe("cleanToolOutput", () => {
  it("strips ANSI codes and keys", () => {
    expect(cleanToolOutput("\u001b[31mError\u001b[0m sk-live-abcdefghijklmnopqrstuvwx")).not.toMatch(/\u001b|sk-live-abc/)
  })

  it("keeps the last 4000 characters", () => {
    expect(cleanToolOutput("x".repeat(5000))).toHaveLength(4000)
    expect(cleanToolOutput(`${"a".repeat(10)}${"b".repeat(4000)}`)).toBe("b".repeat(4000))
  })

  it("never keeps half of a surrogate pair", () => {
    const out = cleanToolOutput(`x${"😀".repeat(5)}`, 5)
    expect(out).toBe("😀😀")
    expect(out).not.toMatch(/^[\udc00-\udfff]/)
  })

  it("redacts each listed secret of 8 or more characters", () => {
    const secret = "Zq8-internal_secret_value"
    const out = cleanToolOutput(`APPX_INTERNAL_SECRET: '${secret}', short: 'abc', again ${secret}`, 4000, [secret, "abc"])
    expect(out).not.toContain(secret)
    expect(out.match(/\[redacted\]/g)).toHaveLength(2)
    expect(out).toContain("'abc'")
  })

  it("redacts a listed secret's URL-encoded, base64, base64url and hex forms too", () => {
    const secret = "s3cr+t/v@lue==?"
    const bytes = Buffer.from(secret)
    const hex = bytes.toString("hex")
    const forms = [encodeURIComponent(secret), bytes.toString("base64"), bytes.toString("base64url"), hex, hex.toUpperCase()]
    const out = cleanToolOutput(forms.map((form) => `x ${form}`).join("\n"), 4000, [secret])
    expect(out).toBe(forms.map(() => "x [redacted]").join("\n"))
  })

  it("redacts a secret before trimming, so no tail of it survives", () => {
    const secret = "0123456789abcdef"
    expect(cleanToolOutput(`${secret}tail`, 8, [secret])).toBe("ted]tail")
  })

  it("removes the preview VM's stamps, as they are and escaped", () => {
    const stamp = ` data-af-source="${PAGE}:3:main" data-af-version="0123abcd"`
    expect(cleanToolOutput(`> 3 |     <main${stamp} className="p-4">`)).toBe('> 3 |     <main className="p-4">')
    expect(cleanToolOutput(`data-msg="&lt;main${stamp.replaceAll('"', "&quot;")}&gt;"`)).toBe('data-msg="&lt;main&gt;"')
    expect(cleanSiteOutput(`"<main${stamp.replaceAll('"', '\\"')}>"`, "p1", [])).toBe('"<main>"')
  })

  it("cleanSiteOutput also redacts the project's preview tokens", () => {
    const token = `p1.7.1765000000.${"A".repeat(43)}`
    const out = cleanSiteOutput(`cookie: appx_preview=${token}; other p2.7.1.${"B".repeat(43)}`, "p1", [])
    expect(out).not.toContain(token)
    expect(out).toContain("[redacted]")
    expect(out).toContain(`p2.7.1.${"B".repeat(43)}`)
  })
})

describe("pageCheckProblem", () => {
  it("passes a 200 with a quiet dev log", () => {
    expect(pageCheckProblem({ status: 200, body: "<html>" }, "", [PAGE])).toBeNull()
  })

  it("fails a non-200 status", () => {
    expect(pageCheckProblem({ status: 500, body: "" }, "", [PAGE])).toMatch(/500/)
  })

  it("fails Next's error document", () => {
    expect(pageCheckProblem({ status: 200, body: '<html id="__next_error__">' }, "", [PAGE])).toMatch(/error/)
  })

  it("fails a dev error that names one of the page's files", () => {
    expect(pageCheckProblem({ status: 200, body: "<html>" }, " ⨯ ./app/(marketing)/page.tsx\nModule not found", [PAGE])).toMatch(
      /Module not found/,
    )
    expect(
      pageCheckProblem(
        { status: 200, body: "<html>" },
        "Error: boom\n    at /vercel/sandbox/site/components/booking/booking-form.tsx:4:9",
        [PAGE, "components/booking/booking-form.tsx"],
      ),
    ).toMatch(/boom/)
  })

  it("ignores a dev error that names only another page's files", () => {
    expect(pageCheckProblem({ status: 200, body: "<html>" }, " ⨯ ./app/(marketing)/about/page.tsx\nModule not found", [PAGE])).toBeNull()
    expect(pageCheckProblem({ status: 200, body: "<html>" }, "Error: something unrelated", [PAGE])).toBeNull()
  })

  it("only counts error lines, not a file named in a normal line", () => {
    expect(pageCheckProblem({ status: 200, body: "<html>" }, " ✓ Compiled ./app/(marketing)/page.tsx in 300ms", [PAGE])).toBeNull()
    expect(DEV_ERROR_LINE.test("Type error: x")).toBe(true)
  })
})

describe("failed Suspense boundaries in a 200", () => {
  const ok200 = (body: string) => pageCheckProblem({ status: 200, body }, "", [PAGE])

  it("fails a boundary React rendered as failed, with its message", () => {
    const body =
      '<main><!--$!--><template data-dgst="2193465" data-msg="Cannot read properties of undefined (reading &#x27;map&#x27;) &amp; more" data-stck="Error: x"></template><p>Loading</p><!--/$--></main>'
    expect(ok200(body)).toMatch(/Cannot read properties of undefined \(reading 'map'\) & more/)
  })

  it("fails a boundary that failed after streaming, with its message", () => {
    const body = '<div hidden id="S:0"></div><script>$RX=function(b,c,d,e,f){var a=1};;$RX("B:0","3341","boom \\u003c here","Error: boom\\n at x")</script>'
    expect(ok200(body)).toMatch(/boom < here/)
    expect(ok200('<script>$RX("B:1",null,"no digest")</script>')).toMatch(/no digest/)
  })

  it("fails a failed boundary even with no message", () => {
    expect(ok200("<!--$!--><template></template><!--/$-->")).toMatch(/failed/)
    expect(ok200('<script>$RX("B:2")</script>')).toMatch(/failed/)
  })

  it("passes next/dynamic's bail-out to client rendering", () => {
    expect(
      ok200('<!--$!--><template data-dgst="BAILOUT_TO_CLIENT_SIDE_RENDERING" data-msg="Bail out to client-side rendering: next/dynamic"></template><!--/$-->'),
    ).toBeNull()
    expect(ok200('<script>$RX("B:0","BAILOUT_TO_CLIENT_SIDE_RENDERING","Bail out to client-side rendering: next/dynamic")</script>')).toBeNull()
  })

  it("fails a real failure next to a bail-out", () => {
    const body =
      '<!--$!--><template data-dgst="BAILOUT_TO_CLIENT_SIDE_RENDERING"></template><!--/$--><script>$RX("B:3","99","db is down")</script>'
    expect(ok200(body)).toMatch(/db is down/)
  })

  it("ignores React's $RX definition and a resolved boundary", () => {
    expect(ok200("<script>$RX=function(b,c,d,e,f){var a=document.getElementById(b)};</script><!--$--><p>ok</p><!--/$-->")).toBeNull()
  })
})

describe("pageRelevantFiles", () => {
  const f = (path: string, content = ""): SiteFile => ({ path, content })

  it("follows the page's @/ imports through the stored files", () => {
    const files = [
      f(PAGE, 'import { BookingForm } from "@/components/booking/booking-form"\nimport { Button } from "@/components/ui/button"\nexport default function P() { return null }'),
      f("components/booking/booking-form.tsx", 'import { siteConfig } from "@/lib/site-config"\nimport type { X } from "@/lib/types"\nexport function BookingForm() { return null }'),
      f("lib/site-config.ts", 'import { a } from "@/lib/site-config"\nexport const siteConfig = {}'),
      f("lib/types.ts", "export type X = 1"),
      f("app/(marketing)/about/page.tsx", "export default function A() { return null }"),
    ]
    expect(pageRelevantFiles(PAGE, files)).toEqual([PAGE, "components/booking/booking-form.tsx", "lib/site-config.ts"])
  })

  it("keeps the page alone when its code doesn't parse", () => {
    expect(pageRelevantFiles(PAGE, [f(PAGE, "export default function (")])).toEqual([PAGE])
  })
})

describe("createPageChecker", () => {
  function fakeRunner(opts: { sizes: string[]; tail: string; response?: SiteResponse | Error }) {
    const sizes = [...opts.sizes]
    const exec = vi.fn(async (_projectId: string, cmd: string, _args: string[]): Promise<SiteExecResult> => {
      if (cmd === "wc") return ok(`${sizes.shift()} ${DEV_LOG_PATH}`)
      if (cmd === "tail") return ok(opts.tail)
      throw new Error(`unexpected ${cmd}`)
    })
    const request = vi.fn(async () => {
      if (opts.response instanceof Error) throw opts.response
      return opts.response ?? response(200)
    })
    return { exec, request }
  }

  it("reads only the dev output written after the request", async () => {
    const runner = fakeRunner({ sizes: ["120", "180"], tail: "" })
    const check = createPageChecker(runner, async () => [])
    expect(await check("p1", "/", [PAGE])).toEqual({ ok: true })
    expect(runner.exec.mock.calls.map((call) => [call[1], call[2]])).toEqual([
      ["wc", ["-c", DEV_LOG_PATH]],
      ["wc", ["-c", DEV_LOG_PATH]],
      ["tail", ["-c", "+121", DEV_LOG_PATH]],
    ])
    expect(runner.request).toHaveBeenCalledWith("p1", "/")
    expect(runner.request.mock.invocationCallOrder[0]).toBeGreaterThan(runner.exec.mock.invocationCallOrder[0])
    expect(runner.request.mock.invocationCallOrder[0]).toBeLessThan(runner.exec.mock.invocationCallOrder[1])
  })

  it("reads the whole log when it was emptied during the request", async () => {
    const runner = fakeRunner({ sizes: ["4000000", "90"], tail: "" })
    await createPageChecker(runner, async () => [])("p1", "/", [PAGE])
    expect(runner.exec.mock.calls[2][2]).toEqual(["-c", "+1", DEV_LOG_PATH])
  })

  it("returns the dev error with secrets removed", async () => {
    const secret = "internal-secret-123456"
    const runner = fakeRunner({ sizes: ["0", "50"], tail: `\u001b[31m ⨯ ./app/(marketing)/page.tsx\u001b[0m\nError: ${secret}` })
    const result = await createPageChecker(runner, async () => [secret])("p1", "/", [PAGE])
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.problem).toContain("./app/(marketing)/page.tsx")
    expect(result.problem).not.toContain(secret)
    expect(result.problem).not.toContain("\u001b")
  })

  it("quotes a dev error without the VM's stamps, still naming the page's file and line", async () => {
    const stamp = ` data-af-source="${PAGE}:3:main" data-af-version="0123abcd"`
    const tail = ` ⨯ ./${PAGE}:3:61\nError: boom\n> 3 |     <main${stamp} className={x}>\n    |                                                             ^`
    const result = await createPageChecker(fakeRunner({ sizes: ["0", "50"], tail }), async () => [])("p1", "/", [PAGE])
    expect(result).toEqual({ ok: false, problem: expect.stringContaining(`./${PAGE}:3:61`) })
    if (result.ok) return
    expect(result.problem).toContain("> 3 |     <main className={x}>")
    expect(result.problem).not.toContain("data-af")
  })

  it("doesn't count a stamp as naming a file", async () => {
    const tail = `Error: boom\n  2 | <div data-af-source="${PAGE}:2:div" data-af-version="0123abcd">`
    expect(await createPageChecker(fakeRunner({ sizes: ["0", "50"], tail }), async () => [])("p1", "/", [PAGE])).toEqual({ ok: true })
  })

  it("quotes a failed boundary's message without the VM's stamps", async () => {
    const body = `<!--$!--><template data-dgst="1" data-msg="bad &lt;main data-af-source=&quot;${PAGE}:3:main&quot; data-af-version=&quot;0123abcd&quot;&gt;"></template>`
    const result = await createPageChecker(fakeRunner({ sizes: ["0", "0"], tail: "", response: response(200, body) }), async () => [])("p1", "/", [PAGE])
    expect(result).toEqual({ ok: false, problem: expect.stringContaining("bad <main>") })
  })

  it("redacts secrets from a failed boundary's message", async () => {
    const secret = "internal-secret-123456"
    const body = `<!--$!--><template data-dgst="1" data-msg="env leaked ${secret}"></template>`
    const result = await createPageChecker(fakeRunner({ sizes: ["0", "0"], tail: "", response: response(200, body) }), async () => [secret])(
      "p1",
      "/",
      [PAGE],
    )
    expect(result).toEqual({ ok: false, problem: expect.stringContaining("env leaked [redacted]") })
  })

  it("fails a 500 even with a quiet log", async () => {
    const result = await createPageChecker(fakeRunner({ sizes: ["5", "5"], tail: "", response: response(500, "") }), async () => [])(
      "p1",
      "/services",
      [PAGE],
    )
    expect(result).toEqual({ ok: false, problem: expect.stringMatching(/500/) })
  })

  it("reports a VM that isn't running as one to retry", async () => {
    const result = await createPageChecker(fakeRunner({ sizes: ["5", "5"], tail: "", response: new SiteNotRunningError() }), async () => [])(
      "p1",
      "/",
      [PAGE],
    )
    expect(result).toEqual({ ok: false, problem: expect.any(String), retry: true })
  })

  it("treats a missing log as empty", async () => {
    const exec = vi.fn(async (): Promise<SiteExecResult> => ({ exitCode: 1, stdout: "", stderr: "No such file" }))
    const request = vi.fn(async () => response(200))
    expect(await createPageChecker({ exec, request }, async () => [])("p1", "/", [PAGE])).toEqual({ ok: true })
  })
})

describe("siteOutputSecrets", () => {
  beforeEach(() => {
    vi.stubEnv("CLOUDHIKE_ENCRYPTION_KEY", "test-key")
    store.loadProjectEnvironment.mockResolvedValue({ env: { APPXPROMPT_SERVER_KEY: SERVER_KEY, OPENAI_API_KEY: "sk-x" }, secretNames: [] })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    store.loadProjectEnvironment.mockReset()
  })

  it("lists every secret the VM holds: internal, preview, the preview's owner secret and the server key", async () => {
    expect(await siteOutputSecrets("p1")).toEqual([siteInternalSecret("p1"), sitePreviewSecret("p1"), siteOwnerSecret("p1", "preview"), SERVER_KEY])
    expect(cleanToolOutput(SERVER_KEY)).toBe(SERVER_KEY) // no key pattern catches it, so it has to be listed
  })

  it("leaves out a server key the project doesn't have", async () => {
    store.loadProjectEnvironment.mockResolvedValue({ env: {}, secretNames: [] })
    expect(await siteOutputSecrets("p1")).toEqual([siteInternalSecret("p1"), sitePreviewSecret("p1"), siteOwnerSecret("p1", "preview")])
  })

  it("throws rather than clean without them", async () => {
    store.loadProjectEnvironment.mockRejectedValue(new Error("db down"))
    await expect(siteOutputSecrets("p1")).rejects.toThrow("db down")
  })

  it("redacts the owner secret and the server key from the dev log and the page", async () => {
    const owner = siteOwnerSecret("p1", "preview")
    const tail = ` ⨯ ./${PAGE}\nError: APPX_OWNER_SECRET=${owner} APPXPROMPT_SERVER_KEY=${SERVER_KEY}`
    const body = `<!--$!--><template data-dgst="1" data-msg="leaked ${SERVER_KEY}"></template>`
    const runner = {
      exec: vi.fn(async (_id: string, cmd: string): Promise<SiteExecResult> => (cmd === "wc" ? ok(`0 ${DEV_LOG_PATH}`) : ok(tail))),
      request: vi.fn(async () => response(200, body)),
    }
    const result = await createPageChecker(runner, siteOutputSecrets)("p1", "/", [PAGE])
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.problem).toContain("APPX_OWNER_SECRET=[redacted]")
    expect(result.problem).not.toContain(owner)
    expect(result.problem).not.toContain(SERVER_KEY)
  })
})
