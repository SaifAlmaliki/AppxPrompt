"use client"

// Loaded on demand, the first time the owner turns on Edit: it brings the class groups and the section library.

import * as React from "react"
import { useTranslations } from "next-intl"
import {
  AlignCenterIcon,
  AlignLeftIcon,
  AlignRightIcon,
  ArrowUpFromLineIcon,
  ArrowUpIcon,
  BoxIcon,
  CheckIcon,
  ChevronDownIcon,
  HeadingIcon,
  ImageIcon,
  LayoutTemplateIcon,
  LinkIcon,
  MousePointerClickIcon,
  PanelTopIcon,
  RotateCcwIcon,
  SmileIcon,
  SparklesIcon,
  SquareDashedMousePointerIcon,
  TextCursorInputIcon,
  TypeIcon,
  UploadIcon,
  WandSparklesIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react"

import { useSiteElementLabel, type SiteInlineEditor } from "@/hooks/use-site-inline-editor"
import { resolveSiteTheme, SITE_COLOR_TOKENS, type SiteColorToken } from "@/lib/generated-site/directions"
import { siteDirection } from "@/lib/site-canvas"
import { fieldsForKind, isSiteImageSrc, SITE_CLASS_GROUPS, type SiteClassGroup } from "@/lib/site-class-tokens"
import type { SiteElementKind } from "@/lib/site-element-kind"
import type { SiteComponentList, SiteComponentProp } from "@/lib/site-element-source"
import type { SitePlan } from "@/lib/site-protocol"
import { isAllowedSiteImage, usableSiteImageHosts } from "@/lib/site-image-hosts"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Spinner } from "@/components/ui/spinner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

type Messages = typeof import("@/messages/en.json")
type EditorMessages = Messages["workspace"]["site"]["editor"]
type PropKey = keyof EditorMessages["props"]
type OptionKey = keyof EditorMessages["options"]
type FontSizeKey = keyof EditorMessages["fontSizes"]

const KIND_ICONS: Record<SiteElementKind, LucideIcon> = {
  heading: HeadingIcon,
  text: TypeIcon,
  link: LinkIcon,
  button: MousePointerClickIcon,
  image: ImageIcon,
  input: TextCursorInputIcon,
  icon: SmileIcon,
  section: PanelTopIcon,
  container: BoxIcon,
}

const COLOR_GROUPS: ReadonlySet<SiteClassGroup> = new Set(["text-color", "bg-color", "border-color"])
const SPACING_GROUPS: ReadonlySet<SiteClassGroup> = new Set(["px", "py", "pt", "pb", "ps", "pe", "mt", "mb", "gap"])
const OPTION_GROUPS: Partial<Record<SiteClassGroup, { value: string; label: OptionKey; icon?: LucideIcon }[]>> = {
  // The icons show the start on the left, which a right-to-left page mirrors.
  "text-align": [
    { value: "text-start", label: "start", icon: AlignLeftIcon },
    { value: "text-center", label: "center", icon: AlignCenterIcon },
    { value: "text-end", label: "end", icon: AlignRightIcon },
  ],
  items: [
    { value: "items-start", label: "start" },
    { value: "items-center", label: "center" },
    { value: "items-end", label: "end" },
    { value: "items-stretch", label: "stretch" },
  ],
  justify: [
    { value: "justify-start", label: "start" },
    { value: "justify-center", label: "center" },
    { value: "justify-end", label: "end" },
    { value: "justify-between", label: "between" },
  ],
}

const PROP_KEYS: Record<string, PropKey> = {
  title: "title",
  eyebrow: "eyebrow",
  lede: "lede",
  text: "text",
  caption: "caption",
  note: "note",
  label: "label",
  tagline: "tagline",
  description: "description",
  placeholder: "placeholder",
  highlightLabel: "highlightLabel",
  siteName: "siteName",
  "aria-label": "ariaLabel",
  items: "items",
  services: "services",
  tiers: "tiers",
  details: "details",
  members: "members",
  question: "question",
  answer: "answer",
  name: "name",
  price: "price",
  period: "period",
  duration: "duration",
  quote: "quote",
  detail: "detail",
  role: "role",
  bio: "bio",
  value: "value",
}

/** A list item's fields that hold sentences rather than a few words, so they get room to wrap. */
const LONG_FIELDS: ReadonlySet<string> = new Set(["answer", "description", "text", "quote", "bio"])
/** A list with more items than this starts closed. */
const LIST_OPEN_UP_TO = 5

