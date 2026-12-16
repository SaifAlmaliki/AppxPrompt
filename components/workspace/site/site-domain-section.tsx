"use client"

import * as React from "react"
import { formatDistanceToNow } from "date-fns"
import { ar } from "date-fns/locale/ar"
import { useLocale, useTranslations } from "next-intl"
import { CheckIcon, CopyIcon, ExternalLinkIcon, Loader2Icon, RotateCwIcon } from "lucide-react"

import { useUpgradeDialog } from "@/components/billing/upgrade-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { domainView, useSiteDomain } from "@/hooks/use-site-domain"
import type { PlanId } from "@/lib/plans"
import type { DnsRecord, SiteDomainState } from "@/lib/site-domain-protocol"

const ACTION = "h-10 w-full rounded-full"

type Shown = Exclude<SiteDomainState, { state: "none" }>

/** The owner's domain inside the website Publish dialog. */
export function SiteDomainSection({
  projectId,
  plan,
  published,
  open,
}: {
  projectId: string
  plan: PlanId
  published: boolean
  /** The dialog's open flag: the domain is read once each time it becomes true. */
  open: boolean
}) {
  const t = useTranslations("workspace.site.publish.domain")
  const headingId = React.useId()
  const { state, error, busy, connect, checkAgain, remove } = useSiteDomain(projectId, open)
  const view = domainView({ plan, published, state })
  const shown = state && state.state !== "none" ? state : null

  return (
    <section aria-labelledby={headingId} className="min-w-0 space-y-3 rounded-2xl border border-border/60 px-3 py-2.5">
      <h3 id={headingId} className="text-sm font-medium">
        {t("title")}
      </h3>
      {/* The short screens share this floor, so opening the dialog doesn't jump when the answer arrives. */}
      <div className="flex min-h-32 flex-col gap-3">
        {view === "loading" && !error && (
          <div className="flex flex-1 items-center justify-center">
            <Spinner className="size-5 text-violet-600" />
          </div>
        )}
        {view === "loading" && error && <LoadError error={error} busy={busy} onTryAgain={checkAgain} />}
        {view === "locked" && <Locked />}
        {view === "publish-first" && <p className="text-sm leading-relaxed text-muted-foreground">{t("publishFirst")}</p>}
        {view === "form" && <ConnectForm busy={busy} onConnect={connect} />}
        {view === "pending" && shown && <Pending state={shown} busy={busy} onCheck={checkAgain} />}
        {view === "connected" && shown && <Connected state={shown} busy={busy} onRemove={remove} />}
        {view !== "loading" && error && <Problem error={error} />}
      </div>
    </section>
  )
}

function Problem({ error }: { error: string }) {
  return (
    <p role="alert" dir="auto" className="text-xs leading-relaxed text-destructive">
      {error}
    </p>
  )
}

function LoadError({ error, busy, onTryAgain }: { error: string; busy: boolean; onTryAgain: () => Promise<void> }) {
  const t = useTranslations("workspace.site.publish.domain")
  return (
    <div className="flex flex-col gap-2">
      <Problem error={error} />
      <Button type="button" variant="outline" className={ACTION} disabled={busy} onClick={() => void onTryAgain()}>
        {busy && <Loader2Icon className="animate-spin" />}
        {t("tryAgain")}
      </Button>
    </div>
  )
}

function Locked() {
  const t = useTranslations("workspace.site.publish.domain")
  const openUpgrade = useUpgradeDialog()
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm leading-relaxed text-muted-foreground">{t("locked")}</p>
      <Button type="button" variant="outline" className={ACTION} onClick={() => openUpgrade("custom-domain")}>
        {t("upgrade")}
      </Button>
    </div>
  )
}

function ConnectForm({ busy, onConnect }: { busy: boolean; onConnect: (domain: string) => Promise<void> }) {
  const t = useTranslations("workspace.site.publish.domain")
  const [draft, setDraft] = React.useState("")
  const inputId = React.useId()

  function submit(event: React.FormEvent) {
    event.preventDefault()
    const domain = draft.trim()
    if (!domain || busy) return
    void onConnect(domain)
  }

  return (
    <form className="flex flex-col gap-2" onSubmit={submit}>
      <label htmlFor={inputId} className="text-xs text-muted-foreground">
        {t("label")}
      </label>
      <Input
        id={inputId}
        type="text"
        dir="ltr"
        autoCapitalize="off"
        autoComplete="off"
        spellCheck={false}
        placeholder={t("placeholder")}
        value={draft}
        disabled={busy}
        onChange={(event) => setDraft(event.target.value)}
        className="h-9 rounded-full px-3.5"
      />
      <Button type="submit" className={ACTION} disabled={busy || !draft.trim()}>
        {busy && <Loader2Icon className="animate-spin" />}
        {t("connect")}
      </Button>
    </form>
  )
}

function FreeNotice() {
  const t = useTranslations("workspace.site.publish.domain")
  const openUpgrade = useUpgradeDialog()
  return (
    <div role="status" className="space-y-2 rounded-2xl bg-amber-500/10 px-3 py-2.5">
      <p className="text-xs leading-relaxed text-amber-800">{t("freeNotice")}</p>
      <Button type="button" variant="outline" className="h-8 w-full rounded-full" onClick={() => openUpgrade("custom-domain")}>
        {t("upgrade")}
      </Button>
    </div>
  )
}

/** Required records stay in the order the API sent. Optional ones drop under the companion heading when there is one. */
function recordGroups(records: DnsRecord[], companion: string | null) {
  if (!companion) return { main: records, extra: [] as DnsRecord[] }
  return {
    main: records.filter((record) => !record.optional),
    extra: records.filter((record) => record.optional),
  }
}

