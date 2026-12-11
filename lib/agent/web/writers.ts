// The model calls that write a website: its foundation (collections and the site's own components), each component
// and page, a fix for a file that failed a check, and the design review of a page. Server only.

import { Agent, assistant, run, user, type AgentInputItem } from "@openai/agents"
import { z } from "zod"

import { COMPONENT_NAME, DATA_FIELD_TYPES, type DataCollection } from "@/lib/agent-protocol"
import { BUILDER_MODEL } from "@/lib/agent/config"
import { visibleCode } from "@/lib/agent/validate-screen"
import {
  SITE_COMPONENT_INSTRUCTIONS,
  SITE_FIX_INSTRUCTIONS,
  SITE_FOUNDATION_INSTRUCTIONS,
  SITE_PAGE_INSTRUCTIONS,
  SITE_REVIEW_INSTRUCTIONS,
  siteFixPrompt,
  siteFoundationPrompt,
  siteReviewPrompt,
} from "@/lib/agent/web/instructions"
import { siteFileCheck, type SiteFileContext, type SiteFileKind } from "@/lib/agent/web/validate-site-file"
import { isSafeSitePath } from "@/lib/generated-site/files"
import { checkSiteCollections, RESERVED_TYPE_NAMES, SitePlanError } from "@/lib/generated-site/generate/data"
import { SECTION_LIBRARY, SITE_TEMPLATE_EXPORTS, UI_KIT } from "@/lib/generated-site/sections"
import { unstampText } from "@/lib/generated-site/stamp-marks"
import { fillGeneratedImages, hasGeneratedImages } from "@/lib/imagekit"
import { type PlannedPage, type SiteComponent, siteComponentPath, type SitePlan } from "@/lib/site-protocol"

const foundationAgent = new Agent({ name: "AppxPrompt Site Foundation Designer", model: BUILDER_MODEL, instructions: SITE_FOUNDATION_INSTRUCTIONS })
const componentAgent = new Agent({ name: "AppxPrompt Site Component Builder", model: BUILDER_MODEL, instructions: SITE_COMPONENT_INSTRUCTIONS })
const pageAgent = new Agent({ name: "AppxPrompt Site Page Builder", model: BUILDER_MODEL, instructions: SITE_PAGE_INSTRUCTIONS })
const fixAgent = new Agent({ name: "AppxPrompt Site Fixer", model: BUILDER_MODEL, instructions: SITE_FIX_INSTRUCTIONS })
const reviewAgent = new Agent({ name: "AppxPrompt Site Design Reviewer", model: BUILDER_MODEL, instructions: SITE_REVIEW_INSTRUCTIONS })

/** Keeps the style reference prompt small. */
export const MAX_STYLE_REFERENCE = 8000

const MAX_FOUNDATION_ATTEMPTS = 2
const MAX_COMPONENTS = 6
const MAX_REVIEW_FIXES = 6

/** The style reference as a prompt holds it: whole lines, at most MAX_STYLE_REFERENCE characters. */
export function trimStyleReference(code: string | null): string | null {
  if (code === null || code.length <= MAX_STYLE_REFERENCE) return code
  const cut = code.slice(0, MAX_STYLE_REFERENCE)
  const end = cut.lastIndexOf("\n")
  return end > 0 ? cut.slice(0, end) : cut
}

/** The JSON object in a model's answer, which may be in a markdown fence or have words around it. */
function modelJson(text: string): unknown {
  const body = visibleCode(text.trim())
  return JSON.parse(body.slice(body.indexOf("{"), body.lastIndexOf("}") + 1))
}

// ---- The foundation ----

const foundationSchema = z.object({
  collections: z
    .array(
      z.object({
        name: z.string().min(1),
        typeName: z.string().min(1),
        fields: z.array(z.object({ name: z.string().min(1), type: z.enum(DATA_FIELD_TYPES), references: z.string().nullable().optional() })),
        items: z.array(z.record(z.string(), z.unknown())),
        shared: z.unknown().optional(),
      }),
    )
    .max(8),
  components: z.array(z.unknown()).default([]),
})

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/
const FEATURE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/**
 * The mobile foundation's rules: identifier names, references only to the answer's own collections and string item
 * ids. The names every record or object already has, and the type names the site's code uses, are kept, so
 * checkSiteCollections refuses them and the model is told why.
 */
