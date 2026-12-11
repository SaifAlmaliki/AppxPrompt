import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

import { describe, expect, it } from "vitest"

import { previewSiteFiles, stampSource } from "@/lib/generated-site/stamp"
import { isStamped, STAMP_ATTRIBUTE, unstampText, VERSION_ATTRIBUTE } from "@/lib/generated-site/stamp-marks"
import { sourceVersion } from "@/lib/site-inspector-protocol"

const PAGE = "app/(marketing)/page.tsx"
const code = `export default function Page() {\n  return (\n    <main className="p-4">\n      <h1>Hi</h1><p>a</p>\n      <>\n        <Link href="/a">A</Link>\n      </>\n    </main>\n  )\n}\n`

describe("sourceVersion", () => {
  it("is FNV-1a 32-bit of the code's UTF-8, as 8 lowercase hex digits", () => {
    expect(sourceVersion("")).toBe("811c9dc5")
    expect(sourceVersion("a")).toBe("e40c292c")
    expect(sourceVersion("foobar")).toBe("bf9cf968")
    expect(sourceVersion("é")).not.toBe(sourceVersion("e"))
    expect(sourceVersion(code)).toMatch(/^[0-9a-f]{8}$/)
  })
})

describe("stampSource", () => {
  it("stamps each element right after its tag name, without moving a line", () => {
    const out = stampSource(PAGE, code)
    expect(out.split("\n")).toHaveLength(code.split("\n").length)
    expect(out).toContain(`<main data-af-source="${PAGE}:3:main" data-af-version="${sourceVersion(code)}" className="p-4">`)
    expect(out).toContain(`data-af-source="${PAGE}:4:h1"`)
    expect(out).toContain(`data-af-source="${PAGE}:4:p"`)
    expect(out).toContain(`data-af-source="${PAGE}:6:Link"`)
    expect(out.match(/data-af-source=/g)).toHaveLength(4)
    expect(out.match(/data-af-version=/g)).toHaveLength(4)
    expect(isStamped(out)).toBe(true)
    expect(unstampText(out)).toBe(code)
  })

  it("leaves fragments, Suspense and StrictMode alone", () => {
    expect(stampSource("x.tsx", "<React.Fragment><div/></React.Fragment>")).not.toMatch(/Fragment data-af/)
    expect(stampSource("x.tsx", "<Fragment><div/></Fragment>")).not.toMatch(/Fragment data-af/)
    expect(stampSource("x.tsx", "<Suspense fallback={null}><div/></Suspense>")).not.toMatch(/Suspense data-af/)
    expect(stampSource("x.tsx", "<React.StrictMode><div/></React.StrictMode>")).not.toMatch(/StrictMode data-af/)
    expect(stampSource("x.tsx", "<React.Fragment><div/></React.Fragment>")).toContain(':1:div"')
  })

  it("names a member expression after its last part, and stamps after type arguments", () => {
    expect(stampSource("x.tsx", "const a = <motion.div />")).toContain(`<motion.div data-af-source="x.tsx:1:div"`)
    expect(stampSource("x.tsx", "const a = <Select<string> value=\"a\" />")).toContain(`<Select<string> data-af-source="x.tsx:1:Select"`)
  })

  it("returns code that doesn't parse unchanged", () => {
    expect(stampSource("x.tsx", "not (valid")).toBe("not (valid")
  })
})

describe("previewSiteFiles", () => {
  it("stamps the agent's .tsx files and leaves generated and other files as they are", () => {
    expect(previewSiteFiles([{ path: "app/(marketing)/error.tsx", content: "<div/>" }])[0].content).toBe("<div/>")
    expect(previewSiteFiles([{ path: "app/globals.css", content: "a{}" }])[0].content).toBe("a{}")
    expect(previewSiteFiles([{ path: "lib/data.ts", content: "export const a = 1" }])[0].content).toBe("export const a = 1")
    const [page] = previewSiteFiles([{ path: PAGE, content: code }])
    expect(page).toEqual({ path: PAGE, content: stampSource(PAGE, code) })
    expect(isStamped(page.content)).toBe(true)
  })

  it("doesn't change the files it was given", () => {
    const files = [{ path: PAGE, content: code }]
    previewSiteFiles(files)
    expect(files).toEqual([{ path: PAGE, content: code }])
  })
})

