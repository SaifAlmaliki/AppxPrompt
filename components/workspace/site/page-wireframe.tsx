import type { PageKind } from "@/lib/site-protocol"
import { cn } from "@/lib/utils"

/** A sketch of a page before its code exists, at desktop width. Decorative: the frame around it is labelled. */
export function PageWireframe({ kind, name }: { kind: PageKind; name: string }) {
  return (
    <div aria-hidden className="flex h-full flex-col overflow-hidden bg-white">
      {kind === "marketing" && <MarketingSketch name={name} />}
      {kind === "app" && <AppSketch name={name} />}
      {kind === "admin" && <AdminSketch name={name} />}
    </div>
  )
}

function Bar({ className }: { className?: string }) {
  return <div className={cn("rounded-full bg-neutral-200", className)} />
}

function Logo() {
  return (
    <div className="flex items-center gap-3">
      <div className="size-9 rounded-xl bg-linear-to-br from-indigo-400 via-violet-500 to-fuchsia-400" />
      <Bar className="h-3.5 w-28 bg-neutral-300" />
    </div>
  )
}

function SiteHeader() {
  return (
    <div className="flex h-20 shrink-0 items-center justify-between border-b border-neutral-100 px-16">
      <Logo />
      <div className="flex items-center gap-9">
        {["w-16", "w-20", "w-14", "w-[4.5rem]"].map((w, i) => (
          <Bar key={i} className={cn("h-2.5", w, i === 0 ? "bg-neutral-400" : "bg-neutral-200")} />
        ))}
      </div>
      <div className="h-11 w-36 rounded-full bg-neutral-900" />
    </div>
  )
}

function Heading({ name, className }: { name: string; className?: string }) {
  return (
    <p dir="auto" className={cn("truncate font-semibold tracking-tight text-neutral-800", className)}>
      {name}
    </p>
  )
}

function MarketingSketch({ name }: { name: string }) {
  return (
    <>
      <SiteHeader />

      <div className="grid shrink-0 grid-cols-[1.1fr_1fr] items-center gap-16 px-16 pt-14 pb-12">
        <div className="space-y-6">
          <div className="h-7 w-44 rounded-full bg-violet-50 ring-1 ring-violet-100" />
          <div className="space-y-4">
            <Heading name={name} className="text-6xl leading-tight" />
            <Bar className="h-12 w-4/5 rounded-2xl bg-neutral-200/80" />
          </div>
          <div className="space-y-3 pt-1">
            <Bar className="h-3 w-full bg-neutral-100" />
            <Bar className="h-3 w-11/12 bg-neutral-100" />
            <Bar className="h-3 w-3/5 bg-neutral-100" />
          </div>
          <div className="flex gap-3 pt-3">
            <div className="h-13 w-44 rounded-full bg-violet-600" />
            <div className="h-13 w-40 rounded-full border-2 border-neutral-200" />
          </div>
        </div>
        <div className="relative h-80 overflow-hidden rounded-[2rem] bg-linear-to-br from-indigo-200 via-violet-200 to-fuchsia-200">
          <div className="absolute inset-x-10 bottom-10 flex items-center gap-4 rounded-2xl bg-white/80 p-4 shadow-[0_12px_32px_-16px_rgba(76,29,149,0.4)] backdrop-blur">
            <div className="size-11 shrink-0 rounded-full bg-linear-to-br from-violet-300 to-fuchsia-300" />
            <div className="flex-1 space-y-2">
              <Bar className="h-2.5 w-2/3 bg-neutral-300" />
              <Bar className="h-2.5 w-1/3 bg-neutral-200" />
            </div>
          </div>
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-between border-y border-neutral-100 bg-neutral-50/70 px-16 py-6">
        {["w-24", "w-28", "w-20", "w-28", "w-24"].map((w, i) => (
          <Bar key={i} className={cn("h-4 bg-neutral-200/80", w)} />
        ))}
      </div>

      <div className="grid shrink-0 grid-cols-3 gap-6 px-16 pt-10">
        {["from-indigo-100 to-violet-100", "from-violet-100 to-fuchsia-100", "from-fuchsia-100 to-indigo-100"].map((tint, i) => (
          <div key={i} className="space-y-4 rounded-3xl border border-neutral-100 p-7">
            <div className={cn("size-12 rounded-2xl bg-linear-to-br", tint)} />
            <Bar className="h-3.5 w-1/2 bg-neutral-300" />
            <div className="space-y-2.5">
              <Bar className="h-2.5 w-full bg-neutral-100" />
              <Bar className="h-2.5 w-4/5 bg-neutral-100" />
            </div>
          </div>
        ))}
      </div>

      <div className="mt-auto flex shrink-0 items-center justify-between bg-neutral-900 px-16 py-7">
        <div className="flex items-center gap-3">
          <div className="size-7 rounded-lg bg-white/20" />
          <Bar className="h-2.5 w-24 bg-white/25" />
        </div>
        <div className="flex gap-8">
          {[0, 1, 2, 3].map((i) => (
            <Bar key={i} className="h-2.5 w-16 bg-white/15" />
          ))}
        </div>
      </div>
    </>
  )
}

