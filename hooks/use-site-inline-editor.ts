"use client"

import * as React from "react"
import { useTranslations } from "next-intl"

import type { ImageRequest } from "@/hooks/use-inline-editor"
import type { useSiteAgent } from "@/hooks/use-site-agent"
import { useUpgradeDialog } from "@/components/billing/upgrade-dialog"
import { useAuth } from "@/lib/auth-client"
import { isUpgradeReason } from "@/lib/plans"
import { isAllowedSiteImage, usableSiteImageHosts } from "@/lib/site-image-hosts"
import {
  addSiteEdit,
  afterSiteSave,
  canEditAt,
  componentDisplayName,
  nextSiteSave,
  openSiteFile,
  siteRejectionKey,
  siteSaveFailure,
  type SiteEditedFile,
  type SiteSaveFailure,
} from "@/lib/site-edit-state"
import { isSiteComponentTag, SITE_ELEMENT_KIND_NAMES, siteElementKind, siteElementKindNamed, type SiteElementKind } from "@/lib/site-element-kind"
import type { SiteElementEdit, SiteElementInfo } from "@/lib/site-element-source"
import { sourceVersion, type InspectedSiteElement, type SiteRect } from "@/lib/site-inspector-protocol"
import { siteFileOwner, type SitePlan } from "@/lib/site-protocol"

type Agent = ReturnType<typeof useSiteAgent>
type ElementSource = typeof import("@/lib/site-element-source")

export type SiteEditorSelection = InspectedSiteElement & {
  file: string
  line: number
  kind: SiteElementKind
  /** Null until the file has come from the server and been read. */
  info: SiteElementInfo | null
  /** The plan's page or component is this file, so the owner may save to it. */
  saveable: boolean
  /** The server didn't give the file, so only the AI can change it. */
  unavailable: boolean
}

/** What an edit to the selected element says: anything but which element. */
export type SiteEditPatch = Omit<SiteElementEdit, "source">

const SAVE_DELAY_MS = 400
/** How long the preview has to show a save before the editor fetches the file again and writes it in once more. */
const PREVIEW_CATCH_UP_MS = 5000
const RESYNC_TIMEOUT_MS = 10_000

function parseLocation(source: string) {
  const match = source.match(/^(.+):(\d+):[A-Za-z_]\w*$/)
  return match ? { file: match[1], line: Number(match[2]) } : { file: "", line: 1 }
}

function ownerOf(plan: SitePlan | null, path: string) {
  return plan ? siteFileOwner(plan, path) : null
}

/** The image address the element has now: a section's `image.src`, or an image's `src`. Undefined when it's not a literal. */
function imageSrcOf(target: SiteEditorSelection, edit: SiteElementEdit | undefined) {
  const info = target.info
  if (info?.componentName) return edit?.image?.src ?? info.props?.find((prop) => prop.kind === "image-src")?.value
  // Only an image's src is written by an edit.
  return target.kind === "image" ? (edit?.src ?? info?.src) : undefined
}

/** The image address written in the code at an element, as inspectSiteElement read it. */
function imageLiteral(info: SiteElementInfo) {
  return info.componentName ? info.props?.find((prop) => prop.kind === "image-src")?.value : info.src
}

type RefusedImage = { url: string; alt?: string; message: string }

function imageRequestInit(request: ImageRequest, sourceUrl: string | undefined): RequestInit {
  if (request.action === "upload") {
    const body = new FormData()
    body.set("file", request.file)
    return { method: "POST", body }
  }
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request.action === "transform" ? { action: request.action, prompt: request.prompt, sourceUrl } : request),
  }
}

/** What an owner calls an element: its kind, or a component's name as words. */
export function useSiteElementLabel() {
  const t = useTranslations("workspace.site.elements")
  return React.useCallback((tag: string) => (isSiteComponentTag(tag) ? componentDisplayName(tag) : t(siteElementKind(tag))), [t])
}