function toCollections(collections: z.infer<typeof foundationSchema>["collections"]): DataCollection[] {
  const usable = collections.filter((c) => IDENTIFIER.test(c.name) && IDENTIFIER.test(c.typeName))
  const names = new Set(usable.map((c) => c.name))
  return usable.map((collection) => ({
    name: collection.name,
    typeName: collection.typeName,
    fields: collection.fields
      .filter((field) => IDENTIFIER.test(field.name))
      .map(({ name, type, references }) => ({
        name,
        type,
        references: type === "string" && references && names.has(references) ? references : null,
      })),
    items: collection.items.map((item, i) => ({ ...item, id: String(item.id ?? `${collection.name}-${i + 1}`) })),
    shared: collection.shared === true,
  }))
}

/** Names a component can't take: the template's sections, kit parts and their exports, and the types pages use. */
const TAKEN_COMPONENT_NAMES: ReadonlySet<string> = new Set([
  ...SECTION_LIBRARY.map((entry) => entry.name),
  ...UI_KIT.map((entry) => entry.name),
  ...Object.values(SITE_TEMPLATE_EXPORTS).flat(),
  ...RESERVED_TYPE_NAMES,
  "Link",
])

/** The usable components, in order: PascalCase, unique, a kebab-case feature ("shared" when none) and a purpose. Others are dropped. */
function toComponents(components: unknown[], collections: DataCollection[]): SiteComponent[] {
  // A page imports a record type and a component alike, so neither may have the other's name.
  const recordTypes = new Set(collections.flatMap((collection) => [collection.typeName, `New${collection.typeName}`]))
  const kept: SiteComponent[] = []
  const paths = new Set<string>()
  for (const candidate of components) {
    if (kept.length === MAX_COMPONENTS) break
    if (!candidate || typeof candidate !== "object") continue
    const { name, feature = "shared", purpose } = candidate as Record<string, unknown>
    if (typeof name !== "string" || !COMPONENT_NAME.test(name) || TAKEN_COMPONENT_NAMES.has(name) || recordTypes.has(name)) continue
    if (typeof feature !== "string" || !FEATURE.test(feature)) continue
    if (typeof purpose !== "string" || !purpose.trim()) continue
    const component = { name, feature, purpose: purpose.trim() }
    const path = siteComponentPath(component)
    // A "ui" or "sections" feature would land in the template's own folders.
    if (!isSafeSitePath(path)) continue
    if (kept.some((other) => other.name === name) || paths.has(path)) continue
    paths.add(path)
    kept.push(component)
  }
  return kept
}

function refusal(error: unknown): string {
  if (error instanceof SitePlanError) return error.message
  if (error instanceof z.ZodError) {
    const issue = error.issues[0]
    return `it didn't have the shape asked for (${issue.path.join(".") || "the answer"}: ${issue.message})`
  }
  return "it wasn't one JSON object"
}

/**
 * The site's collections and its own components. A refused answer gets one more try, told why. A failure doesn't stop
 * the build: the site then has no collections and its pages draw everything themselves. An abort throws.
 */
export async function generateSiteFoundation(
  plan: SitePlan,
  { signal }: { signal?: AbortSignal } = {},
): Promise<{ collections: DataCollection[]; components: SiteComponent[] }> {
  const prompt = user(siteFoundationPrompt(plan))
  let input: AgentInputItem[] = [prompt]
  for (let attempt = 1; attempt <= MAX_FOUNDATION_ATTEMPTS; attempt++) {
    signal?.throwIfAborted()
    let text = ""
    try {
      const result = await run(foundationAgent, input, { signal })
      signal?.throwIfAborted()
      text = String(result.finalOutput ?? "")
      const answer = foundationSchema.parse(modelJson(text))
      const collections = toCollections(answer.collections)
      checkSiteCollections(collections)
      return { collections, components: toComponents(answer.components, collections) }
    } catch (error) {
      if (signal?.aborted) throw error
      console.error(`Generating the site foundation failed (attempt ${attempt})`, error)
      const why = refusal(error).replace(/\.?$/, ".")
      input = [
        prompt,
        ...(text ? [assistant(text)] : []),
        user(`Your last answer was refused: ${why} Write the complete JSON object again with that fixed and everything else kept.`),
      ]
    }
  }
  return { collections: [], components: [] }
}