/** A prop's name as words, for one without a label of its own: "ctaLabel" is "Cta label". */
function propWords(name: string) {
  const words = name.replace(/[-_]+/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const inputClass =
  "h-8 min-w-0 rounded-lg border border-border/70 bg-white px-2 text-xs outline-none transition-colors focus-visible:border-violet-400 focus-visible:ring-2 focus-visible:ring-violet-400/25 disabled:opacity-60"

/** The colours of the site's theme as it's shown now, so the swatches are the page's own. */
function themeColors(plan: SitePlan | null): Record<SiteColorToken, string> | null {
  if (!plan) return null
  const { light, dark, defaultMode } = resolveSiteTheme(plan.design)
  return ((defaultMode === "dark" ? dark : light) ?? light ?? dark)?.colors ?? null
}

function FieldRow({ label, id, stacked = true, children, note }: { label: string; id?: string; stacked?: boolean; children: React.ReactNode; note?: string | false }) {
  return (
    <div className="space-y-1">
      <div className={cn("gap-2", stacked ? "flex flex-col gap-1.5" : "flex min-h-8 items-center justify-between")}>
        {id ? (
          <label htmlFor={id} className="shrink-0 text-xs text-muted-foreground">
            {label}
          </label>
        ) : (
          <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
        )}
        {children}
      </div>
      {note && <p className="text-[11px] leading-snug text-muted-foreground">{note}</p>}
    </div>
  )
}

function Note({ children, tone = "info" }: { children: React.ReactNode; tone?: "info" | "status" }) {
  return (
    <p
      role={tone === "status" ? "status" : undefined}
      className="rounded-lg bg-violet-500/8 px-2.5 py-1.5 text-[11px] leading-snug text-violet-800"
    >
      {children}
    </p>
  )
}

function HeaderAction({ label, children, ...props }: React.ComponentProps<typeof Button> & { label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            className="rounded-full text-muted-foreground hover:bg-violet-500/10 hover:text-violet-700"
            {...props}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/** A text the owner types, kept as typed while the preview catches up. A single line when `multiline` is false. */
function TextField({
  id,
  label,
  value,
  disabled,
  multiline = true,
  onChange,
}: {
  id: string
  label: string
  value: string
  disabled: boolean
  multiline?: boolean
  onChange: (text: string) => void
}) {
  const [draft, setDraft] = React.useState(value)
  if (!multiline) {
    return (
      <FieldRow label={label} id={id}>
        <input
          id={id}
          type="text"
          dir="auto"
          value={draft}
          disabled={disabled}
          onChange={(event) => {
            setDraft(event.target.value)
            onChange(event.target.value)
          }}
          className={inputClass}
        />
      </FieldRow>
    )
  }
  return (
    <FieldRow label={label} id={id}>
      <textarea
        id={id}
        dir="auto"
        value={draft}
        rows={Math.min(5, Math.ceil(draft.length / 34) || 1)}
        disabled={disabled}
        onChange={(event) => {
          setDraft(event.target.value)
          onChange(event.target.value)
        }}
        className={cn(inputClass, "h-auto min-h-8 resize-none py-1.5 leading-relaxed")}
      />
    </FieldRow>
  )
}

/** The copy in a section's list, item by item. Items are added, removed and reordered through the AI. */
function ListFields({
  idPrefix,
  list,
  edits,
  label,
  disabled,
  onChange,
}: {
  idPrefix: string
  list: SiteComponentList
  edits: Record<number, Record<string, string>> | undefined
  label: (name: string) => string
  disabled: boolean
  onChange: (index: number, field: string, value: string) => void
}) {
  const t = useTranslations("workspace.site.editor")
  const items = list.items.filter((item) => item.fields.length > 0)
  if (items.length === 0) return null
  // A long list starts closed, so the panel doesn't open onto a wall of fields. Closed, it keeps what's typed.
  return (
    <Collapsible defaultOpen={items.length <= LIST_OPEN_UP_TO}>
      <CollapsibleTrigger className="group flex w-full items-center justify-between gap-2 rounded-lg py-1 text-start text-xs font-medium text-foreground hover:text-violet-700">
        {t("listSummary", { label: label(list.prop), count: items.length })}
        <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground transition-transform group-data-panel-open:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent keepMounted className="space-y-2 pt-1">
        {items.map((item) => {
          const itemLabel = t("item", { n: item.index + 1 })
          return (
            <div key={item.index} role="group" aria-label={itemLabel} className="space-y-2 rounded-lg border border-border/60 p-2">
              <p aria-hidden className="text-[11px] font-medium text-muted-foreground">
                {itemLabel}
              </p>
              {item.fields.map((field) => (
                <TextField
                  key={field.name}
                  id={`${idPrefix}-${item.index}-${field.name}`}
                  label={label(field.name)}
                  // From what's stored, so the field doesn't change kind while it's typed in.
                  multiline={field.value.length > 80 || LONG_FIELDS.has(field.name)}
                  value={edits?.[item.index]?.[field.name] ?? field.value}
                  disabled={disabled}
                  onChange={(value) => onChange(item.index, field.name, value)}
                />
              ))}
            </div>
          )
        })}
      </CollapsibleContent>
    </Collapsible>
  )
}

type ImageTool = "generate" | "transform"

const IMAGE_TOOLS: { id: ImageTool; icon: LucideIcon }[] = [
  { id: "generate", icon: SparklesIcon },
  { id: "transform", icon: WandSparklesIcon },
]

function ImagePromptForm({
  label,
  placeholder,
  submitLabel,
  busy,
  disabled,
  onSubmit,
}: {
  label: string
  placeholder: string
  submitLabel: string
  busy: boolean
  disabled: boolean
  onSubmit: (prompt: string) => Promise<boolean>
}) {
  const [prompt, setPrompt] = React.useState("")

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    const content = prompt.trim()
    if (!content || busy || disabled) return
    if (await onSubmit(content)) setPrompt("")
  }

  return (
    <form onSubmit={submit} className="space-y-2">
      <textarea
        autoFocus
        dir="auto"
        aria-label={label}
        value={prompt}
        rows={3}
        maxLength={500}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(event) => setPrompt(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }
        }}
        className={cn(inputClass, "h-auto w-full resize-none py-1.5 leading-relaxed")}
      />
      <Button
        type="submit"
        disabled={!prompt.trim() || busy || disabled}
        className="h-8 w-full rounded-full bg-linear-to-br from-indigo-500 via-violet-500 to-fuchsia-500 text-xs text-white shadow-md shadow-violet-500/25 hover:opacity-95 disabled:from-muted disabled:to-muted disabled:text-muted-foreground disabled:opacity-100 disabled:shadow-none"
      >
        {busy ? <Spinner className="text-current" /> : <SparklesIcon />}
        {submitLabel}
      </Button>
    </form>
  )
}

/** The AI's image tools and an upload, for an image whose address is written in the code. */
function ImageTools({ editor, src, disabled }: { editor: SiteInlineEditor; src: string; disabled: boolean }) {
  const t = useTranslations("elementEditor.image")
  const { selectedImageJob: job, selectedImageError: imageError, changeImage } = editor
  const [tool, setTool] = React.useState<ImageTool | null>(null)
  const fileInput = React.useRef<HTMLInputElement>(null)
  const busy = Boolean(job)
  return (
    <div className="space-y-2">
      {job && <Note tone="status">{t(`progress.${job}`)}</Note>}
      {imageError && (
        <p role="alert" dir="auto" className="rounded-lg bg-red-50 px-2.5 py-1.5 text-[11px] leading-snug text-red-800">
          {imageError}
        </p>
      )}
      <div className="space-y-1">
        {IMAGE_TOOLS.map(({ id, icon: Icon }) => (
          <div key={id}>
            <button
              type="button"
              aria-expanded={tool === id}
              // A placeholder or an address that isn't https can only be replaced.
              disabled={disabled || (id === "transform" && !isSiteImageSrc(src))}
              onClick={() => setTool((open) => (open === id ? null : id))}
              className={cn(
                "flex h-8 w-full items-center gap-2 rounded-lg border border-border/70 bg-white px-2.5 text-xs font-medium transition-colors hover:border-violet-300 hover:text-violet-700 disabled:opacity-60",
                tool === id && "border-violet-300 bg-violet-500/5 text-violet-700"
              )}
            >
              <Icon className="size-3.5 shrink-0 text-violet-600" />
              {t(`tools.${id}`)}
            </button>
            {tool === id && (
              <div className="mt-1 mb-2 rounded-xl border border-border/60 bg-neutral-50/70 p-2">
                <ImagePromptForm
                  label={t(id === "generate" ? "describeGenerate" : "describeTransform")}
                  placeholder={t(id === "generate" ? "generatePlaceholder" : "transformPlaceholder")}
                  submitLabel={t(id === "generate" ? "generate" : "apply")}
                  busy={busy}
                  disabled={disabled}
                  onSubmit={(prompt) => changeImage({ action: id, prompt })}
                />
              </div>
            )}
          </div>
        ))}
        <input
          ref={fileInput}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/gif"
          aria-label={t("chooseFile")}
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ""
            if (file) void changeImage({ action: "upload", file })
          }}
        />
        <Button type="button" variant="outline" disabled={disabled || busy} onClick={() => fileInput.current?.click()} className="h-8 w-full rounded-full text-xs">
          {job === "upload" ? <Spinner /> : <UploadIcon />}
          {t("upload")}
        </Button>
      </div>
    </div>
  )
}