/** What the agent calls an element, in English as mobile's are: its kind's name, or a component's name as words. */
export function siteElementAgentLabel(tag: string): string {
  return isSiteComponentTag(tag) ? componentDisplayName(tag) : SITE_ELEMENT_KIND_NAMES[siteElementKind(tag)]
}

/** The owner's words for a label sent to the agent: a kind in their language; a component's name as it was. */
export function useSiteSentElementLabel() {
  const t = useTranslations("workspace.site.elements")
  return React.useCallback(
    (label: string) => {
      const kind = siteElementKindNamed(label)
      return kind ? t(kind) : label
    },
    [t]
  )
}

/**
 * Edit mode in the website preview: what's selected, and the owner's hand edits as they go to the server. A file
 * opens only through the server's ownership check; the preview shows a change once the save has reached it.
 */
export function useSiteInlineEditor(projectId: string, agent: Agent, imageTools: boolean, readOnly: boolean, imageHosts: readonly string[]) {
  const { plan, busy, status, files: agentFiles, send, apply } = agent
  const locked = readOnly || busy || status === "building"
  const t = useTranslations("workspace.errors")
  const tSite = useTranslations("workspace.site.editor.saveProblems")
  const tEditor = useTranslations("workspace.site.editor")
  const openUpgrade = useUpgradeDialog()
  const { refresh: refreshAccount } = useAuth()

  const [editing, setEditing] = React.useState(false)
  const [selected, setSelected] = React.useState<Omit<SiteEditorSelection, "info" | "unavailable"> | null>(null)
  const [attached, setAttached] = React.useState(false)
  const [storedFiles, setStoredFiles] = React.useState<Record<string, SiteEditedFile>>({})
  const [unavailable, setUnavailable] = React.useState<Record<string, true>>({})
  const [inspected, setInspected] = React.useState<{ key: string; source: string; revision: number; info: SiteElementInfo } | null>(null)
  const [saving, setSaving] = React.useState(false)
  const [saveError, setSaveError] = React.useState<{ failure: SiteSaveFailure; message: string } | null>(null)
  const [behindKey, setBehindKey] = React.useState<string | null>(null)
  const [selectParentSignal, setSelectParentSignal] = React.useState(0)
  const [clearSelectionSignal, setClearSelectionSignal] = React.useState(0)
  // Goes up when the fields' values change under them (an undo, a file opened again), so typed drafts start over.
  const [revision, setRevision] = React.useState(0)
  const bumpRevision = React.useCallback(() => setRevision((n) => n + 1), [])
  // By element, since an image keeps coming after the owner selects something else.
  const [imageJobs, setImageJobs] = React.useState<Record<string, ImageRequest["action"]>>({})
  const [imageErrors, setImageErrors] = React.useState<Record<string, string>>({})
  // How many images each element has been given, so its image fields start again from the new one.
  const [imageResults, setImageResults] = React.useState<Record<string, number>>({})
  const imageJobsRef = React.useRef(imageJobs)
  // An image that was made and paid for but couldn't go where it was asked for, until it's put in or discarded.
  const [refusedImage, setRefusedImage] = React.useState<RefusedImage | null>(null)
  const refusedImageRef = React.useRef(refusedImage)

  const agentCode = React.useCallback((path: string) => agentFiles.find((file) => file.path === path)?.content, [agentFiles])

  // Once the agent changes a file, what it wrote is the truth, and the file is opened again when it's next needed.
  const files = React.useMemo(() => {
    const entries = Object.entries(storedFiles).filter(([path, file]) => {
      const code = agentCode(path)
      return code === undefined || code === file.saved
    })
    return entries.length === Object.keys(storedFiles).length ? storedFiles : Object.fromEntries(entries)
  }, [agentCode, storedFiles])

  const filesRef = React.useRef(files)
  const planRef = React.useRef(plan)
  const lockedRef = React.useRef(locked)
  const editingRef = React.useRef(editing)
  const selectedRef = React.useRef(selected)
  const attachedRef = React.useRef(attached)
  const agentCodeRef = React.useRef(agentCode)
  React.useEffect(() => {
    filesRef.current = files
    planRef.current = plan
    lockedRef.current = locked
    editingRef.current = editing
    selectedRef.current = selected
    attachedRef.current = attached
    agentCodeRef.current = agentCode
    if (files !== storedFiles) setStoredFiles(files)
  })

  const sourceRef = React.useRef<ElementSource | null>(null)
  const loadSource = React.useCallback(async () => {
    sourceRef.current ??= await import("@/lib/site-element-source")
    return sourceRef.current
  }, [])

  const setFile = React.useCallback((path: string, file: SiteEditedFile | null) => {
    const { [path]: _replaced, ...others } = filesRef.current
    filesRef.current = file ? { ...others, [path]: file } : others
    setStoredFiles((stored) => {
      const { [path]: _old, ...rest } = stored
      return file ? { ...rest, [path]: file } : rest
    })
  }, [])

  /** Puts a file's stored code into the agent's state, so the Code tab, the canvas and the page show it. */
  const showStored = React.useCallback(
    (path: string, content: string) => {
      if (agentCodeRef.current(path) !== content) apply({ type: "site-files", put: [{ path, content }], removed: [] })
    },
    [apply]
  )

  const fetchStored = React.useCallback(
    async (path: string): Promise<string | null> => {
      // The path is the frame's claim, so it only ever goes in the query, which the server checks.
      const response = await fetch(`/api/projects/${projectId}/site-files?${new URLSearchParams({ path })}`, { cache: "no-store" }).catch(() => null)
      const body = response?.ok ? await response.json().catch(() => null) : null
      return typeof body?.content === "string" ? body.content : null
    },
    [projectId]
  )

  const resync = React.useCallback(
    async (path: string) => {
      await fetch(`/api/projects/${projectId}/site-files`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path }),
        // The save queue waits for it, so a request that hangs mustn't hold the next save.
        signal: AbortSignal.timeout(RESYNC_TIMEOUT_MS),
      }).catch(() => null)
    },
    [projectId]
  )

  const opening = React.useRef(new Map<string, Promise<void>>())
  const openFile = React.useCallback(
    (path: string) => {
      if (filesRef.current[path] || opening.current.has(path)) return
      const done = fetchStored(path).then((content) => {
        opening.current.delete(path)
        if (content === null) {
          setUnavailable((current) => ({ ...current, [path]: true }))
          return
        }
        if (!filesRef.current[path]) {
          setFile(path, openSiteFile(content))
          bumpRevision()
        }
        showStored(path, content)
      })
      opening.current.set(path, done)
    },
    [bumpRevision, fetchStored, setFile, showStored]
  )

  // ---------- Saving ----------

  const saveTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const saveQueue = React.useRef<Promise<boolean>>(Promise.resolve(true))

  /** Writes each file's edits into its base and saves the ones the server doesn't have yet. */
  const saveNow = React.useCallback(async () => {
    const source = await loadSource()
    let ok = true
    for (const path of Object.keys(filesRef.current)) {
      const file = filesRef.current[path]
      if (!file) continue
      let save: ReturnType<typeof nextSiteSave>
      try {
        save = nextSiteSave(file, source.applySiteElementEdits)
      } catch {
        setSaveError({ failure: "failed", message: t("writeEditFailed") })
        ok = false
        continue
      }
      if (!save) continue
      // Only once there's something to send, so a flush with nothing waiting never says it's saving.
      setSaving(true)
      const response = await fetch(`/api/projects/${projectId}/site-files`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path, code: save.code, previous: save.previous }),
      }).catch(() => null)
      const body = await response?.json().catch(() => null)
      if (!response?.ok || typeof body?.code !== "string") {
        const failure = siteSaveFailure(response?.status ?? null, body)
        // The site's own words where the server's are an app's, or the checker's, which are for the agent.
        const message =
          failure === "busy"
            ? tSite("busy")
            : failure === "changed"
              ? tSite("changed")
              : failure === "rejected"
                ? tSite(siteRejectionKey(body))
                : typeof body?.error === "string"
                  ? body.error
                  : failure === "offline"
                    ? t("saveEditOffline")
                    : t("saveEditFailed")
        setSaveError({ failure, message })
        ok = false
        continue
      }
      setSaveError(null)
      const code: string = body.code
      const latest = filesRef.current[path]
      if (latest) setFile(path, afterSiteSave(latest, save.sent, code))
      apply({ type: "site-files", put: [{ path, content: code }], removed: [] })
      // Saved, but the preview didn't get it: write it in again, before the next save can reach it.
      if (body.synced === false) await resync(path)
    }
    return ok
  }, [apply, loadSource, projectId, resync, setFile, t, tSite])

  /** Saves in order, so a newer edit can't arrive before an older one. */
  const flush = React.useCallback(() => {
    clearTimeout(saveTimer.current)
    saveTimer.current = undefined
    saveQueue.current = saveQueue.current.then(saveNow, saveNow).finally(() => setSaving(false))
    return saveQueue.current
  }, [saveNow])

  const scheduleSave = React.useCallback(() => {
    clearTimeout(saveTimer.current)
    saveTimer.current = setTimeout(() => void flush(), SAVE_DELAY_MS)
  }, [flush])

  // An edit made just before leaving the page still has to be saved.
  React.useEffect(() => {
    function onBeforeUnload(event: BeforeUnloadEvent) {
      const unsaved = Object.values(filesRef.current).some((file) => Object.keys(file.edits).length > 0)
      if (saveTimer.current === undefined && !unsaved && Object.keys(imageJobsRef.current).length === 0) return
      void flush()
      event.preventDefault()
    }
    window.addEventListener("beforeunload", onBeforeUnload)
    return () => window.removeEventListener("beforeunload", onBeforeUnload)
  }, [flush])

  // ---------- Edit mode ----------

  const reset = React.useCallback(() => {
    setSelected(null)
    setAttached(false)
    // The next selection, even of the same element, is read again from the code as it is by then.
    setInspected(null)
  }, [])

  const exit = React.useCallback(() => {
    setEditing(false)
    reset()
    if (saveTimer.current !== undefined) void flush()
  }, [flush, reset])

  const enter = React.useCallback(() => {
    if (lockedRef.current) return
    reset()
    setEditing(true)
    void loadSource()
  }, [loadSource, reset])

  // Editing stops while the agent works on the site. What couldn't be saved goes once it's done.
  React.useEffect(() => {
    if (locked) {
      setEditing(false)
      reset()
    } else if (saveError?.failure === "busy") {
      void flush()
    }
    // Only when the lock changes: a failed save shouldn't retry on its own in a loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locked])

  /** What the inspector says was picked. Only a claim: the file opens only if the server agrees it's editable. */
  const handleSelected = React.useCallback(
    (element: InspectedSiteElement | null) => {
      if (!editingRef.current || lockedRef.current) return
      if (!element) return reset()
      const { file, line } = parseLocation(element.source)
      const saveable = ownerOf(planRef.current, file) !== null
      setSelected((current) =>
        // The same element drawn again, such as after a save reached the preview.
        current?.source === element.source
          ? { ...current, ...element }
          : { ...element, file, line, kind: siteElementKind(element.tag), saveable }
      )
      if (selectedRef.current?.source !== element.source) setAttached(true)
    },
    [reset]
  )

  const handleMoved = React.useCallback((rect: SiteRect) => {
    setSelected((current) => current && { ...current, rect })
  }, [])

  /** A page loaded in the frame: nothing on it is selected yet. */
  const handleReady = React.useCallback(() => reset(), [reset])

  // The selected file opens once, from the server.
  React.useEffect(() => {
    if (selected?.saveable && !files[selected.file] && !unavailable[selected.file]) openFile(selected.file)
  }, [files, openFile, selected?.file, selected?.saveable, unavailable])

  const selectedFile = selected ? files[selected.file] : undefined
  const fileMatches = Boolean(selected && selectedFile && canEditAt(selectedFile, selected.version))
  const infoKey = selected && selectedFile && fileMatches ? `${selected.source}@${selectedFile.baseVersion}` : null

  // The element as the code says, from the code the preview drew it from.
  const infoSource = selected?.source
  const infoBase = selectedFile?.base
  const inspectedKey = inspected?.key
  const inspectedRevision = inspected?.revision
  React.useEffect(() => {
    if (!infoKey || infoSource === undefined || infoBase === undefined) return
    if (inspectedKey === infoKey && inspectedRevision === revision) return
    let cancelled = false
    void loadSource().then((module) => {
      if (!cancelled) setInspected({ key: infoKey, source: infoSource, revision, info: module.inspectSiteElement(infoBase, infoSource) })
    })
    return () => {
      cancelled = true
    }
  }, [infoBase, infoKey, infoSource, inspectedKey, inspectedRevision, loadSource, revision])

  const selection: SiteEditorSelection | null = selected
    ? {
        ...selected,
        // While the preview catches up with a save, the element is as last read. After an undo or once the file is
        // opened again (the revision moved on) it's read again first, so the fields never start from old values.
        info: selectedFile && inspected?.source === selected.source && inspected.revision === revision ? inspected.info : null,
        unavailable: Boolean(unavailable[selected.file]),
      }
    : null
  const selectionRef = React.useRef(selection)
  React.useEffect(() => {
    selectionRef.current = selection
  })

  // ---------- Waiting for the preview ----------

  /** The preview still draws the selection from other code than the file's: a save on its way, or one it missed. */
  const waitingForSave = Boolean(selected && selectedFile && !fileMatches)
  const waitingKey = waitingForSave && selected && selectedFile ? `${selected.file}@${selectedFile.baseVersion}@${selected.version}` : null
  const waitingKeyRef = React.useRef(waitingKey)
  React.useEffect(() => {
    waitingKeyRef.current = waitingKey
  })
  const caughtUp = React.useRef(new Set<string>())

  const waitingPath = selected?.file
  const waitingVersion = selected?.version
  React.useEffect(() => {
    if (!waitingKey || saving || saveError || !waitingPath || !waitingVersion || caughtUp.current.has(waitingKey)) return
    const path = waitingPath
    const version = waitingVersion
    const key = waitingKey
    const timer = setTimeout(async () => {
      if (saveTimer.current !== undefined || waitingKeyRef.current !== key) return
      caughtUp.current.add(key)
      const content = await fetchStored(path)
      const current = filesRef.current[path]
      if (content === null || !current) return
      // Changed somewhere else: the stored code is the base now.
      if (content !== current.saved) {
        setFile(path, openSiteFile(content))
        setInspected(null)
        bumpRevision()
        showStored(path, content)
      }
      if (sourceVersion(content) !== version) await resync(path)
      setTimeout(() => {
        if (waitingKeyRef.current === key) setBehindKey(key)
      }, PREVIEW_CATCH_UP_MS)
    }, PREVIEW_CATCH_UP_MS)
    return () => clearTimeout(timer)
  }, [bumpRevision, fetchStored, resync, saveError, saving, setFile, showStored, waitingKey, waitingPath, waitingVersion])

  // ---------- Edits ----------

  /** Edits made while the preview still draws the element from other code, kept until it draws it from the file's. */
  const held = React.useRef<{ source: string; patches: SiteEditPatch[] } | null>(null)

  /** An edit to `target`, selected or not by now. False when it couldn't go in. */
  const editElement = React.useCallback(
    (target: SiteEditorSelection, patch: SiteEditPatch) => {
      if (!target.saveable || !target.info?.editable || lockedRef.current) return false
      // The element as the preview draws it now, if it's still selected.
      const selectedNow = selectionRef.current?.source === target.source
      const element = selectedNow ? selectionRef.current! : target
      const file = filesRef.current[element.file]
      if (!file) return false
      setSaveError(null)
      // Its stamp names a line of other code, so the edit waits for the preview rather than land somewhere else.
      if (!canEditAt(file, element.version)) {
        if (!selectedNow) return false
        held.current = { source: element.source, patches: [...(held.current?.source === element.source ? held.current.patches : []), patch] }
        return true
      }
      setFile(element.file, addSiteEdit(file, { ...patch, source: element.source }))
      scheduleSave()
      return true
    },
    [scheduleSave, setFile]
  )

  const updateSelected = React.useCallback(
    (patch: SiteEditPatch) => {
      const target = selectionRef.current
      if (target) editElement(target, patch)
    },
    [editElement]
  )

  // Once the preview draws the element from the file's code, what was held goes in.
  React.useEffect(() => {
    const waiting = held.current
    if (!waiting || !selected || waiting.source !== selected.source) {
      if (waiting && selected?.source !== waiting.source) held.current = null
      return
    }
    if (!fileMatches || !selectedFile) return
    held.current = null
    setFile(selected.file, waiting.patches.reduce((file, patch) => addSiteEdit(file, { ...patch, source: waiting.source }), selectedFile))
    scheduleSave()
  }, [fileMatches, scheduleSave, selected, selectedFile, setFile])

  /** Why the site can't show `src`, or null when it can: an https address on one of the site's image hosts. */
  const imageSrcProblem = React.useCallback(
    async (src: string) => {
      const { isSiteImageSrc } = await import("@/lib/site-class-tokens")
      if (!isSiteImageSrc(src)) return tEditor("imageInvalid")
      if (isAllowedSiteImage(src, imageHosts)) return null
      const hosts = usableSiteImageHosts(imageHosts)
      return hosts.length > 0 ? tEditor("imageHostOnly", { hosts: hosts.join(", ") }) : tEditor("imageNoHosts")
    },
    [imageHosts, tEditor]
  )

  /** A new image address for the selected image, or for a section's image, which the site must be able to show. */
  const setImage = React.useCallback(
    async (image: { src?: string; alt?: string }) => {
      const target = selectionRef.current
      if (!target) return false
      if (image.src !== undefined && (await imageSrcProblem(image.src)) !== null) return false
      return editElement(target, target.info?.componentName ? { image } : image)
    },
    [editElement, imageSrcProblem]
  )

  /** Puts the image that couldn't go where it was made into the selected image instead, with nothing more to pay. */
  const applyRefusedImage = React.useCallback(() => {
    const refused = refusedImageRef.current
    const target = selectionRef.current
    if (!refused || lockedRef.current || !target?.saveable || !target.info?.editable || imageSrcOf(target, filesRef.current[target.file]?.edits[target.source]) === undefined) return false
    const image = refused.alt === undefined ? { src: refused.url } : { src: refused.url, alt: refused.alt }
    if (!editElement(target, target.info.componentName ? { image } : image)) return false
    refusedImageRef.current = null
    setRefusedImage(null)
    setImageResults((results) => ({ ...results, [target.source]: (results[target.source] ?? 0) + 1 }))
    return true
  }, [editElement])

  const discardRefusedImage = React.useCallback(() => {
    refusedImageRef.current = null
    setRefusedImage(null)
  }, [])

  /**
   * Gets a new image for the selected image, or a section's, from the images route (an AI image costs a credit, given
   * back if it fails) and puts it in like any other edit. This can take a minute, so the result goes to the element
   * this started on, whatever's selected by then. Other edits to the file may be saved meanwhile: the image still goes
   * in while the code at the element's line is still that element, with the image it had. Otherwise it's kept, paid
   * for, for the owner to put in an image they pick. A generated image's description becomes its alt text.
   */
  const changeImage = React.useCallback(
    async (request: ImageRequest) => {
      const picked = selectionRef.current
      if (!picked?.saveable || !picked.info?.editable || lockedRef.current || imageJobsRef.current[picked.source]) return false
      const { source, file: path } = picked
      const { isSiteImageSrc } = await import("@/lib/site-class-tokens")
      const current = imageSrcOf(picked, filesRef.current[path]?.edits[source])
      // Only a literal address can be replaced, and only an https one can be the source of a change.
      if (current === undefined || (request.action === "transform" && !isSiteImageSrc(current))) return false

      imageJobsRef.current = { ...imageJobsRef.current, [source]: request.action }
      setImageJobs(imageJobsRef.current)
      setImageErrors(({ [source]: _cleared, ...others }) => others)
      const finish = () => {
        const { [source]: _done, ...others } = imageJobsRef.current
        imageJobsRef.current = others
        setImageJobs(others)
      }
      try {
        // What's waiting goes first, so the element is read from the code as saved.
        await flush()
        const target = selectionRef.current?.source === source ? selectionRef.current : picked
        const parser = await loadSource()
        const startedOn = filesRef.current[path]?.base
        if (startedOn === undefined || !target.info?.editable) throw new Error(t("imageFailed"))
        const before = parser.inspectSiteElement(startedOn, source)
        const beforeOrdinal = parser.siteElementOrdinal(startedOn, source)
        // Nothing written there to replace, so nothing is asked for, or paid.
        if (!before.editable || imageLiteral(before) === undefined || !beforeOrdinal) throw new Error(t("imageFailed"))
        const sourceUrl = imageSrcOf(target, filesRef.current[path]?.edits[source]) ?? current
        const response = await fetch(`/api/projects/${projectId}/images`, imageRequestInit(request, sourceUrl))
        const body = await response.json().catch(() => null)
        if (isUpgradeReason(body?.code)) openUpgrade(body.code)
        if (!response.ok || typeof body?.url !== "string") throw new Error(typeof body?.error === "string" ? body.error : t("imageFailed"))
        void refreshAccount()
        if (!isSiteImageSrc(body.url)) throw new Error(t("imageFailed"))
        const problem = await imageSrcProblem(body.url)
        if (problem !== null) throw new Error(problem)
        const url: string = body.url
        const image = request.action === "generate" ? { src: url, alt: request.prompt } : { src: url }

        // An element is known by its line, so the code at its line must still be it, with the image it had, and the
        // same one of its kind: another of the same tag can have moved onto that line.
        const file = filesRef.current[path]
        const after = file && !lockedRef.current ? parser.inspectSiteElement(file.base, source) : null
        const afterOrdinal = after?.editable ? parser.siteElementOrdinal(file!.base, source) : null
        const same =
          after?.editable &&
          imageLiteral(after) === imageLiteral(before) &&
          afterOrdinal?.index === beforeOrdinal.index &&
          afterOrdinal.count === beforeOrdinal.count
        if (!file || !after || !same) {
          refusedImageRef.current = { url, alt: request.action === "generate" ? request.prompt : undefined, message: tSite("imageRefused") }
          setRefusedImage(refusedImageRef.current)
          return false
        }
        setFile(path, addSiteEdit(file, { ...(after.componentName ? { image } : image), source }))
        scheduleSave()
        setImageResults((results) => ({ ...results, [source]: (results[source] ?? 0) + 1 }))
        return true
      } catch (cause) {
        const message = cause instanceof TypeError ? t("network") : (cause as Error).message
        setImageErrors((errors) => ({ ...errors, [source]: message }))
        return false
      } finally {
        finish()
      }
    },
    [flush, imageSrcProblem, loadSource, openUpgrade, projectId, refreshAccount, scheduleSave, setFile, t, tSite]
  )

  const resetSelected = React.useCallback(() => {
    const target = selectionRef.current
    const file = target && filesRef.current[target.file]
    if (held.current?.source === target?.source) held.current = null
    if (!target || !file?.edits[target.source]) return
    const { [target.source]: _removed, ...edits } = file.edits
    setFile(target.file, { ...file, edits })
    bumpRevision()
    scheduleSave()
  }, [bumpRevision, scheduleSave, setFile])

  /** Drops what's open of the selected file, unsaved edits included, and gets it from the server again. */
  const reloadFile = React.useCallback(() => {
    const target = selectionRef.current
    clearTimeout(saveTimer.current)
    saveTimer.current = undefined
    setSaveError(null)
    held.current = null
    setInspected(null)
    bumpRevision()
    if (!target) return
    setFile(target.file, null)
    setUnavailable(({ [target.file]: _cleared, ...others }) => others)
  }, [bumpRevision, setFile])

  // ---------- Chat ----------

  const screenName = React.useCallback((path: string) => {
    const owner = ownerOf(planRef.current, path)
    if (owner?.kind === "page") return owner.page.name
    if (owner?.kind === "component") return owner.name
    return path.replace(/^(app|components)\/|\.tsx$/g, "")
  }, [])

  /** Saves what's waiting, then sends the message with the selected element if it's attached, or if `aboutSelection`. */
  const sendMessage = React.useCallback(
    async (content: string, aboutSelection = false) => {
      await flush()
      const current = aboutSelection || attachedRef.current ? selectionRef.current : null
      if (!current) return send({ action: "message", content })
      const file = filesRef.current[current.file]
      let line = current.line
      let snippet = ""
      // The stamp names a line of the code the preview runs; the snippet and line are where it is with the edits in.
      if (file && canEditAt(file, current.version)) {
        const found = await loadSource()
          .then((module) => module.siteElementInCurrentCode(file.base, Object.values(file.edits), current.source))
          .catch(() => null)
        if (found) {
          line = found.line
          snippet = found.snippet
        }
      }
      const sent = await send({
        action: "message",
        content,
        element: { file: current.file, line, label: siteElementAgentLabel(current.tag), screen: screenName(current.file), snippet },
      })
      if (sent) setAttached(false)
      return sent
    },
    [flush, loadSource, screenName, send]
  )

  return {
    locked,
    readOnly,
    editing,
    selection,
    attached,
    saving,
    saveError: saveError?.message ?? null,
    saveFailure: saveError?.failure ?? null,
    waitingForSave,
    /** The preview didn't show the last save even after it was written in again. */
    previewBehind: waitingKey !== null && behindKey === waitingKey,
    selectedEdit: selection ? files[selection.file]?.edits[selection.source] : undefined,
    /** Keys the editor's fields, so an undo or a file opened again shows the stored values, not old drafts. */
    revision,
    imageTools,
    selectedImageJob: selection ? imageJobs[selection.source] : undefined,
    selectedImageError: selection ? imageErrors[selection.source] : undefined,
    /** Goes up each time the selection gets a new image, so its image fields show it rather than what was typed. */
    selectedImageResult: selection ? (imageResults[selection.source] ?? 0) : 0,
    /** A paid-for image that couldn't go where it was made, and why: the owner can put it in the selected image. */
    refusedImage: refusedImage && {
      message: refusedImage.message,
      // Whether it can go in what's selected now: an image, or a section's, whose address is written in the code.
      canUse: Boolean(
        !locked &&
          selection?.saveable &&
          selection.info?.editable &&
          imageSrcOf(selection, files[selection.file]?.edits[selection.source]) !== undefined
      ),
    },
    imageHosts,
    applyRefusedImage,
    discardRefusedImage,
    selectParentSignal,
    clearSelectionSignal,
    enter,
    exit,
    handleSelected,
    handleMoved,
    handleReady,
    updateSelected,
    setImage,
    changeImage,
    resetSelected,
    reloadFile,
    retrySave: flush,
    sendMessage,
    selectParent: React.useCallback(() => setSelectParentSignal((n) => n + 1), []),
    clearSelection: React.useCallback(() => {
      setClearSelectionSignal((n) => n + 1)
      reset()
    }, [reset]),
    detach: React.useCallback(() => setAttached(false), []),
  }
}

export type SiteInlineEditor = ReturnType<typeof useSiteInlineEditor>