// ---- Components, pages and fixes ----

export type WriteInput = {
  /** The project, whose ImageKit folder the file's generated images go in. */
  projectId: string
  prompt: string
  path: string
  ctx: SiteFileContext
  signal: AbortSignal
  /** Each new part of the file's visible code, without a markdown fence. */
  onDelta(delta: string): void
  /** Called before a rewrite starts streaming, so a live view can start the file again. */
  onRewrite?(): void
  /** How long generating the file's images may take, from what's left of the build step. */
  timeLeftMs?: () => number
  /** Called before the file's generated images are made, only when it has some. */
  onImages?(): void
}

/** A fix is written from the file, its path and the problem, so it takes no prompt of its own. */
export type FixInput = Omit<WriteInput, "prompt"> & { code: string; problem: string }

type Writing = Pick<WriteInput, "projectId" | "signal" | "onDelta" | "timeLeftMs" | "onImages">

const PLACEHOLDER_SVG =
  "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 400 300' preserveAspectRatio='xMidYMid slice'>" +
  "<rect width='400' height='300' fill='#808080' fill-opacity='.16'/>" +
  "<path d='M150 190l35-40 25 28 20-18 35 30z' fill='#808080' fill-opacity='.4'/>" +
  "<circle cx='232' cy='128' r='12' fill='#808080' fill-opacity='.4'/></svg>"

/**
 * What a site shows for an image that couldn't be made: a translucent grey picture frame that sits on any theme.
 * A data: url, so the site's Content-Security-Policy (img-src 'self' data:) allows it and next/image shows it as it
 * is, unoptimized, with no remote host to configure. Encoded, so it holds no quote, space or "#".
 */
export const SITE_IMAGE_PLACEHOLDER = `data:image/svg+xml,${encodeURIComponent(PLACEHOLDER_SVG).replaceAll("'", "%27")}`

/**
 * The first fenced code block of an answer with words before or after it, or more than one block; otherwise the
 * visible code. Without any stamp the model copied from a quoted code frame of the preview VM's copy.
 */