/** A paid-for image waiting for a place, wherever the panel is: it goes in the selected image, or is discarded. */
function RefusedImageNotice({ editor }: { editor: SiteInlineEditor }) {
  const t = useTranslations("workspace.site.editor.actions")
  const refused = editor.refusedImage
  if (!refused) return null
  return (
    <div role="alert" className="space-y-1.5 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] leading-snug text-amber-900">
      <p dir="auto">{refused.message}</p>
      <div className="flex flex-wrap gap-3">
        {refused.canUse && (
          <button type="button" disabled={Boolean(editor.selectedImageJob)} onClick={() => editor.applyRefusedImage()} className="font-semibold underline underline-offset-2 disabled:opacity-60">
            {t("useImage")}
          </button>
        )}
        <button type="button" onClick={editor.discardRefusedImage} className="font-semibold underline underline-offset-2">
          {t("discardImage")}
        </button>
      </div>
    </div>
  )
}

/** An image's address and its alt text, which can't be left empty, and with image tools the AI's and an upload. */
function ImageFields({
  editor,
  idPrefix,
  src,
  alt,
  disabled,
  onSrc,
  onAlt,
}: {
  editor: SiteInlineEditor
  idPrefix: string
  src: string | undefined
  alt: string | undefined
  disabled: boolean
  onSrc: (src: string) => Promise<boolean>
  onAlt: (alt: string) => void
}) {
  const t = useTranslations("workspace.site.editor")
  const [draft, setDraft] = React.useState(src ?? "")
  const [altDraft, setAltDraft] = React.useState(alt ?? "")
  const typed = draft !== "" && draft !== src
  const hosts = usableSiteImageHosts(editor.imageHosts)
  // An https address on a host the site doesn't allow would break its next/image and its img-src.
  const problem = !typed
    ? null
    : !isSiteImageSrc(draft)
      ? t("imageInvalid")
      : !isAllowedSiteImage(draft, hosts)
        ? hosts.length > 0
          ? t("imageHostOnly", { hosts: hosts.join(", ") })
          : t("imageNoHosts")
        : null
  const invalid = problem !== null
  const altMissing = altDraft.trim() === ""
  // While an image is on its way, a typed one would be replaced by it.
  const locked = disabled || Boolean(editor.selectedImageJob)
  return (
    <div className="space-y-2">
      {src !== undefined && (
        <FieldRow
          label={t("fields.imageSrc")}
          id={`${idPrefix}-src`}
          note={problem ?? (editor.imageTools ? t("imageHint") : t("imageToolsOff"))}
        >
          <input
            id={`${idPrefix}-src`}
            type="url"
            dir="ltr"
            spellCheck={false}
            value={draft}
            disabled={locked}
            aria-invalid={invalid}
            onChange={(event) => {
              setDraft(event.target.value)
              if (isSiteImageSrc(event.target.value) && isAllowedSiteImage(event.target.value, hosts)) void onSrc(event.target.value)
            }}
            className={cn(inputClass, invalid && "border-red-300")}
          />
        </FieldRow>
      )}
      {alt !== undefined && (
        <FieldRow label={t("fields.imageAlt")} id={`${idPrefix}-alt`} note={altMissing && t("altRequired")}>
          <input
            id={`${idPrefix}-alt`}
            type="text"
            dir="auto"
            required
            value={altDraft}
            disabled={locked}
            aria-invalid={altMissing}
            onChange={(event) => {
              setAltDraft(event.target.value)
              // Every image here says what it shows, so an empty one is never saved.
              if (event.target.value.trim() !== "") onAlt(event.target.value)
            }}
            className={cn(inputClass, altMissing && "border-red-300")}
          />
        </FieldRow>
      )}
      {src !== undefined && editor.imageTools && <ImageTools editor={editor} src={src} disabled={disabled} />}
    </div>
  )
}

