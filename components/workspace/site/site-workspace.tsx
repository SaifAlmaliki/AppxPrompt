"use client"

import * as React from "react"
import dynamic from "next/dynamic"
import { useTranslations } from "next-intl"
import { ActivityIcon, Code2Icon, EyeIcon, GlobeIcon, LayoutGridIcon, MessageSquareIcon } from "lucide-react"

import { useSiteAgent } from "@/hooks/use-site-agent"
import { useSiteInlineEditor } from "@/hooks/use-site-inline-editor"
import { useSitePreview } from "@/hooks/use-site-preview"
import { useSiteTheme } from "@/hooks/use-site-theme"
import { useAuth } from "@/lib/auth-client"
import type { SiteFile } from "@/lib/generated-site/files"
import type { ProjectStatus } from "@/lib/projects"
import { selectCodeFile } from "@/lib/site-code-follow"
import { framedPreviewUrl } from "@/lib/site-preview-protocol"
import type { ProjectPage, SiteChatMessage, SitePlan } from "@/lib/site-protocol"
import { cn } from "@/lib/utils"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ActivityPanel } from "@/components/workspace/activity-panel"
import { SiteCanvas } from "@/components/workspace/site/site-canvas"
import { SiteChatPanel } from "@/components/workspace/site/site-chat-panel"
import { SiteCodeView } from "@/components/workspace/site/site-code-view"
import { SitePreview } from "@/components/workspace/site/site-preview"
import { SiteThemeSwitcher } from "@/components/workspace/site/site-theme-switcher"
import { SiteWorkspaceHeader } from "@/components/workspace/site/site-workspace-header"

// The editor brings the class groups and the whole section library, so it loads the first time Edit is on.
const SiteElementEditor = dynamic(() => import("@/components/workspace/site/site-element-editor"), { ssr: false })

const DESKTOP_QUERY = "(min-width: 1024px)"

function subscribe(onChange: () => void) {
  const mql = window.matchMedia(DESKTOP_QUERY)
  mql.addEventListener("change", onChange)
  return () => mql.removeEventListener("change", onChange)
}

const MOBILE_VIEWS = [
  { id: "chat", icon: MessageSquareIcon },
  { id: "canvas", icon: LayoutGridIcon },
  { id: "preview", icon: GlobeIcon },
] as const

type MobileView = (typeof MOBILE_VIEWS)[number]["id"]
type RightTab = "preview" | "code" | "activity"

