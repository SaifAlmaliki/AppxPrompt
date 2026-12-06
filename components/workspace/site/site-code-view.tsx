"use client"

import * as React from "react"
import { useTranslations } from "next-intl"
import { ArrowDownIcon, Code2Icon } from "lucide-react"

import { useHighlightedCode } from "@/hooks/use-highlighted-code"
import type { SiteFile } from "@/lib/generated-site/files"
import type { SiteAgentState } from "@/lib/site-agent-state"
import {
  activeCodePath,
  atBottom,
  codeViewFiles,
  isWriting,
  selectCodeFile,
  type CodeFollowState,
} from "@/lib/site-code-follow"
import { buildFileTree, languageForPath } from "@/lib/workspace-data"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "@/components/ui/code-block"
import { FileTree } from "@/components/workspace/preview-panel"

const NO_SERVER_TESTS = {}

/** A website's files, as an app's Code tab shows them. While a build runs it follows the file being written. */
export function SiteCodeView({
  files,
  state,
  selection,
  onSelect,
}: {
  files: SiteFile[]
  state: CodeFollowState & Pick<SiteAgentState, "lastWritten">
  selection: string | null
  onSelect(selection: string | null): void
}) {
  const t = useTranslations("preview.code")
  const tSite = useTranslations("workspace.site.code")
  const shown = codeViewFiles(files, state.writing ?? state.lastWritten)
  // Code deltas change the code, not the paths, so the tree is built again only when a file comes or goes.
  const pathsKey = shown.map((file) => file.path).join("\n")
  const tree = React.useMemo(() => (pathsKey ? buildFileTree(pathsKey.split("\n")) : []), [pathsKey])
  const activePath = activeCodePath(shown, state, selection, state.lastWritten)
  const active = shown.find((file) => file.path === activePath)

  if (!active) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <span className="flex size-12 items-center justify-center rounded-2xl bg-linear-to-br from-indigo-100 to-fuchsia-100 text-violet-600">
          <Code2Icon className="size-5" />
        </span>
        <p className="text-sm font-medium">{t("emptyTitle")}</p>
        <p className="max-w-xs text-xs text-muted-foreground">{tSite("awaitingPlan")}</p>
      </div>
    )
  }

  const writingPath = state.status === "building" ? state.writing?.path : undefined

  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(140px,38%)_1fr]">
      <nav aria-label={t("filesLabel")} className="min-h-0 overflow-y-auto border-e border-border/60 bg-neutral-50/70 py-2">
        <p className="px-3 pb-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{t("files")}</p>
        <FileTree
          nodes={tree}
          depth={0}
          activePath={active.path}
          writingPath={writingPath}
          serverTests={NO_SERVER_TESTS}
          onSelect={(path) => onSelect(selectCodeFile(path, state))}
        />
      </nav>
      <div className="relative min-h-0 min-w-0">
        <SiteCodeFile path={active.path} code={active.code} writing={isWriting(active.path, state)} />
      </div>
    </div>
  )
}

/** One file. While it's being written it keeps the newest code in view, until the person scrolls up. */
function SiteCodeFile({ path, code, writing }: { path: string; code: string; writing: boolean }) {
  const t = useTranslations("workspace.site.code")
  const lines = useHighlightedCode(code, languageForPath(path))
  const contentRef = React.useRef<HTMLPreElement>(null)
  const [stuck, setStuck] = React.useState(writing)

  // Opening a file that's being written, or this file starting to be written, follows its end again.
  const [shownFile, setShownFile] = React.useState({ path, writing })
  if (shownFile.path !== path || shownFile.writing !== writing) {
    setShownFile({ path, writing })
    if (writing) setStuck(true)
  }

  const openedPath = React.useRef<string | null>(null)
  React.useLayoutEffect(() => {
    const el = contentRef.current
    if (!el) return
    const opened = openedPath.current !== path
    openedPath.current = path
    if (writing && stuck) el.scrollTop = el.scrollHeight
    // The same element shows every file, so one that isn't being written opens at its top.
    else if (opened) el.scrollTop = 0
  }, [path, code.length, writing, stuck])

  function jumpToLatest() {
    const el = contentRef.current
    if (el) el.scrollTop = el.scrollHeight
    setStuck(true)
  }

  return (
    <>
      <CodeBlock size="sm" dir="ltr" className="h-full min-h-0 rounded-none border-0">
        <CodeBlockHeader className="border-b border-border/60 pb-2">
          <CodeBlockTitle className="font-mono">{path}</CodeBlockTitle>
          <CodeBlockActions>
            {writing && (
              <span
                dir="auto"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-violet-500/10 px-2 py-0.5 text-[11px] font-medium text-violet-700"
              >
                <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-violet-500" />
                {t("writing")}
              </span>
            )}
            <CodeBlockCopyButton value={code} />
          </CodeBlockActions>
        </CodeBlockHeader>
        <CodeBlockContent
          ref={contentRef}
          onScroll={(event) => setStuck(atBottom(event.currentTarget))}
          lineNumbers
          className="flex-1"
        >
          {lines.map((line, i) => (
            <CodeBlockLine key={i}>{line}</CodeBlockLine>
          ))}
        </CodeBlockContent>
      </CodeBlock>
      {writing && !stuck && (
        <button
          type="button"
          onClick={jumpToLatest}
          className="absolute inset-x-0 bottom-4 mx-auto flex w-fit items-center gap-1.5 rounded-full bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white shadow-lg shadow-violet-900/20 transition-colors hover:bg-violet-700 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <ArrowDownIcon aria-hidden className="size-3.5" />
          {t("jumpToLatest")}
        </button>
      )}
    </>
  )
}