describe("the stamp marks", () => {
  it("name the attributes", () => {
    expect(STAMP_ATTRIBUTE).toBe("data-af-source")
    expect(VERSION_ATTRIBUTE).toBe("data-af-version")
  })

  it("isStamped finds either attribute", () => {
    expect(isStamped('<a data-af-source="x:1:a" />')).toBe(true)
    expect(isStamped('<a data-af-version="0123abcd" />')).toBe(true)
    expect(isStamped('<a data-source="x" />')).toBe(false)
  })

  it("unstampText removes stamps as they are, JSON-escaped and HTML-escaped", () => {
    const stamp = ` data-af-source="${PAGE}:3:main" data-af-version="0123abcd"`
    expect(unstampText(`  3 | <main${stamp} className="p-4">`)).toBe('  3 | <main className="p-4">')
    expect(unstampText(`"<main${stamp.replaceAll('"', '\\"')}>"`)).toBe('"<main>"')
    expect(unstampText(`&lt;main${stamp.replaceAll('"', "&quot;")}&gt;`)).toBe("&lt;main&gt;")
    expect(unstampText(`&lt;main${stamp.replaceAll('"', "&#34;")}&gt;`)).toBe("&lt;main&gt;")
    expect(unstampText(`&lt;main${stamp.replaceAll('"', "&#x22;")}&gt;`)).toBe("&lt;main&gt;")
    expect(unstampText('<a data-source="x" href="/">')).toBe('<a data-source="x" href="/">')
  })

  it("unstampText removes the stamps' names from tsc's type text", () => {
    // tsc 5's exact words for a stamped <Card /> that misses a prop.
    const ts2741 = `Property 'title' is missing in type '{ "data-af-source": string; "data-af-version": string; }' but required in type '{ title: string; }'`
    expect(unstampText(ts2741)).toBe(`Property 'title' is missing in type '{}' but required in type '{ title: string; }'`)
    const mixed = `Property 'count' is missing in type '{ "data-af-source": string; "data-af-version": string; title: string; }' but required in type '{ title: string; count: number; }'.`
    expect(unstampText(mixed)).toBe(`Property 'count' is missing in type '{ title: string; }' but required in type '{ title: string; count: number; }'.`)
    expect(unstampText(`type '{ 'data-af-source': string; 'data-af-version': string; title: string; }'`)).toBe(`type '{ title: string; }'`)
    expect(unstampText(`type '{ title: string; "data-af-source": "app/x.tsx:3:Card"; "data-af-version"?: string; }'`)).toBe(`type '{ title: string; }'`)
    expect(unstampText(`{"data-af-source":"app/x.tsx:3:p","data-af-version":"0123abcd","className":"p-4"}`)).toBe(`{"className":"p-4"}`)
    expect(unstampText("type '{ title: string; }'")).toBe("type '{ title: string; }'")
    // Only the type `string` itself, not a name that starts with it.
    expect(unstampText('const a = { "data-af-source": stringValue }')).toBe('const a = { "data-af-source": stringValue }')
  })

  it("unstampText removes every form isStamped finds", () => {
    const forms = [
      [`<p data-af-source='app/x.tsx:1:p' data-af-version='0123abcd'>x</p>`, "<p>x</p>"],
      [`<p data-af-source={"app/x.tsx:1:p"} data-af-version={\`0123abcd\`}>x</p>`, "<p>x</p>"],
      [`<p data-af-source = "app/x.tsx:1:p" data-af-version= "0123abcd">x</p>`, "<p>x</p>"],
      [`<main\n  data-af-source="app/x.tsx:1:main"\n  data-af-version="0123abcd"\n  className="p-4"\n>`, `<main\n  className="p-4"\n>`],
      [`&lt;p data-af-source=&#39;app/x.tsx:1:p&#39;&gt;`, "&lt;p&gt;"],
    ]
    for (const [stamped, clean] of forms) {
      expect(isStamped(stamped), stamped).toBe(true)
      expect(unstampText(stamped), stamped).toBe(clean)
      expect(isStamped(unstampText(stamped)), stamped).toBe(false)
    }
  })
})

describe("the stamping module", () => {
  const ROOT = join(__dirname, "..", "..")
  const sourceFiles = (dir: string): string[] => {
    let entries: string[]
    try {
      entries = readdirSync(dir)
    } catch {
      return []
    }
    return entries.flatMap((entry) => {
      const path = join(dir, entry)
      if (entry === "node_modules" || entry.startsWith(".")) return []
      if (statSync(path).isDirectory()) return sourceFiles(path)
      return /\.tsx?$/.test(entry) ? [path] : []
    })
  }

  it("is imported only by the site runner", () => {
    const importers = ["app", "lib", "components", "hooks", "scripts"]
      .flatMap((dir) => sourceFiles(join(ROOT, dir)))
      .filter((path) => /generated-site\/stamp["']/.test(readFileSync(path, "utf8")))
      .map((path) => relative(ROOT, path).split("\\").join("/"))
    expect(importers).toEqual(["lib/site-sandbox/vercel-site-runner.ts"])
  })
})