function Pending({ state, busy, onCheck }: { state: Shown; busy: boolean; onCheck: () => Promise<void> }) {
  const t = useTranslations("workspace.site.publish.domain")
  const locale = useLocale()
  const [held, setHeld] = React.useState(false)
  const heldRef = React.useRef(false)
  const hold = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const alive = React.useRef(true)
  const { main, extra } = recordGroups(state.records, state.companion)
  const extraHeading = state.companion?.startsWith("www.") ? t("alsoWww") : t("alsoBare")
  const checked = new Date(state.checkedAt)
  const checkedLabel = Number.isNaN(checked.getTime())
    ? state.checkedAt
    : formatDistanceToNow(checked, { addSuffix: true, locale: locale === "ar" ? ar : undefined })

  React.useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (hold.current) clearTimeout(hold.current)
    }
  }, [])

  async function check() {
    if (busy || heldRef.current) return
    // Held before the request returns, then for 5 s after, so the button never enables in between.
    heldRef.current = true
    setHeld(true)
    await onCheck()
    if (!alive.current) return
    if (hold.current) clearTimeout(hold.current)
    hold.current = setTimeout(() => {
      heldRef.current = false
      setHeld(false)
    }, 5000)
  }

  return (
    <div className="flex flex-col gap-3">
      {state.removeOnNextPublish && <FreeNotice />}
      {state.records.length > 0 && (
        <div className="flex flex-col gap-3">
          <p className="text-sm leading-relaxed">{t("addRecords")}</p>
          {main.length > 0 && <RecordTable records={main} />}
          {extra.length > 0 && (
            <>
              <p className="text-xs font-medium">{extraHeading}</p>
              <RecordTable records={extra} />
            </>
          )}
        </div>
      )}
      {state.replaces && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t.rich("replaces", {
            name: state.replaces,
            domain: (chunks) => <bdi dir="ltr">{chunks}</bdi>,
          })}
        </p>
      )}
      <Button type="button" variant="outline" className={ACTION} disabled={busy || held} onClick={() => void check()}>
        {busy ? <Loader2Icon className="animate-spin" /> : <RotateCwIcon />}
        {t("checkAgain")}
      </Button>
      <p className="text-xs text-muted-foreground">{t("lastChecked", { time: checkedLabel })}</p>
      <p className="text-xs leading-relaxed text-muted-foreground">{t("dnsWait")}</p>
    </div>
  )
}

function RecordTable({ records }: { records: DnsRecord[] }) {
  const t = useTranslations("workspace.site.publish.domain")
  return (
    <Table className="table-fixed text-xs">
      <TableHeader>
        <TableRow>
          <TableHead scope="col" className="h-8 w-14 px-2 text-xs">
            {t("columns.type")}
          </TableHead>
          <TableHead scope="col" className="h-8 px-2 text-xs">
            {t("columns.name")}
          </TableHead>
          <TableHead scope="col" className="h-8 px-2 text-xs">
            {t("columns.value")}
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {records.map((record) => (
          <TableRow key={`${record.type}:${record.host}:${record.value}`}>
            <TableCell dir="ltr" className="px-2 font-mono text-xs">
              {record.type}
            </TableCell>
            <TableCell dir="ltr" className="whitespace-normal px-2 font-mono text-xs break-all">
              {record.name}
            </TableCell>
            <TableCell className="whitespace-normal px-2">
              <div className="flex items-start justify-between gap-1">
                <span dir="ltr" className="min-w-0 flex-1 font-mono text-xs break-all">
                  {record.value}
                </span>
                <CopyValueButton value={record.value} />
              </div>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

function CopyValueButton({ value }: { value: string }) {
  const t = useTranslations("workspace.site.publish.domain")
  const [copied, setCopied] = React.useState(false)

  React.useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      className="shrink-0"
      aria-label={copied ? t("copied") : t("copy")}
      onClick={() => void navigator.clipboard.writeText(value).then(
        () => setCopied(true),
        () => {}
      )}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  )
}

function Connected({ state, busy, onRemove }: { state: Shown; busy: boolean; onRemove: () => Promise<void> }) {
  const t = useTranslations("workspace.site.publish.domain")
  const [confirming, setConfirming] = React.useState(false)

  return (
    <div className="flex flex-col gap-3">
      {state.removeOnNextPublish && <FreeNotice />}
      <div className="flex items-center justify-between gap-2">
        <Badge className="border-transparent bg-emerald-500/10 text-emerald-700">{t("connected")}</Badge>
        <a
          href={state.url}
          target="_blank"
          rel="noopener"
          dir="ltr"
          className="inline-flex min-w-0 items-center gap-1 text-sm font-medium hover:text-violet-700 hover:underline"
        >
          <span className="truncate">{state.domain}</span>
          <ExternalLinkIcon className="size-3 shrink-0" aria-hidden />
        </a>
      </div>
      {confirming ? (
        <div className="rounded-2xl border border-border/60 p-3">
          <p className="text-sm font-medium">{t("removeTitle")}</p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t("removeBody")}</p>
          <div className="mt-3 flex justify-end gap-2">
            <Button type="button" variant="ghost" className="rounded-full" disabled={busy} onClick={() => setConfirming(false)}>
              {t("cancel")}
            </Button>
            <Button type="button" variant="destructive" className="rounded-full" disabled={busy} onClick={() => void onRemove()}>
              {busy && <Loader2Icon className="animate-spin" />}
              {t("removeConfirm")}
            </Button>
          </div>
        </div>
      ) : (
        <Button type="button" variant="outline" className={ACTION} onClick={() => setConfirming(true)}>
          {t("remove")}
        </Button>
      )}
    </div>
  )
}
