"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { DownloadIcon, GithubIcon } from "lucide-react"

import { projectSlug } from "@/lib/generated-app/export-project"
import type { GitHubConnectResult } from "@/lib/github-protocol"
import type { SitePlan } from "@/lib/site-protocol"
import { DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { DownloadDialog } from "@/components/workspace/download-dialog"
import { GitHubDialog } from "@/components/workspace/github-dialog"

type SiteExportActions = {
  readOnly: boolean
  openDownload: () => void
  openPush: () => void
}

const SiteExportActionsContext = React.createContext<SiteExportActions | null>(null)

/**
 * Download and Push for the header's Export menu. Rendered inside that menu, so it is not a second button.
 * The dialogs stay mounted here, outside the menu popup, and open on their own after a GitHub return.
 */
export function SiteExportMenu({
  project,
  githubConnectResult,
  beforeExport,
  readOnly,
  children,
}: {
  project: { id: string; title: string; plan: SitePlan | null }
  githubConnectResult: GitHubConnectResult | null
  /** Saves edits still on their way. When there is no editor, this resolves true. */
  beforeExport: () => Promise<boolean>
  readOnly: boolean
  children?: React.ReactNode
}) {
  const [downloadOpen, setDownloadOpen] = React.useState(false)
  const [githubOpen, setGithubOpen] = React.useState(!readOnly && githubConnectResult !== null)
  const [githubNotice, setGithubNotice] = React.useState(readOnly ? null : githubConnectResult)
  const name = project.plan?.siteName || project.title

  React.useEffect(() => {
    if (githubConnectResult) window.history.replaceState(null, "", window.location.pathname)
  }, [githubConnectResult])

  const actions = React.useMemo<SiteExportActions>(
    () => ({
      readOnly,
      openDownload: () => setDownloadOpen(true),
      openPush: () => setGithubOpen(true),
    }),
    [readOnly],
  )

  return (
    <SiteExportActionsContext.Provider value={actions}>
      {children}
      <DownloadDialog
        kind="site"
        projectId={project.id}
        open={downloadOpen}
        onOpenChange={setDownloadOpen}
        beforeExport={beforeExport}
      />
      {!readOnly && (
        <GitHubDialog
          projectId={project.id}
          projectName={name}
          defaultRepoName={projectSlug(name)}
          open={githubOpen}
          onOpenChange={(open) => {
            setGithubOpen(open)
            if (!open) setGithubNotice(null)
          }}
          connectResult={githubNotice}
          beforeExport={beforeExport}
        />
      )}
    </SiteExportActionsContext.Provider>
  )
}

/** The Download and Push rows. Nothing when the menu is shown without this export. */
export function SiteExportMenuItems() {
  const actions = React.useContext(SiteExportActionsContext)
  const t = useTranslations("workspace.header")
  if (!actions) return null
  return (
    <>
      <DropdownMenuItem className="rounded-xl py-2" onClick={actions.openDownload}>
        <DownloadIcon />
        {t("downloadZip")}
      </DropdownMenuItem>
      {!actions.readOnly && (
        <DropdownMenuItem className="rounded-xl py-2" onClick={actions.openPush}>
          <GithubIcon />
          {t("pushGitHub")}
        </DropdownMenuItem>
      )}
    </>
  )
}