/** A website project's workspace, in the mobile workspace's shell: chat, canvas, and Preview, Code and Activity. */
export function SiteWorkspace({
  project,
  credits,
  messages,
  pages,
  files,
  imageTools,
  imageHosts,
  readOnly,
}: {
  project: { id: string; title: string; status: ProjectStatus; plan: SitePlan | null }
  credits: number
  /** Whether ImageKit is set up, so an image can be made with the AI or uploaded rather than only given an address. */
  imageTools: boolean
  /** The hosts the site can show images from (lib/site-hosts.json's `images`), so an address typed in is checked. */
  imageHosts: string[]
  messages: SiteChatMessage[]
  pages: ProjectPage[]
  /** Every stored file this person may see: a viewer gets none of the server code. */
  files: SiteFile[]
  /** Someone the project was shared with, who can look but not change it. */
  readOnly: boolean
}) {
  const t = useTranslations("workspace")
  const tSite = useTranslations("workspace.site")
  const agent = useSiteAgent(
    project.id,
    { messages, status: project.status, plan: project.plan, pages, title: project.title, files },
    readOnly
  )
  // The only call: the preview tab, the canvas and the build share one status and one VM.
  // There's no site to run before the build has written its shell, so the interview starts no VM.
  const shellBuilt = Boolean(agent.plan?.buildSteps?.shell)
  const preview = useSitePreview(project.id, !readOnly && shellBuilt)
  const editor = useSiteInlineEditor(project.id, agent, imageTools, readOnly, imageHosts)
  // Only the owner switches themes; there's no switcher, and nothing posted to a frame, for a viewer.
  const theme = useSiteTheme(project.id, agent, !readOnly && Boolean(agent.plan))
  const { user, refresh: refreshAccount } = useAuth()

  // A build is charged when it starts, and what it didn't finish comes back if it fails.
  React.useEffect(() => {
    void refreshAccount()
  }, [agent.busy, agent.status, refreshAccount])

  const [path, setPath] = React.useState("/")
  const [rightTab, setRightTab] = React.useState<RightTab>("preview")

  // Assume desktop on the server; the three-panel layout is the main target.
  const isDesktop = React.useSyncExternalStore(
    subscribe,
    () => window.matchMedia(DESKTOP_QUERY).matches,
    () => true
  )
  const [mobileView, setMobileView] = React.useState<MobileView>("chat")

  const openPage = React.useCallback(
    (page: Pick<ProjectPage, "path">) => {
      setPath(page.path)
      setRightTab("preview")
      if (!isDesktop) setMobileView("preview")
    },
    [isDesktop]
  )

  // The file the person picked in the Code tab; null follows the file being written.
  const [codeSelection, setCodeSelection] = React.useState<string | null>(null)
  const { status: agentStatus, writing } = agent
  const openFile = React.useCallback(
    (filePath: string) => {
      setRightTab("code")
      setCodeSelection(selectCodeFile(filePath, { status: agentStatus, writing }))
      if (!isDesktop) setMobileView("preview")
    },
    [agentStatus, writing, isDesktop]
  )

  const header = (
    <SiteWorkspaceHeader
      projectId={project.id}
      name={agent.title}
      status={agent.status}
      credits={user?.credits ?? credits}
      readOnly={readOnly}
    />
  )
  const chat = <SiteChatPanel agent={agent} editor={editor} readOnly={readOnly} onOpenPage={openPage} onOpenFile={openFile} />
  // The status is null on the server, so `window` is only read in the browser. A viewer has none, and nor does a
  // site whose shell isn't written yet, so both see wireframes.
  const previewUrl = !readOnly && shellBuilt && preview.status ? framedPreviewUrl(preview.status, window.location.origin) : null
  const themeSwitcher =
    !readOnly && theme.direction && theme.themeId ? (
      <SiteThemeSwitcher direction={theme.direction} themeId={theme.themeId} onChange={theme.change} disabled={theme.disabled} />
    ) : null
  const canvas = (
    <SiteCanvas
      plan={agent.plan}
      pages={agent.pages}
      previewUrl={previewUrl}
      activity={agent.activity}
      onOpenPage={openPage}
      themeFrames={theme.frames}
      themeSwitcher={themeSwitcher}
    />
  )
  const right = (
    <Tabs
      value={rightTab}
      onValueChange={(value) => setRightTab(value as RightTab)}
      className="@container flex h-full min-h-0 gap-0 bg-white"
    >
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3">
        <TabsList className="h-8 rounded-full bg-muted/70 p-0.5">
          <TabsTrigger value="preview" className="rounded-full px-3 data-active:text-violet-700">
            <GlobeIcon />
            {tSite("tabs.preview")}
          </TabsTrigger>
          <TabsTrigger value="code" className="rounded-full px-3 data-active:text-violet-700">
            <Code2Icon />
            {tSite("tabs.code")}
          </TabsTrigger>
          {!readOnly && (
            <TabsTrigger value="activity" className="rounded-full px-3 data-active:text-violet-700">
              <ActivityIcon />
              {tSite("tabs.activity")}
            </TabsTrigger>
          )}
        </TabsList>
      </div>

      {/* Stays mounted, so switching tabs never reloads the site. */}
      <TabsContent value="preview" keepMounted className="relative flex min-h-0 flex-col bg-linear-to-b from-violet-50/60 to-white p-4 data-hidden:hidden">
        {readOnly ? (
          <div className="flex flex-1 items-center justify-center">
            <div className="max-w-sm rounded-[2rem] border border-border/60 bg-white/80 p-8 text-center">
              <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-linear-to-br from-indigo-100 to-fuchsia-100 text-violet-600">
                <EyeIcon aria-hidden className="size-5" />
              </span>
              <h2 className="mt-4 text-base font-semibold">{tSite("readOnly.title")}</h2>
              <p className="mt-2 text-sm text-muted-foreground">{tSite("readOnly.body")}</p>
            </div>
          </div>
        ) : !shellBuilt ? (
          <div className="flex flex-1 items-center justify-center">
            <div className="max-w-sm rounded-[2rem] border border-border/60 bg-white/80 p-8 text-center">
              <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-linear-to-br from-indigo-100 to-fuchsia-100 text-violet-600">
                <GlobeIcon aria-hidden className="size-5" />
              </span>
              <p className="mt-4 text-sm text-muted-foreground">{tSite("preview.awaitingBuild")}</p>
            </div>
          </div>
        ) : (
          <>
            <SitePreview preview={preview} title={agent.title} path={path} editor={editor} themeFrames={theme.frames} />
            {editor.editing && (
              <SiteElementEditor editor={editor} plan={agent.plan} onStartPreview={preview.retry} onReloadPreview={preview.reload} />
            )}
          </>
        )}
      </TabsContent>
      <TabsContent value="code" className="min-h-0">
        <SiteCodeView files={agent.files} state={agent} selection={codeSelection} onSelect={setCodeSelection} />
      </TabsContent>
      {!readOnly && (
        <TabsContent value="activity" className="min-h-0">
          <ActivityPanel projectId={project.id} />
        </TabsContent>
      )}
    </Tabs>
  )

  if (isDesktop) {
    return (
      <>
        {header}
        <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1">
          <ResizablePanel id="chat" defaultSize="24%" minSize={280} maxSize="40%">
            {chat}
          </ResizablePanel>
          <ResizableHandle className="hover:bg-violet-300 data-[separator=active]:bg-violet-400" />
          <ResizablePanel id="canvas" defaultSize="46%" minSize={320}>
            {canvas}
          </ResizablePanel>
          <ResizableHandle className="hover:bg-violet-300 data-[separator=active]:bg-violet-400" />
          <ResizablePanel id="preview" defaultSize="30%" minSize={340} maxSize="45%">
            {right}
          </ResizablePanel>
        </ResizablePanelGroup>
      </>
    )
  }

  return (
    <>
      {header}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1">
          {mobileView === "chat" && chat}
          {mobileView === "canvas" && canvas}
          {mobileView === "preview" && right}
        </div>
        <nav
          aria-label={t("sections.label")}
          className="grid shrink-0 grid-cols-3 gap-1 border-t border-border/60 bg-white p-1.5"
        >
          {MOBILE_VIEWS.map(({ id, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={mobileView === id}
              onClick={() => setMobileView(id)}
              className={cn(
                "flex flex-col items-center gap-0.5 rounded-xl py-1.5 text-[11px] font-medium transition-colors",
                mobileView === id
                  ? "bg-violet-500/10 text-violet-700"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Icon className="size-4" />
              {t(`sections.${id}`)}
            </button>
          ))}
        </nav>
      </div>
    </>
  )
}