function ColorSwatches({
  group,
  value,
  colors,
  disabled,
  onChange,
}: {
  group: SiteClassGroup
  value: string | null
  colors: Record<SiteColorToken, string> | null
  disabled: boolean
  onChange: (value: string | null) => void
}) {
  const t = useTranslations("workspace.site.editor")
  const prefix = SITE_CLASS_GROUPS[group].values[0].split("-")[0]
  const custom = value !== null && !SITE_CLASS_GROUPS[group].values.includes(value)
  return (
    <div role="radiogroup" aria-label={t(`fields.${group}` as "fields.text-color")} className="flex flex-wrap items-center gap-1">
      <button
        type="button"
        role="radio"
        aria-checked={value === null}
        disabled={disabled}
        onClick={() => onChange(null)}
        className={cn(
          "h-6 rounded-md border border-border/70 bg-white px-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:border-violet-300 disabled:opacity-60",
          value === null && "border-violet-400 text-violet-700"
        )}
      >
        {t("default")}
      </button>
      {SITE_COLOR_TOKENS.map((token) => {
        const option = `${prefix}-${token}`
        const label = t(`tokens.${token}`)
        return (
          <Tooltip key={token}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  role="radio"
                  aria-checked={value === option}
                  aria-label={label}
                  disabled={disabled}
                  onClick={() => onChange(option)}
                  className={cn(
                    "flex size-6 items-center justify-center rounded-md border border-black/10 transition-transform hover:scale-110 disabled:opacity-60",
                    value === option && "ring-2 ring-violet-500 ring-offset-1"
                  )}
                  style={{ background: colors?.[token] }}
                />
              }
            >
              {value === option && <CheckIcon className="size-3 text-white mix-blend-difference" />}
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
          </Tooltip>
        )
      })}
      {custom && <span className="px-1 text-[11px] text-muted-foreground">{t("custom")}</span>}
    </div>
  )
}

