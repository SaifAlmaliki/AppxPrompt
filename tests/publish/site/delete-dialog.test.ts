import { createElement, type ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { NextIntlClientProvider } from "next-intl"
import { describe, expect, it, vi } from "vitest"

// The dialogs' text, rendered in place of their portals.
vi.mock("@/components/ui/alert-dialog", () => {
  const plain = ({ children }: { children?: ReactNode }) => createElement("div", null, children)
  return {
    AlertDialog: ({ open, children }: { open: boolean; children?: ReactNode }) => (open ? createElement("div", null, children) : null),
    AlertDialogAction: plain,
    AlertDialogCancel: plain,
    AlertDialogContent: plain,
    AlertDialogDescription: ({ children }: { children?: ReactNode }) => createElement("p", { "data-description": "" }, children),
    AlertDialogFooter: plain,
    AlertDialogHeader: plain,
    AlertDialogTitle: plain,
  }
})
vi.mock("@/components/ui/dialog", () => {
  const nothing = () => null
  return { Dialog: nothing, DialogContent: nothing, DialogDescription: nothing, DialogHeader: nothing, DialogTitle: nothing }
})
vi.mock("@/components/workspace/share-dialog", () => ({ ShareDialog: () => null }))
vi.mock("@/components/workspace/download-dialog", () => ({ DownloadDialog: () => null }))

import { ProjectDialogs } from "@/components/home/project-actions"
import type { ProjectPlatform, ProjectSummary } from "@/lib/projects"
import ar from "@/messages/ar.json"
import en from "@/messages/en.json"

function deleteDescription(platform: ProjectPlatform, locale: "en" | "ar" = "en") {
  const project = { id: "p1", name: "Physio Clinic", platform, role: "owner", status: "ready" } as ProjectSummary
  const html = renderToStaticMarkup(
    createElement(NextIntlClientProvider, {
      locale,
      messages: locale === "en" ? en : ar,
      children: createElement(ProjectDialogs, {
        project,
        kind: "delete",
        open: true,
        onOpenChange() {},
        onRenamed() {},
        onPublicChange() {},
        onDeleted() {},
      }),
    }),
  )
  return /<p data-description="">([^<]*)<\/p>/.exec(html)?.[1].replace(/&#x27;/g, "'")
}

describe("the delete dialog", () => {
  it("says a website's published site goes offline too", () => {
    expect(deleteDescription("web")).toBe(en.projects.delete.descriptionWebsite)
    expect(deleteDescription("web", "ar")).toBe(ar.projects.delete.descriptionWebsite)
  })

  it("keeps its text for a mobile project", () => {
    expect(deleteDescription("ios-android")).toBe(en.projects.delete.description)
  })
})
