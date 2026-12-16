"use client"

import * as React from "react"
import { formatDistanceToNow } from "date-fns"
import { ar } from "date-fns/locale/ar"
import { useLocale, useTranslations } from "next-intl"
import {
  AlertCircleIcon,
  BanIcon,
  CheckIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  GlobeIcon,
  LayoutDashboardIcon,
  Loader2Icon,
  RocketIcon,
  RotateCwIcon,
  WrenchIcon,
} from "lucide-react"

import type { SitePublishHook } from "@/hooks/use-site-publish"
import { useAuth } from "@/lib/auth-client"
import { isUpgradeReason } from "@/lib/plans"
import { openSiteAdmin } from "@/lib/site-admin-open"
import { SITE_PUBLISH_STEPS, fixItMessage, stepIndex, type SitePublishSummary } from "@/lib/site-publish-protocol"
import { cn } from "@/lib/utils"
import { useUpgradeDialog } from "@/components/billing/upgrade-dialog"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { CopyLinkButton } from "@/components/workspace/expo-qr-popover"
import { SiteDomainSection } from "@/components/workspace/site/site-domain-section"

const PRIMARY = "h-10 w-full rounded-full"

/** The header's Publish button, as mobile's, saying so while a publish runs. */
export function SitePublishButton({ active, onClick }: { active: boolean; onClick: () => void }) {
  const t = useTranslations("workspace.site.publish")
  const label = active ? t("publishing") : t("button")
  return (
    <Button
      onClick={onClick}
      aria-label={label}
      className="h-8 rounded-full bg-linear-to-r from-indigo-500 via-violet-500 to-fuchsia-500 px-3.5 text-white shadow-md shadow-violet-500/30 hover:opacity-95"
    >
      {active ? <Loader2Icon className="animate-spin" /> : <RocketIcon />}
      <span className="hidden sm:inline">{label}</span>
    </Button>
  )
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** A website's Publish dialog: where its site is online, a publish as it runs, and its address and badge. */
export function SitePublishDialog({
  projectId,
  open,
  onOpenChange,
  publishState,
  onFixIt,
  hasOwnerPage,
  chatBusy,
}: {
  projectId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  publishState: SitePublishHook
  /** Sends the message to the website chat. */
  onFixIt: (content: string) => void
  /** Whether the plan has an owner page, so the live site has an admin to open. */
  hasOwnerPage: boolean
  /** The agent is working, so the chat takes no message now. */
  chatBusy: boolean
}) {
  const t = useTranslations("workspace.site.publish")
  const tErrors = useTranslations("errors")
  const openUpgrade = useUpgradeDialog()
  const { user } = useAuth()
  const { state, starting, active, error, publish, refresh } = publishState
  const site = state?.site ?? null
  // The billing plan, not the website's page plan. A signed-out session is treated as Free.
  const plan = user?.plan ?? "free"
  const published = site?.status === "ready" && Boolean(site.url)

  function start() {
    void publish().then((code) => {
      if (isUpgradeReason(code)) openUpgrade(code)
    })
  }

  function fixIt(output: string) {
    onFixIt(fixItMessage(t("fixItMessage"), output))
    onOpenChange(false)
  }

  const suspended = site?.status === "suspended"
  // From the server, so it's still said after a reload, until the site has moved.
  const moving = Boolean(state?.available && site?.moving && !suspended)
  const failed = !active && site?.status === "failed"
  const live = !active && site?.status === "ready" && site.url !== null
  const settings = Boolean(state?.available && site && !suspended)

  let body: React.ReactNode
  if (!state) {
    body = error ? (
      <>
        <p role="alert" className="flex items-start gap-2 rounded-2xl bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
          <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
          {error}
        </p>
        <Button variant="outline" className={PRIMARY} onClick={() => void refresh()}>
          <RotateCwIcon />
          {t("tryAgain")}
        </Button>
      </>
    ) : (
      <div className="flex justify-center py-6">
        <Spinner className="size-5 text-violet-600" />
      </div>
    )
  } else if (!state.available) {
    body = (
      <p role="status" className="rounded-2xl bg-muted px-3 py-2.5 text-sm text-muted-foreground">
        {tErrors("sitePublishUnavailable")}
      </p>
    )
  } else if (suspended) {
    body = (
      <div role="status" className="flex gap-3 rounded-2xl border border-destructive/20 bg-destructive/5 px-3 py-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
          <BanIcon className="size-4" />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-medium">{t("suspendedTitle")}</p>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{tErrors("siteSuspended")}</p>
        </div>
      </div>
    )
  } else if (active) {
    body = (
      <>
        <PublishSteps current={starting && site?.status !== "deploying" ? 0 : Math.max(0, stepIndex(site?.step ?? null))} />
        {site?.url && <SiteDomainSection projectId={projectId} plan={plan} published={published} open={open} />}
        <p className="text-xs leading-relaxed text-muted-foreground">{t("closeHint")}</p>
        <ActionError error={error} />
      </>
    )
  } else if (failed && site) {
    body = (
      <>
        <p role="alert" className="flex items-start gap-2 rounded-2xl bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
          <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
          <span dir="auto" className="min-w-0 wrap-break-word">{site.error}</span>
        </p>
        {site.url && <LiveCard url={site.url} label={t("stillOnline")} publishedAt={site.publishedAt} tone="muted" />}
        {site.url && <SiteDomainSection projectId={projectId} plan={plan} published={published} open={open} />}
        {site.buildOutput && <BuildOutput output={site.buildOutput} chatBusy={chatBusy} onFixIt={fixIt} />}
        <ActionError error={error} />
        <Button className={PRIMARY} onClick={start}>
          <RotateCwIcon />
          {t("tryAgain")}
        </Button>
      </>
    )
  } else if (live && site?.url) {
    body = (
      <>
        <LiveCard url={site.url} label={t("live")} publishedAt={site.publishedAt} tone="live" />
        <SiteDomainSection projectId={projectId} plan={plan} published={published} open={open} />
        <ActionError error={error} />
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button className={cn(PRIMARY, "sm:flex-1")} onClick={start}>
            <GlobeIcon />
            {t("update")}
          </Button>
          {hasOwnerPage && <OpenLiveAdmin projectId={projectId} />}
        </div>
      </>
    )
  } else {
    body = (
      <>
        <p className="text-sm leading-relaxed text-muted-foreground">{t("intro")}</p>
        <ActionError error={error} />
        <SiteDomainSection projectId={projectId} plan={plan} published={published} open={open} />
        <Button className={PRIMARY} onClick={start}>
          <GlobeIcon />
          {t("publish")}
        </Button>
      </>
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* The column is fixed to the dialog's width, or one long word in a build's output stretches everything in it. */}
      <DialogContent className="max-h-[90dvh] grid-cols-[minmax(0,1fr)] gap-5 overflow-y-auto rounded-3xl p-6 sm:max-w-md">
        <DialogHeader className="flex-row items-center gap-3">
          <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-linear-to-br from-indigo-100 to-fuchsia-100 text-violet-600">
            <RocketIcon className="size-5" />
          </span>
          <DialogTitle className="min-w-0 text-base font-semibold tracking-tight">{t("title")}</DialogTitle>
        </DialogHeader>

        {/* Tall enough for the steps, so moving between states doesn't make the dialog jump. */}
        <div className="flex min-h-40 min-w-0 flex-col justify-center gap-4">{body}</div>

        {moving && (
          <p role="status" className="flex items-start gap-2 rounded-2xl bg-violet-500/5 px-3 py-2.5 text-xs leading-relaxed text-violet-800">
            <CheckIcon className="mt-px size-3.5 shrink-0" />
            {t("address.moving")}
          </p>
        )}

        {settings && site && (
          <div className="space-y-3 border-t border-border/60 pt-4">
            {site.name && site.address && !active && (
              <AddressRow key={site.name} name={site.name} address={site.address} rename={publishState.rename} />
            )}
            <BadgeRow site={site} setBadge={publishState.setBadge} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function ActionError({ error }: { error: string | null }) {
  if (!error) return null
  return (
    <p role="alert" className="flex items-start gap-2 rounded-2xl bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
      <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
      <span dir="auto" className="min-w-0 wrap-break-word">{error}</span>
    </p>
  )
}

function PublishSteps({ current }: { current: number }) {
  const t = useTranslations("workspace.site.publish.steps")
  return (
    <ol role="status" className="space-y-2 rounded-2xl bg-muted/50 px-3 py-2.5">
      {SITE_PUBLISH_STEPS.map((step, index) => (
        <li
          key={step}
          aria-current={index === current ? "step" : undefined}
          className={cn("flex items-center gap-2 text-sm", index > current && "text-muted-foreground")}
        >
          {index < current ? (
            <CheckIcon className="size-3.5 shrink-0 text-emerald-600" />
          ) : index === current ? (
            <Loader2Icon className="size-3.5 shrink-0 animate-spin text-violet-600" />
          ) : (
            <span aria-hidden className="mx-[3px] size-2 shrink-0 rounded-full bg-border" />
          )}
          {t(step)}
        </li>
      ))}
    </ol>
  )
}

function LiveCard({ url, label, publishedAt, tone }: { url: string; label: string; publishedAt: string | null; tone: "live" | "muted" }) {
  const t = useTranslations("workspace.site.publish")
  const locale = useLocale()
  return (
    <div className="space-y-1 rounded-2xl border border-border/60 px-3 py-2.5">
      <p className={cn("flex flex-wrap items-center gap-x-1.5 text-xs font-medium", tone === "live" ? "text-emerald-700" : "text-muted-foreground")}>
        <span aria-hidden className={cn("size-1.5 rounded-full", tone === "live" ? "bg-emerald-500" : "bg-muted-foreground/60")} />
        {label}
        {publishedAt && (
          <span className="font-normal text-muted-foreground">
            {t("publishedAgo", {
              time: formatDistanceToNow(new Date(publishedAt), { addSuffix: true, locale: locale === "ar" ? ar : undefined }),
            })}
          </span>
        )}
      </p>
      <div className="flex items-center justify-between gap-2">
        <a
          href={url}
          target="_blank"
          rel="noopener"
          dir="ltr"
          title={t("open")}
          className="inline-flex min-w-0 items-center gap-1 text-sm font-medium hover:text-violet-700 hover:underline"
        >
          <span className="truncate">{hostOf(url)}</span>
          <ExternalLinkIcon className="size-3 shrink-0" />
        </a>
        <CopyLinkButton url={url} />
      </div>
    </div>
  )
}

function BuildOutput({ output, chatBusy, onFixIt }: { output: string; chatBusy: boolean; onFixIt: (output: string) => void }) {
  const t = useTranslations("workspace.site.publish")
  const tChat = useTranslations("chat")
  const busyId = React.useId()
  return (
    <div className="space-y-2">
      <Collapsible>
        <CollapsibleTrigger className="group flex w-full items-center justify-between gap-2 rounded-lg bg-muted/60 px-3 py-2 text-start text-xs font-medium">
          {t("details")}
          <ChevronDownIcon className="size-3.5 shrink-0 transition-transform group-data-panel-open:rotate-180" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <pre dir="ltr" className="mt-1 max-h-64 overflow-auto rounded-lg bg-muted px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap">
            {output}
          </pre>
        </CollapsibleContent>
      </Collapsible>
      {/* It stays focusable while the agent works, and says why beside it: a tooltip can't open over the modal. */}
      <Button
        variant="outline"
        aria-disabled={chatBusy}
        aria-describedby={chatBusy ? busyId : undefined}
        onClick={() => {
          if (!chatBusy) onFixIt(output)
        }}
        className={cn(PRIMARY, "border-violet-200 text-violet-700 hover:bg-violet-500/10 hover:text-violet-700", chatBusy && "cursor-not-allowed opacity-60")}
      >
        <WrenchIcon />
        {t("fixIt")}
      </Button>
      {chatBusy && (
        <p id={busyId} className="flex items-center justify-center gap-1.5 text-xs text-violet-700">
          <span aria-hidden className="size-1.5 animate-pulse rounded-full bg-violet-500" />
          {tChat("agentWorking")}
        </p>
      )}
    </div>
  )
}

/** Opens the published site's admin, signed in as the owner, in a tab of its own: opened in the click, then sent there. */
function OpenLiveAdmin({ projectId }: { projectId: string }) {
  const t = useTranslations("workspace.site.publish")
  const tSite = useTranslations("workspace.site")
  const [opening, setOpening] = React.useState(false)
  const [failed, setFailed] = React.useState(false)

  function open() {
    if (opening) return
    setFailed(false)
    setOpening(true)
    void openSiteAdmin({
      projectId,
      appOrigin: window.location.origin,
      target: "live",
      open: (url, target) => window.open(url, target),
      request: (input, init) => fetch(input, init),
    }).then((result) => {
      setOpening(false)
      setFailed(result !== "opened")
    })
  }

  return (
    <div className="space-y-2 sm:flex-1">
      <Button variant="outline" className={PRIMARY} aria-disabled={opening} onClick={open}>
        {opening ? <Loader2Icon className="animate-spin" /> : <LayoutDashboardIcon />}
        {t("openAdmin")}
      </Button>
      {failed && (
        <p role="alert" className="text-xs text-destructive">
          {tSite("openAdminFailed")}
        </p>
      )}
    </div>
  )
}

function AddressRow({ name, address, rename }: { name: string; address: string; rename: SitePublishHook["rename"] }) {
  const t = useTranslations("workspace.site.publish.address")
  const host = hostOf(address)
  const domain = host.slice(name.length + 1)
  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState(name)
  const [saving, setSaving] = React.useState(false)
  const [problem, setProblem] = React.useState<string | null>(null)
  const inputId = React.useId()
  const problemId = React.useId()

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setProblem(null)
    const refused = await rename(draft.trim())
    setSaving(false)
    if (refused) return setProblem(refused)
    setEditing(false)
  }

  if (!editing) {
    return (
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground">{t("label")}</p>
          <p className="truncate text-sm font-medium">
            <bdi dir="ltr">{host}</bdi>
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0 rounded-full text-xs text-violet-700 hover:bg-violet-500/10 hover:text-violet-700"
          onClick={() => {
            setDraft(name)
            setProblem(null)
            setEditing(true)
          }}
        >
          {t("change")}
        </Button>
      </div>
    )
  }

  return (
    <form className="space-y-2" onSubmit={(event) => void save(event)}>
      <label htmlFor={inputId} className="text-xs text-muted-foreground">
        {t("label")}
      </label>
      <div dir="ltr" className="flex items-center gap-1.5">
        <Input
          id={inputId}
          type="text"
          dir="ltr"
          autoFocus
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          maxLength={40}
          value={draft}
          aria-invalid={problem !== null}
          aria-describedby={problem ? problemId : undefined}
          onChange={(event) => setDraft(event.target.value)}
          className="h-9 min-w-0 flex-1 rounded-full px-3.5"
        />
        <span dir="ltr" className="shrink-0 text-sm text-muted-foreground">.{domain}</span>
      </div>
      {problem && (
        <p id={problemId} role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" className="rounded-full" onClick={() => setEditing(false)}>
          {t("cancel")}
        </Button>
        <Button type="submit" size="sm" className="rounded-full" disabled={saving || !draft.trim()}>
          {saving && <Loader2Icon className="animate-spin" />}
          {t("save")}
        </Button>
      </div>
    </form>
  )
}

function BadgeRow({ site, setBadge }: { site: SitePublishSummary; setBadge: SitePublishHook["setBadge"] }) {
  const t = useTranslations("workspace.site.publish.badge")
  const openUpgrade = useUpgradeDialog()
  const [saving, setSaving] = React.useState(false)
  const switchId = React.useId()
  const free = !site.canRemoveBadge

  function change(show: boolean) {
    setSaving(true)
    void setBadge(show).then((code) => {
      setSaving(false)
      if (isUpgradeReason(code)) openUpgrade(code)
    })
  }

  return (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <label htmlFor={switchId} className="text-sm font-medium">
          {t("label")}
        </label>
        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{free && !site.badgeSaved ? t("returns") : t("nextPublish")}</p>
        {free && (
          <button
            type="button"
            onClick={() => openUpgrade("remove-badge")}
            className="mt-1 text-xs font-medium text-violet-700 hover:underline"
          >
            {t("pro")}
          </button>
        )}
      </div>
      <Switch id={switchId} checked={free ? true : site.badge} disabled={free || saving} onCheckedChange={change} />
    </div>
  )
}
