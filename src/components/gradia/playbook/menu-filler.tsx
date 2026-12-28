"use client"

import * as React from "react"
import { Camera, Globe, ListChecks, Loader2, PencilLine, Plus, Trash2, Text } from "lucide-react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

import { readMenuFrom, saveMenu } from "@/app/actions/playbook"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { MAX_ROWS, parseMenuText, typicalMinutes, type MenuRow } from "@/lib/menu-text"
import { DETAILER_TEMPLATE_MENU } from "@/lib/service-menu"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.playbook.menu
type Way = "website" | "photo" | "paste" | "common" | "byHand"
/** What's on screen: text, so a half-typed number is never read as a price. */
type Draft = { id: number; name: string; price: string; suv: string; hours: string; typical: boolean; startingAt: boolean; other: MenuRow["bySize"] }

/** Names and usual times only. The prices are the shop's to give. */
const COMMON: MenuRow[] = DETAILER_TEMPLATE_MENU.map((s) => ({ name: s.name, priceDollars: null, bySize: {}, minutes: null, startingAt: false }))

let next = 0
const text = (n: number | null | undefined) => (n == null ? "" : String(n))
const blank = (): Draft => ({ id: (next += 1), name: "", price: "", suv: "", hours: "", typical: false, startingAt: false, other: {} })
export function toDraft(row: MenuRow): Draft {
  // A small extra nobody gave a time for is about half an hour. Bigger work has to be told.
  const typical = row.minutes === null ? (typicalMinutes(row.name) ?? (row.priceDollars !== null && row.priceDollars <= 75 ? 30 : null)) : null
  const minutes = row.minutes ?? typical
  const { truck_suv, sedan, ...other } = row.bySize
  return { id: (next += 1), name: row.name, price: text(sedan ?? row.priceDollars), suv: text(truck_suv), hours: minutes === null ? "" : text(Math.round((minutes / 60) * 100) / 100), typical: typical !== null, startingAt: row.startingAt, other }
}
const amount = (s: string): number | null => {
  const n = Number(s.replace(/[$,\s]/g, ""))
  return s.trim() !== "" && Number.isFinite(n) && n > 0 ? n : null
}
const complete = (d: Draft) => d.name.trim().length > 1 && amount(d.price) !== null && amount(d.hours) !== null && (d.suv.trim() === "" || amount(d.suv) !== null)

/** Shrinks a phone photo in the browser, so it uploads fast and only the picture itself is sent. */
async function photoData(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement("canvas")
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  for (const quality of [0.85, 0.65, 0.45]) {
    const data = canvas.toDataURL("image/jpeg", quality).split(",")[1] ?? ""
    if (data.length < 900_000) return data
  }
  throw new Error("too big")
}