function ClassSelect({
  id,
  group,
  value,
  disabled,
  onChange,
}: {
  id: string
  group: SiteClassGroup
  value: string | null
  disabled: boolean
  onChange: (value: string | null) => void
}) {
  const t = useTranslations("workspace.site.editor")
  const values = SITE_CLASS_GROUPS[group].values
  const label = (option: string) => {
    const step = option.slice(option.indexOf("-") + 1)
    if (group === "font-size") return t(`fontSizes.${step as FontSizeKey}`)
    const px = Number(step) * 4
    return px === 0 ? t("none") : t("spacing", { px })
  }
  return (
    <select
      id={id}
      value={value ?? ""}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value || null)}
      className={cn(inputClass, "w-full")}
    >
      <option value="">{t("default")}</option>
      {value !== null && !values.includes(value) && (
        <option value={value} disabled>
          {t("custom")}
        </option>
      )}
      {values.map((option) => (
        <option key={option} value={option}>
          {label(option)}
        </option>
      ))}
    </select>
  )
}

function ClassOptions({
  group,
  value,
  siteDir,
  disabled,
  onChange,
}: {
  group: SiteClassGroup
  value: string | null
  /** The site's own direction, which says where its start is, whatever the workspace's language. */
  siteDir: "ltr" | "rtl"
  disabled: boolean
  onChange: (value: string | null) => void
}) {
  const t = useTranslations("workspace.site.editor")
  const options = OPTION_GROUPS[group] ?? []
  return (
    <div role="radiogroup" aria-label={t(`fields.${group}` as "fields.items")} className="flex flex-wrap gap-0.5 rounded-lg bg-muted/70 p-0.5">
      <button
        type="button"
        role="radio"
        aria-checked={value === null}
        disabled={disabled}
        onClick={() => onChange(null)}
        className={cn(
          "flex h-7 items-center justify-center rounded-md px-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-60",
          value === null && "bg-white text-violet-700 shadow-xs"
        )}
      >
        {t("default")}
      </button>
      {options.map(({ value: option, label, icon: Icon }) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={value === option}
          aria-label={t(`options.${label}`)}
          title={t(`options.${label}`)}
          disabled={disabled}
          onClick={() => onChange(option)}
          className={cn(
            "flex h-7 min-w-7 items-center justify-center rounded-md px-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-60",
            value === option && "bg-white text-violet-700 shadow-xs"
          )}
        >
          {Icon ? <Icon data-site-dir={siteDir} className={cn("size-3.5", siteDir === "rtl" && "-scale-x-100")} /> : t(`options.${label}`)}
        </button>
      ))}
    </div>
  )
}