function AppSketch({ name }: { name: string }) {
  return (
    <>
      <div className="flex h-18 shrink-0 items-center justify-between border-b border-neutral-100 px-12">
        <Logo />
        <div className="flex items-center gap-1 rounded-full bg-neutral-100/80 p-1">
          {[0, 1, 2].map((i) => (
            <div key={i} className={cn("h-9 w-28 rounded-full", i === 0 && "bg-white shadow-sm")} />
          ))}
        </div>
        <div className="flex items-center gap-4">
          <div className="size-9 rounded-full bg-neutral-100" />
          <div className="size-10 rounded-full bg-linear-to-br from-indigo-300 to-fuchsia-300" />
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-8 bg-neutral-50/60 px-12 pt-10">
        <div className="flex items-end justify-between gap-8">
          <div className="min-w-0 space-y-3">
            <Heading name={name} className="text-4xl" />
            <Bar className="h-3 w-80 bg-neutral-200" />
          </div>
          <div className="h-12 w-44 shrink-0 rounded-full bg-violet-600" />
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-[1fr_1.35fr] gap-6">
          <div className="space-y-6 rounded-t-3xl border border-b-0 border-neutral-100 bg-white p-8">
            {["w-20", "w-28", "w-24"].map((w, i) => (
              <div key={i} className="space-y-2.5">
                <Bar className={cn("h-2.5 bg-neutral-300", w)} />
                <div className="h-12 rounded-xl border border-neutral-200 bg-neutral-50/80" />
              </div>
            ))}
            <div className="grid grid-cols-3 gap-2.5">
              {[0, 1, 2].map((i) => (
                <div key={i} className={cn("h-11 rounded-xl", i === 1 ? "bg-violet-50 ring-2 ring-violet-400" : "border border-neutral-200")} />
              ))}
            </div>
            <div className="h-13 rounded-full bg-neutral-900" />
          </div>

          <div className="space-y-3">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="flex items-center gap-5 rounded-2xl border border-neutral-100 bg-white p-5">
                <div className="size-14 shrink-0 rounded-2xl bg-linear-to-br from-violet-100 to-fuchsia-100" />
                <div className="flex-1 space-y-2.5">
                  <Bar className={cn("h-3 bg-neutral-300", i % 2 ? "w-2/5" : "w-1/2")} />
                  <Bar className="h-2.5 w-3/4 bg-neutral-100" />
                </div>
                <div className={cn("h-7 w-20 rounded-full", i === 0 ? "bg-emerald-50" : "bg-neutral-100")} />
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  )
}

function AdminSketch({ name }: { name: string }) {
  return (
    <>
      <div className="flex h-12 shrink-0 items-center justify-between bg-neutral-900 px-8">
        <div className="flex items-center gap-3">
          <div className="size-6 rounded-md bg-linear-to-br from-indigo-400 to-fuchsia-400" />
          <Bar className="h-2.5 w-24 bg-white/30" />
          <div className="ms-6 flex gap-6">
            {[0, 1, 2].map((i) => (
              <Bar key={i} className={cn("h-2 w-16", i === 0 ? "bg-white/50" : "bg-white/15")} />
            ))}
          </div>
        </div>
        <div className="size-7 rounded-full bg-white/20" />
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-6 bg-neutral-50/60 px-8 pt-8">
        <div className="flex items-center justify-between gap-8">
          <Heading name={name} className="text-3xl" />
          <div className="flex shrink-0 gap-2">
            <div className="h-10 w-56 rounded-xl border border-neutral-200 bg-white" />
            <div className="h-10 w-28 rounded-xl bg-neutral-900" />
          </div>
        </div>

        <div className="grid grid-cols-4 gap-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="space-y-3 rounded-2xl border border-neutral-100 bg-white p-5">
              <Bar className="h-2.5 w-20 bg-neutral-200" />
              <Bar className={cn("h-6 rounded-lg", i === 0 ? "w-24 bg-violet-200" : "w-20 bg-neutral-300")} />
            </div>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-hidden rounded-t-2xl border border-b-0 border-neutral-100 bg-white">
          <div className="grid grid-cols-[2.5rem_2fr_1fr_1fr_1fr] items-center gap-6 border-b border-neutral-100 bg-neutral-50/80 px-6 py-4">
            <div className="size-4 rounded border border-neutral-300" />
            {["w-16", "w-14", "w-12", "w-14"].map((w, i) => (
              <Bar key={i} className={cn("h-2.5 bg-neutral-300", w)} />
            ))}
          </div>
          {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
            <div key={i} className="grid grid-cols-[2.5rem_2fr_1fr_1fr_1fr] items-center gap-6 border-b border-neutral-100 px-6 py-3.5">
              <div className="size-4 rounded border border-neutral-200" />
              <div className="flex items-center gap-3">
                <div className="size-8 shrink-0 rounded-full bg-linear-to-br from-indigo-100 to-fuchsia-100" />
                <Bar className={cn("h-2.5 bg-neutral-200", i % 3 === 0 ? "w-40" : i % 3 === 1 ? "w-32" : "w-36")} />
              </div>
              <div
                className={cn(
                  "h-6 w-20 rounded-full",
                  i % 4 === 0 ? "bg-emerald-50 ring-1 ring-emerald-100" : i % 4 === 2 ? "bg-amber-50 ring-1 ring-amber-100" : "bg-neutral-100"
                )}
              />
              <Bar className="h-2.5 w-16 bg-neutral-200" />
              <Bar className="h-2.5 w-20 bg-neutral-100" />
            </div>
          ))}
        </div>
      </div>
    </>
  )
}