function finishedCode(raw: string): string {
  const fences = raw.match(/(?:^|\n)[ \t]*```/g)?.length ?? 0
  const block = fences >= 2 ? /(?:^|\n)[ \t]*```[\w-]*[ \t]*\n([\s\S]*?)\n[ \t]*```/.exec(raw) : null
  if (!block) return unstampText(visibleCode(raw))
  const startsFenced = /^\s*```/.test(raw)
  const textAfter = raw.slice(block.index + block[0].length).trim() !== ""
  return unstampText(!startsFenced || fences > 2 || textAfter ? block[1] : visibleCode(raw))
}

/**
 * Streams one attempt at a file through `onDelta` and returns its finished code, with its generated images made and
 * moved to the project's folder, so the code never holds a url ImageKit hasn't finished. An image that couldn't be made
 * gets SITE_IMAGE_PLACEHOLDER, and `fellBack` says so. A stopped stream throws.
 */
async function writeOnce(
  agent: Agent,
  input: AgentInputItem[],
  { projectId, signal, onDelta, timeLeftMs, onImages }: Writing,
): Promise<{ code: string; fellBack: boolean }> {
  const result = await run(agent, input, { stream: true, signal })
  let raw = ""
  let shown = ""
  for await (const event of result) {
    if (event.type !== "raw_model_stream_event" || event.data.type !== "output_text_delta") continue
    raw += event.data.delta
    const next = visibleCode(raw)
    if (next.length > shown.length && next.startsWith(shown)) {
      onDelta(next.slice(shown.length))
      shown = next
    }
  }
  // A stopped stream ends without an error, so a file cut off here is never taken as finished.
  signal.throwIfAborted()
  await result.completed
  signal.throwIfAborted()
  const code = `${finishedCode(raw).trim()}\n`
  if (!hasGeneratedImages(code)) return { code, fellBack: false }
  onImages?.()
  let fellBack = false
  const filled = await fillGeneratedImages(projectId, code, timeLeftMs?.(), {
    placeholder: () => {
      fellBack = true
      return SITE_IMAGE_PLACEHOLDER
    },
  })
  signal.throwIfAborted()
  return { code: filled, fellBack }
}

/** Said in a rewrite when an image was a placeholder, so the model keeps it rather than asking for the image again. */
const KEEP_PLACEHOLDERS = `Keep every image src exactly as it is: an image that couldn't be made shows a placeholder (a data:image/svg+xml url), so leave it, and don't write another image url for it.`

/** Asks for a whole file again with `problems` fixed. `fellBack`: the file holds a placeholder image, which stays. */
export const rewriteRequest = (problems: string[], fellBack: boolean) =>
  `This file has problems:\n${problems.map((problem) => `- ${problem}`).join("\n")}\n${fellBack ? `${KEEP_PLACEHOLDERS}\n` : ""}Rewrite the complete file with these fixed and everything else kept. Reply with only the file.`

/**
 * Writes one of the site's components or pages, streaming its code. A file with any problem gets one rewrite. Fatal
 * problems left after it fail the file; style problems left are returned with the code. A first draft with only style
 * problems is kept when the rewrite breaks it. An abort throws.
 */
export async function writeSiteFile(kind: SiteFileKind, input: WriteInput): Promise<{ code: string; style: string[] } | { failed: string[] }> {
  const agent = kind === "page" ? pageAgent : componentAgent
  const check = (content: string) => siteFileCheck({ path: input.path, content }, input.ctx)
  const prompt = user(input.prompt)

  const first = await writeOnce(agent, [prompt], input)
  const draft = { code: first.code, ...check(first.code) }
  if (draft.fatal.length + draft.style.length === 0) return { code: draft.code, style: [] }

  input.signal.throwIfAborted()
  input.onRewrite?.()
  const rewrite = await writeOnce(agent, [prompt, assistant(draft.code), user(rewriteRequest([...draft.fatal, ...draft.style], first.fellBack))], input)
  const { fatal, style } = check(rewrite.code)
  if (fatal.length === 0) return { code: rewrite.code, style }
  if (draft.fatal.length === 0) return { code: draft.code, style: draft.style }
  return { failed: fatal }
}

/** One attempt at fixing a file that failed a check, streaming its code. Null when the fix still has fatal problems. An abort throws. */
export async function fixSiteFile(input: FixInput): Promise<string | null> {
  const { code } = await writeOnce(fixAgent, [user(siteFixPrompt({ path: input.path, code: input.code, problem: input.problem }))], input)
  return siteFileCheck({ path: input.path, content: code }, input.ctx).fatal.length > 0 ? null : code
}

// ---- The design review ----

/** Up to MAX_REVIEW_FIXES fixes for a page, trimmed and each once. None when the review fails or is stopped. */
export async function reviewSitePage(input: {
  plan: SitePlan
  page: PlannedPage
  code: string
  styleReference: string | null
  problems: string[]
  signal: AbortSignal
}): Promise<string[]> {
  const { signal, styleReference, ...rest } = input
  try {
    const result = await run(reviewAgent, siteReviewPrompt({ ...rest, styleReference: trimStyleReference(styleReference) }), { signal })
    if (signal.aborted) return []
    const fixes = (modelJson(String(result.finalOutput ?? "")) as { fixes?: unknown } | null)?.fixes
    if (!Array.isArray(fixes)) return []
    const kept = fixes.filter((fix): fix is string => typeof fix === "string").map((fix) => fix.trim()).filter(Boolean)
    return [...new Set(kept)].slice(0, MAX_REVIEW_FIXES)
  } catch (error) {
    if (!signal.aborted) console.error("Reviewing a site page failed", error)
    return []
  }
}