function EditWithAi({ editor, label }: { editor: SiteInlineEditor; label: string }) {
  const t = useTranslations("elementEditor.ai")
  const [open, setOpen] = React.useState(false)
  const [prompt, setPrompt] = React.useState("")
  const [sending, setSending] = React.useState(false)
  const inputRef = React.useRef<HTMLInputElement>(null)

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    const content = prompt.trim()
    if (!content || sending) return
    setSending(true)
    const sent = await editor.sendMessage(content, true).catch(() => false)
    setSending(false)
    if (sent) setPrompt("")
  }

  if (!open) {
    return (
      <Button
        type="button"
        onClick={() => {
          setOpen(true)
          requestAnimationFrame(() => inputRef.current?.focus())
        }}
        className="h-8 w-full rounded-full bg-linear-to-br from-indigo-500 via-violet-500 to-fuchsia-500 text-xs text-white shadow-md shadow-violet-500/25 hover:opacity-95"
      >
        <SparklesIcon />
        {t("button")}
      </Button>
    )
  }
  return (
    <form onSubmit={submit} className="rounded-full bg-linear-to-br from-indigo-300/80 via-white to-fuchsia-300/80 p-px focus-within:from-indigo-400 focus-within:to-fuchsia-400">
      <div className="flex items-center gap-1 rounded-full bg-white py-0.5 pe-0.5 ps-2.5">
        <SparklesIcon className="size-3.5 shrink-0 text-violet-600" />
        <input
          ref={inputRef}
          type="text"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation()
              setOpen(false)
            }
          }}
          dir="auto"
          aria-label={t("inputLabel", { element: label.toLowerCase() })}
          placeholder={t("placeholder", { element: label.toLowerCase() })}
          className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground/70"
        />
        <Button
          type="submit"
          size="icon-sm"
          disabled={!prompt.trim() || sending}
          aria-label={t("send")}
          className="size-7 rounded-full bg-linear-to-br from-indigo-500 via-violet-500 to-fuchsia-500 text-white disabled:from-muted disabled:to-muted disabled:text-muted-foreground disabled:opacity-100"
        >
          {sending ? <Spinner className="text-current" /> : <ArrowUpIcon />}
        </Button>
      </div>
    </form>
  )
}