/** Fill the menu from what the shop already has, check it, done. Nothing is saved until "Looks right". */
export function MenuFiller({ readerOn, onSaved }: { readerOn: boolean; onSaved?: () => void }) {
  const router = useRouter()
  const [way, setWay] = React.useState<Way | null>(null)
  const [drafts, setDrafts] = React.useState<Draft[] | null>(null)
  /** Where the rows came from. Only ones they typed themselves have to be finished: a long list can be saved as far as it goes. */
  const [common, setCommon] = React.useState(false)
  const [typed, setTyped] = React.useState(false)
  const [source, setSource] = React.useState("")
  const [busy, setBusy] = React.useState<"read" | "save" | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const ids = React.useId()

  function show(rows: MenuRow[]) {
    if (rows.length === 0) return setError(T.unreadable)
    setError(null)
    setCommon(rows === COMMON)
    setTyped(false)
    setDrafts(rows.map(toDraft))
  }
  async function read(input: () => Promise<unknown> | unknown) {
    if (busy) return
    setBusy("read")
    setError(null)
    try {
      const result = await readMenuFrom(await input())
      if (result.ok) show(result.rows)
      else setError(result.error)
    } catch {
      setError(way === "photo" ? T.photoBad : T.unreadable)
    } finally {
      setBusy(null)
    }
  }
  async function save() {
    if (!drafts || busy) return
    const mine = typed ? drafts : drafts.filter(complete)
    if (mine.length === 0 || !mine.every(complete)) return setError(T.incomplete)
    setBusy("save")
    setError(null)
    const result = await saveMenu(mine.map((d) => {
      const price = amount(d.price)!
      const suv = amount(d.suv)
      // A second price means both are by size; one price is the price for everything.
      const bySize = suv !== null || Object.keys(d.other).length > 0 ? { ...d.other, sedan: price, ...(suv !== null ? { truck_suv: suv } : {}) } : {}
      return { name: d.name.trim(), priceDollars: price, bySize, minutes: Math.max(10, Math.round(amount(d.hours)! * 60)) }
    })).catch(() => ({ ok: false as const, error: STRINGS.playbook.failed }))
    setBusy(null)
    if (!result.ok) return setError(result.error)
    toast.success(STRINGS.playbook.saved)
    setDrafts(null)
    setWay(null)
    setSource("")
    onSaved?.()
    router.refresh()
  }
  const edit = (id: number, patch: Partial<Draft>) => setDrafts((all) => all?.map((d) => (d.id === id ? { ...d, ...patch } : d)) ?? null)
  const problem = error ? <p role="alert" className="text-sm text-status-danger-fg">{error}</p> : null

  if (drafts) {
    return (
      <div className="grid gap-4">
        <p className="text-sm text-muted-foreground">{common ? T.checkCommon : T.check(drafts.length)}</p>
        <ul className="grid gap-3">
          {drafts.map((d) => (
            <li key={d.id} className="grid gap-2 rounded-md border border-border bg-background p-3">
              <div className="flex items-end gap-2">
                <Field id={`${ids}-n${d.id}`} label={T.name} value={d.name} onChange={(name) => edit(d.id, { name })} className="flex-1" />
                <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0" aria-label={T.removeRow(d.name)} onClick={() => setDrafts((all) => all!.filter((x) => x.id !== d.id))}><Trash2 className="size-4" aria-hidden /></Button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <Field id={`${ids}-p${d.id}`} label={T.price} value={d.price} money onChange={(price) => edit(d.id, { price, startingAt: false })} />
                <Field id={`${ids}-s${d.id}`} label={T.suv} value={d.suv} money onChange={(suv) => edit(d.id, { suv })} />
                <Field id={`${ids}-h${d.id}`} label={T.hours} value={d.hours} onChange={(hours) => edit(d.id, { hours, typical: false })} number />
              </div>
              {d.startingAt ? <p className="text-xs text-status-warning-fg">{T.startingAt}</p> : null}
              {d.typical ? <p className="text-xs text-muted-foreground">{T.typical}</p> : null}
            </li>
          ))}
        </ul>
        {!typed && !common && drafts.some((d) => !complete(d)) ? <p role="status" className="text-sm text-status-warning-fg">{T.leftOut(drafts.filter((d) => !complete(d)).length)}</p> : null}
        {problem}
        <div className="flex flex-wrap gap-2">
          <Button type="button" className="min-h-11 gap-2" disabled={busy !== null || drafts.length === 0} onClick={() => void save()}>
            {busy === "save" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}{STRINGS.playbook.looksRight}
          </Button>
          <Button type="button" variant="outline" className="min-h-11 gap-2" disabled={drafts.length >= MAX_ROWS} onClick={() => setDrafts((all) => [...all!, blank()])}><Plus className="size-4" aria-hidden />{T.addRow}</Button>
          <Button type="button" variant="ghost" className="min-h-11" onClick={() => { setDrafts(null); setError(null) }}>{T.startOver}</Button>
        </div>
      </div>
    )
  }

  const ways: { key: Way; icon: typeof Globe }[] = [...(readerOn ? [{ key: "website" as const, icon: Globe }, { key: "photo" as const, icon: Camera }] : []), { key: "paste", icon: Text }, { key: "common", icon: ListChecks }, { key: "byHand", icon: PencilLine }]
  return (
    <div className="grid gap-4">
      <div className="grid gap-2 sm:grid-cols-2">
        {ways.map(({ key, icon: Icon }) => (
          <Button key={key} type="button" variant="outline" aria-pressed={way === key} className="min-h-11 justify-start gap-2 aria-pressed:border-primary" disabled={busy !== null}
            onClick={() => { setError(null); if (key === "byHand") { setCommon(false); setTyped(true); setDrafts([blank()]) } else if (key === "common") show(COMMON); else setWay(key) }}>
            <Icon className="size-4" aria-hidden />{T.ways[key]}
          </Button>
        ))}
      </div>
      {way === "website" ? (
        <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); void read(() => ({ kind: "website", url: source })) }}>
          <Label htmlFor={`${ids}-w`}>{T.websiteLabel}</Label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input id={`${ids}-w`} inputMode="url" autoComplete="url" value={source} onChange={(e) => setSource(e.target.value)} placeholder="https://www.yourshop.com" className="h-11 flex-1" />
            <Button type="submit" className="min-h-11" disabled={busy !== null || !source.trim()}>{T.read}</Button>
          </div>
        </form>
      ) : null}
      {way === "photo" ? (
        <div className="grid gap-2">
          <Label htmlFor={`${ids}-f`}>{T.photoLabel}</Label>
          <input id={`${ids}-f`} type="file" accept="image/*" disabled={busy !== null} className="min-h-11 text-sm text-muted-foreground file:mr-3 file:min-h-11 file:rounded-sm file:border file:border-border file:bg-card file:px-3 file:text-foreground"
            onChange={(e) => { const file = e.target.files?.[0]; if (file) void read(async () => ({ kind: "photo", mediaType: "image/jpeg", data: await photoData(file) })); e.target.value = "" }} />
        </div>
      ) : null}
      {way === "paste" ? (
        <form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); show(parseMenuText(source)) }}>
          <Label htmlFor={`${ids}-t`}>{T.pasteLabel}</Label>
          <Textarea id={`${ids}-t`} rows={6} value={source} onChange={(e) => setSource(e.target.value)} placeholder={T.pasteExample} />
          <Button type="submit" className="min-h-11 justify-self-start" disabled={!source.trim()}>{T.read}</Button>
        </form>
      ) : null}
      {busy === "read" ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden />{T.reading}</p> : null}
      {problem}
    </div>
  )
}

function Field({ id, label, value, onChange, money = false, number = false, className }: { id: string; label: string; value: string; onChange: (value: string) => void; money?: boolean; number?: boolean; className?: string }) {
  return (
    <div className={className}>
      <Label htmlFor={id} className="mb-1 block text-xs text-muted-foreground">{label}</Label>
      <div className="relative">
        {money ? <span aria-hidden className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-sm text-muted-foreground">$</span> : null}
        <Input id={id} value={value} inputMode={money || number ? "decimal" : undefined} onChange={(e) => onChange(e.target.value)} className={money ? "font-data h-11 pl-6" : number ? "font-data h-11" : "h-11"} />
      </div>
    </div>
  )
}