function SaveProblem({ editor, onStartPreview }: { editor: SiteInlineEditor; onStartPreview: () => void }) {
  const t = useTranslations("workspace.site.editor.actions")
  const tProblems = useTranslations("workspace.site.editor.saveProblems")
  const { saveError, saveFailure } = editor
  if (!saveError) return null
  // Both drop what isn't saved, so the button says so.
  const action =
    saveFailure === "changed"
      ? { label: t("reload"), run: editor.reloadFile }
      : saveFailure === "rejected"
        ? { label: t("discard"), run: editor.reloadFile }
        : saveFailure === "preview"
          ? { label: t("startPreview"), run: onStartPreview }
          : null
  const retry = saveFailure !== "tooBig" && saveFailure !== "busy" && saveFailure !== "changed" && saveFailure !== "rejected"
  return (
    <div role="alert" className="space-y-1.5 rounded-lg bg-red-50 px-2.5 py-1.5 text-[11px] leading-snug text-red-800">
      <p dir="auto">{saveError}</p>
      {saveFailure === "rejected" && <p>{tProblems("rejectedKept")}</p>}
      {(action || retry) && (
        <div className="flex flex-wrap gap-3">
          {action && (
            <button type="button" onClick={action.run} className="font-semibold underline underline-offset-2">
              {action.label}
            </button>
          )}
          {retry && (
            <button type="button" onClick={() => void editor.retrySave()} className="font-semibold underline underline-offset-2">
              {t("tryAgain")}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * The editor for what's selected in the website preview: the fields its kind has, in the site's own theme colours
 * and spacing steps, and the AI for everything else. Escape leaves edit mode, as it does in the preview.
 */
export function SiteElementEditor({
  editor,
  plan,
  onStartPreview,
  onReloadPreview,
}: {
  editor: SiteInlineEditor
  plan: SitePlan | null
  onStartPreview: () => void
  onReloadPreview: () => void
}) {
  const t = useTranslations("workspace.site.editor")
  const tHeader = useTranslations("elementEditor.header")
  const elementLabel = useSiteElementLabel()
  const { selection, selectedEdit } = editor
  const panelRef = React.useRef<HTMLElement>(null)
  const colors = React.useMemo(() => themeColors(plan), [plan])
  const siteDir = siteDirection(plan)
  const baseId = React.useId()

  // A new selection takes the keyboard there, so the fields are next.
  const source = selection?.source
  React.useEffect(() => {
    if (source) panelRef.current?.focus({ preventScroll: true })
  }, [source])

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault()
      editor.exit()
    }
  }

  const shell = "absolute end-3 z-20 flex w-[18rem] max-w-[calc(100%-1.5rem)] flex-col overflow-hidden rounded-2xl border border-white/70 bg-white shadow-[0_24px_64px_-20px_rgba(76,29,149,0.45)] ring-1 ring-black/[0.05] outline-none"

  if (!selection) {
    return (
      <aside ref={panelRef} tabIndex={-1} onKeyDown={onKeyDown} aria-label={t("empty.title")} className={cn(shell, "bottom-3 p-4")}>
        <span className="flex size-9 items-center justify-center rounded-xl bg-linear-to-br from-indigo-100 to-fuchsia-100 text-violet-700">
          <SquareDashedMousePointerIcon className="size-4" />
        </span>
        <h2 className="mt-3 text-sm font-semibold">{t("empty.title")}</h2>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t("empty.body")}</p>
        <p className="mt-3 flex gap-1.5 rounded-lg bg-muted/60 px-2.5 py-2 text-[11px] leading-snug text-muted-foreground">
          <LayoutTemplateIcon className="mt-px size-3.5 shrink-0" />
          {t("empty.shell")}
        </p>
        <div className="mt-3 empty:hidden">
          <RefusedImageNotice editor={editor} />
        </div>
        <Button type="button" variant="outline" size="sm" onClick={editor.exit} className="mt-3 rounded-full">
          {t("exit")}
        </Button>
      </aside>
    )
  }

  const { info } = selection
  const label = elementLabel(selection.tag)
  const Icon = KIND_ICONS[selection.kind]
  const shared = selection.file.startsWith("components/")
  const aiOnly = !selection.saveable || selection.unavailable || info?.editable === false
  const loading = !aiOnly && info === null
  const disabled = aiOnly || loading || editor.locked
  const classValue = (group: SiteClassGroup): string | null => {
    const edited = selectedEdit?.classes?.[group]
    return edited !== undefined ? edited : (info?.classes.current[group] ?? null)
  }
  const setClass = (group: SiteClassGroup, value: string | null) => editor.updateSelected({ classes: { [group]: value } })
  const fields = info?.componentName ? fieldsForKind(selection.kind).filter((field) => field !== "text" && field !== "image") : fieldsForKind(selection.kind)
  const classFields = fields.filter((field): field is SiteClassGroup => field !== "text" && field !== "image")
  const textProps = (info?.props ?? []).filter((prop): prop is SiteComponentProp & { kind: "text" } => prop.kind === "text")
  const imageSrc = info?.props?.find((prop) => prop.kind === "image-src")
  const imageAlt = info?.props?.find((prop) => prop.kind === "image-alt")
  const lists = (info?.lists ?? []).filter((list) => list.editable)
  // A list whose items hold copy worked out in code is partly the AI's too.
  const chatOnly = [...(info?.chatOnly ?? []), ...lists.filter((list) => list.items.some((item) => item.chatOnly?.length)).map((list) => list.prop)]
  const propLabel = (name: string) => (Object.hasOwn(PROP_KEYS, name) ? t(`props.${PROP_KEYS[name]}`) : propWords(name))

  return (
    <aside ref={panelRef} tabIndex={-1} onKeyDown={onKeyDown} aria-label={t("panel", { element: label })} className={cn(shell, "inset-y-3")}>
      <div className="flex items-center gap-2 border-b border-border/60 py-2 pe-1.5 ps-2.5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-linear-to-br from-indigo-100 to-fuchsia-100 text-violet-700">
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm leading-tight font-semibold">
            <bdi>{label}</bdi>
          </h2>
          {selection.label && (
            <p dir="auto" className="truncate text-[11px] leading-tight text-muted-foreground">
              {selection.label}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center">
          <HeaderAction label={tHeader("selectParent")} disabled={!selection.hasParent} onClick={editor.selectParent}>
            <ArrowUpFromLineIcon />
          </HeaderAction>
          <HeaderAction label={tHeader("undo")} disabled={!selectedEdit || disabled} onClick={editor.resetSelected}>
            <RotateCcwIcon />
          </HeaderAction>
          <HeaderAction label={tHeader("close")} onClick={editor.clearSelection}>
            <XIcon />
          </HeaderAction>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        <div className="space-y-1.5 empty:hidden">
          {aiOnly && <Note>{t("notes.aiOnly")}</Note>}
          {!aiOnly && shared && <Note>{t("notes.shared")}</Note>}
          {!aiOnly && selection.instances > 1 && <Note>{t("notes.repeats", { count: selection.instances })}</Note>}
          {loading && <Note tone="status">{t("loading")}</Note>}
          {!aiOnly && editor.waitingForSave && !editor.previewBehind && <Note tone="status">{t("waiting")}</Note>}
          {editor.previewBehind && (
            <div role="status" className="space-y-1 rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] leading-snug text-amber-900">
              <p>{t("behind")}</p>
              <button type="button" onClick={onReloadPreview} className="font-semibold underline underline-offset-2">
                {t("actions.reloadPreview")}
              </button>
            </div>
          )}
          {editor.saving && !editor.saveError && (
            <p role="status" className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
              <Spinner className="size-3" />
              {t("saving")}
            </p>
          )}
          <SaveProblem editor={editor} onStartPreview={onStartPreview} />
          <RefusedImageNotice editor={editor} />
        </div>

        {!aiOnly && info && (
          <div key={`${selection.source}@${editor.revision}`} className="space-y-3">
            {fields.includes("text") &&
              (info.text === null ? (
                <Note>{t("notes.textFromCode")}</Note>
              ) : (
                <TextField
                  id={`${baseId}-text`}
                  label={t("fields.text")}
                  value={selectedEdit?.text ?? info.text}
                  disabled={disabled}
                  onChange={(text) => editor.updateSelected({ text })}
                />
              ))}

            {fields.includes("image") && (
              <ImageFields
                key={editor.selectedImageResult}
                editor={editor}
                idPrefix={`${baseId}-image`}
                src={selectedEdit?.src ?? info.src}
                alt={selectedEdit?.alt ?? info.alt}
                disabled={disabled}
                onSrc={(src) => editor.setImage({ src })}
                onAlt={(alt) => editor.updateSelected({ alt })}
              />
            )}

            {textProps.map((prop) => (
              <TextField
                key={prop.name}
                id={`${baseId}-prop-${prop.name}`}
                label={propLabel(prop.name)}
                value={selectedEdit?.props?.[prop.name] ?? prop.value}
                disabled={disabled}
                onChange={(value) => editor.updateSelected({ props: { [prop.name]: value } })}
              />
            ))}

            {(imageSrc || imageAlt) && (
              <ImageFields
                key={editor.selectedImageResult}
                editor={editor}
                idPrefix={`${baseId}-prop-image`}
                src={imageSrc ? (selectedEdit?.image?.src ?? imageSrc.value) : undefined}
                alt={imageAlt ? (selectedEdit?.image?.alt ?? imageAlt.value) : undefined}
                disabled={disabled}
                onSrc={(src) => editor.setImage({ src })}
                onAlt={(alt) => editor.updateSelected({ image: { alt } })}
              />
            )}

            {(chatOnly.length > 0 || info.spread) && (
              <Note>
                {info.spread && t("notes.spread")} {chatOnly.length > 0 && t("notes.chatOnly", { names: chatOnly.map(propLabel).join(", ") })}
              </Note>
            )}

            {classFields.length > 0 &&
              (info.classes.editable ? (
                classFields.map((group) => {
                  const id = `${baseId}-${group}`
                  const note = info.classes.responsive.includes(group) && t("notes.responsive")
                  const fieldLabel = t(`fields.${group}` as "fields.px")
                  if (COLOR_GROUPS.has(group)) {
                    return (
                      <FieldRow key={group} label={fieldLabel} note={note}>
                        <ColorSwatches group={group} value={classValue(group)} colors={colors} disabled={disabled} onChange={(value) => setClass(group, value)} />
                      </FieldRow>
                    )
                  }
                  if (OPTION_GROUPS[group]) {
                    return (
                      <FieldRow key={group} label={fieldLabel} note={note}>
                        <ClassOptions group={group} value={classValue(group)} siteDir={siteDir} disabled={disabled} onChange={(value) => setClass(group, value)} />
                      </FieldRow>
                    )
                  }
                  if (SPACING_GROUPS.has(group) || group === "font-size") {
                    return (
                      <FieldRow key={group} label={fieldLabel} id={id} note={note}>
                        <ClassSelect id={id} group={group} value={classValue(group)} disabled={disabled} onChange={(value) => setClass(group, value)} />
                      </FieldRow>
                    )
                  }
                  return null
                })
              ) : (
                <Note>{t("notes.classesFromCode")}</Note>
              ))}

            {lists.map((list) => (
              <ListFields
                key={list.prop}
                idPrefix={`${baseId}-list-${list.prop}`}
                list={list}
                edits={selectedEdit?.lists?.[list.prop]}
                label={propLabel}
                disabled={disabled}
                onChange={(index, field, value) => editor.updateSelected({ lists: { [list.prop]: { [index]: { [field]: value } } } })}
              />
            ))}
          </div>
        )}
      </div>

      <div className="shrink-0 space-y-2 border-t border-border/60 p-2">
        <EditWithAi editor={editor} label={label} />
        <Button type="button" variant="ghost" size="sm" onClick={editor.exit} className="h-7 w-full rounded-full text-xs text-muted-foreground">
          {t("exit")}
        </Button>
      </div>
    </aside>
  )
}

export default SiteElementEditor
