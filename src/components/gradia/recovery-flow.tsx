"use client"

import * as React from "react"
import { parseShopSoftware, SHOP_SOFTWARE, SHOP_SOURCES, type ShopSoftware } from "@/lib/shop-software"
import { useRouter } from "next/navigation"
import {
  CheckCircle2,
  FileUp,
  Loader2,
  Mail,
  Phone,
  UserPlus,
  Users,
} from "lucide-react"
import { toast } from "sonner"

import {
  approveRecoveryCandidates,
  getRecoveryErrorReport,
  type DuplicateStrategy,
} from "@/app/actions/recovery"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { MotionCard } from "@/components/gradia/motion/motion-card"
import { SectionHeader } from "@/components/gradia/section-header"
import type { ReviewCandidate } from "@/lib/recovery/review"
import {
  autoMapColumns,
  detectHeaderRow,
  parseCsv,
  CSV_COLUMN_ROLES,
  type CsvColumnRole,
  type CsvMapping,
} from "@/lib/recovery/structured-csv"
import type { ImportSourceType } from "@/lib/types/database"
import { cn } from "@/lib/utils"

// The optional key form and its server action are never loaded by the
// onboarding wizard or by a shop using only the spreadsheet importer.
const UrableImport = React.lazy(async () => ({
  default: (await import("@/components/gradia/urable-import")).UrableImport,
}))

type Phase = "idle" | "mapping" | "uploading" | "estimate" | "extracting" | "review"

type ImportResponse = {
  ok: boolean
  jobId?: string
  counts?: { total: number; kept: number; dropped: number }
  estimate?: { units: number; credits: number; retailCents: number }
  error?: string
}

type ExtractResponse = {
  ok: boolean
  done?: boolean
  extracted?: number
  remaining?: number
  candidates?: ReviewCandidate[]
  error?: string
}

const SOURCES: { id: ImportSourceType; label: string; accept: string; hint: string }[] = [
  { id: "structured_csv", label: "Spreadsheet (.csv)", accept: ".csv", hint: "Any spreadsheet with columns — customers, vehicles, stages. Google Sheets: File → Download → CSV" },
  { id: "contacts_csv", label: "Customer list (.csv)", accept: ".csv", hint: "A CSV export from your CRM, Google Contacts, or a spreadsheet" },
  { id: "vcard", label: "Contacts (.vcf)", accept: ".vcf,.vcard", hint: "A vCard address book" },
  { id: "mbox", label: "Email (.mbox)", accept: ".mbox", hint: "A Gmail / Google Takeout export" },
]

/** Owner-facing names for the column roles (wizard remap dropdowns). */
const ROLE_LABELS: Record<CsvColumnRole, string> = {
  name: "Name",
  first_name: "First name",
  last_name: "Last name",
  phone: "Phone",
  email: "Email",
  vehicle: "Vehicle (combined)",
  vehicle_year: "Vehicle year",
  vehicle_make: "Vehicle make",
  vehicle_model: "Vehicle model",
  vehicle_color: "Vehicle color",
  services: "Services",
  stage: "Pipeline stage",
  source: "Lead source",
  last_transaction_at: "Last service date",
  notes: "Keep as note",
}

const DECISION_GROUPS: {
  kind: ReviewCandidate["decision"]["kind"]
  title: string
  blurb: string
}[] = [
  { kind: "new", title: "Ready to add", blurb: "New to your customer list." },
  { kind: "merge_into", title: "Possible duplicates", blurb: "Looks like someone you already have — we'll fill the gaps." },
  { kind: "ambiguous", title: "Needs a look", blurb: "Conflicting details — your call." },
]

export function RecoveryFlow({
  shopId,
  shopName,
  provider: initialProvider,
  spreadsheet,
  urableEnabled,
  initialJobId,
  initialCandidates,
  embedded = false,
  onAdded,
}: {
  shopId: string
  shopName: string
  provider: ShopSoftware | null
  spreadsheet: boolean
  urableEnabled: boolean
  initialJobId?: string
  initialCandidates?: ReviewCandidate[]
  /** Inside setup: the step has its own heading, and a spreadsheet comes first. */
  embedded?: boolean
  /** Called once approved customers are saved. */
  onAdded?: () => void
}) {
  const router = useRouter()
  const [phase, setPhase] = React.useState<Phase>(
    initialCandidates && initialCandidates.length >= 0 && initialJobId
      ? "review"
      : "idle"
  )
  const [provider, setProvider] = React.useState(initialProvider)
  const software = provider ? SHOP_SOFTWARE[provider] : null
  const [previewInfo, setPreviewInfo] = React.useState("")
  const [source, setSource] = React.useState<ImportSourceType>(embedded || provider || spreadsheet ? "structured_csv" : "mbox")
  const [file, setFile] = React.useState<File | null>(null)
  const [jobId, setJobId] = React.useState<string | null>(initialJobId ?? null)
  const [estimate, setEstimate] = React.useState<ImportResponse["estimate"] | null>(null)
  const [counts, setCounts] = React.useState<ImportResponse["counts"] | null>(null)
  const [progress, setProgress] = React.useState<{ extracted: number; remaining: number } | null>(null)
  const [candidates, setCandidates] = React.useState<ReviewCandidate[]>(
    initialCandidates ?? []
  )
  const [selected, setSelected] = React.useState<Set<string>>(new Set())
  const [approving, setApproving] = React.useState(false)
  const [dupeStrategy, setDupeStrategy] = React.useState<DuplicateStrategy>(embedded || provider || spreadsheet ? "skip" : "update")
  // C7 mapping step state — parsed client-side (the mapper is pure code).
  const [mapping, setMapping] = React.useState<CsvMapping | null>(null)
  const [sampleRows, setSampleRows] = React.useState<string[][]>([])
  const fileRef = React.useRef<HTMLInputElement | null>(null)

  const activeSource = SOURCES.find((s) => s.id === source)!

  function startOver() {
    setFile(null)
    setPreviewInfo("")
    setMapping(null)
    setSampleRows([])
    setJobId(null)
    setEstimate(null)
    setCounts(null)
    setPhase("idle")
  }

  /** structured_csv detours through the mapping step before upload. */
  async function scan(candidate: File | null = file) {
    if (!candidate) return
    if (source !== "structured_csv") {
      await upload(null)
      return
    }
    try {
      const rows = parseCsv(await candidate.text())
      if (rows.length === 0) {
        toast.error("That file looks empty.")
        return
      }
      const auto = autoMapColumns(rows, detectHeaderRow(rows))
      const dataStart = auto.headerRowIndex !== null ? auto.headerRowIndex + 1 : 0
      setMapping(auto)
      setSampleRows(rows.slice(dataStart, dataStart + 3))
      setPhase("mapping")
    } catch {
      toast.error("Couldn't read that file — is it a CSV?")
    }
  }

  async function upload(csvMapping: CsvMapping | null) {
    if (!file) return
    setPhase("uploading")
    const fd = new FormData()
    fd.append("file", file)
    fd.append("expected_shop_id", shopId)
    fd.append("source_type", source)
    if (csvMapping) fd.append("csv_mapping", JSON.stringify(csvMapping))
    try {
      const res = await fetch("/api/recovery/import", { method: "POST", body: fd })
      const data = (await res.json()) as ImportResponse
      if (!data.ok || !data.jobId) {
        toast.error(data.error ?? "Couldn't read that file.")
        setPhase("idle")
        return
      }
      setJobId(data.jobId)
      setCounts(data.counts ?? null)
      setEstimate(data.estimate ?? null)
      setPhase("estimate")
    } catch {
      toast.error("Upload failed — try again.")
      setPhase("idle")
    }
  }

  async function runExtraction() {
    if (!jobId) return
    setPhase("extracting")
    setProgress({ extracted: 0, remaining: estimate?.units ?? 0 })
    try {
      // Drain the chunked extractor until the job reports done.
      // Bounded so a stuck job can't loop forever.
      for (let i = 0; i < 500; i++) {
        const res = await fetch(`/api/recovery/import/${jobId}/extract`, {
          method: "POST",
        })
        const data = (await res.json()) as ExtractResponse
        if (!data.ok) {
          toast.error(data.error ?? "Extraction stopped.")
          setPhase("estimate")
          return
        }
        setProgress((p) => ({
          extracted: (p?.extracted ?? 0) + (data.extracted ?? 0),
          remaining: data.remaining ?? 0,
        }))
        if (data.done) {
          setCandidates(data.candidates ?? [])
          setPhase("review")
          return
        }
      }
      toast.error("This import is taking too long — we'll keep working in the background.")
    } catch {
      toast.error("Extraction failed — try again.")
      setPhase("estimate")
    }
  }

  function toggle(key: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function selectAll(keys: string[]) {
    setSelected((prev) => {
      const next = new Set(prev)
      const allOn = keys.every((k) => next.has(k))
      for (const k of keys) {
        if (allOn) next.delete(k)
        else next.add(k)
      }
      return next
    })
  }

  async function approve() {
    if (!jobId || selected.size === 0) return
    setApproving(true)
    const keys = [...selected]
    const result = await approveRecoveryCandidates(jobId, keys, {
      duplicateStrategy: dupeStrategy,
    })
    setApproving(false)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    const skippedNote = result.skipped > 0 ? ` (${result.skipped} skipped)` : ""
    toast.success(
      `Added ${result.added} and updated ${result.merged}${skippedNote} — they're in your customers now.`
    )
    setCandidates((prev) => prev.filter((c) => !selected.has(c.key)))
    setSelected(new Set())
    if (result.added + result.merged > 0) onAdded?.()
    router.refresh()
  }

  async function downloadErrorReport() {
    if (!jobId) return
    const result = await getRecoveryErrorReport(jobId)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    const blob = new Blob([result.csv], { type: "text/csv;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = "import-errors.csv"
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="space-y-8">
      {embedded && phase === "idle" && !file && (
        <label className="block space-y-2 text-sm font-medium">
          <span>Where is your customer list?</span>
          <select
            className="block h-11 w-full rounded-md border border-border bg-background px-3"
            value={provider ?? ""}
            onChange={(event) => {
              setSource("structured_csv")
              setProvider(parseShopSoftware(event.target.value))
            }}
          >
            <option value="">Spreadsheet or another file</option>
            {SHOP_SOURCES.map(id => <option key={id} value={id}>{SHOP_SOFTWARE[id].label}</option>)}
          </select>
        </label>
      )}
      {(software || embedded) && (
        <div className="space-y-2">
          <p className="label-eyebrow">Import into {shopName}</p>
          {!embedded && software && <h1 className="text-2xl font-semibold">{software.label} customers</h1>}
          <p className="text-sm text-muted-foreground">Review the columns, check the estimate and choose which customers to save. Importing does not contact anyone or turn on sync.</p>
          {previewInfo && <p role="status" className="text-sm font-medium">{previewInfo}</p>}
        </div>
      )}
      {phase === "idle" && provider === "urable" && urableEnabled && (
        <React.Suspense fallback={<p role="status">Loading the optional Urable preview…</p>}>
          <UrableImport shopId={shopId} onPreview={(next, message) => {
            setPreviewInfo(message)
            setFile(next)
            void scan(next)
          }} />
        </React.Suspense>
      )}
      {phase === "idle" || phase === "uploading" ? (
        <UploadStep
          software={software}
          sources={SOURCES}
          source={source}
          onSource={setSource}
          file={file}
          onFile={(next) => {
            setPreviewInfo("")
            setFile(next)
          }}
          fileRef={fileRef}
          accept={activeSource.accept}
          hint={activeSource.hint}
          uploading={phase === "uploading"}
          onScan={() => void scan()}
          embedded={embedded}
        />
      ) : null}

      {phase === "mapping" && mapping ? (
        <MappingStep
          mapping={mapping}
          sampleRows={sampleRows}
          onChange={setMapping}
          onConfirm={() => upload(mapping)}
          onCancel={startOver}
        />
      ) : null}

      {phase === "estimate" && estimate && counts ? (
        <EstimateStep
          counts={counts}
          estimate={estimate}
          onConfirm={runExtraction}
          onCancel={startOver}
        />
      ) : null}

      {phase === "extracting" ? <ExtractingStep progress={progress} /> : null}

      {phase === "review" ? (
        <ReviewStep
          candidates={candidates}
          selected={selected}
          onToggle={toggle}
          onSelectAll={selectAll}
          approving={approving}
          onApprove={approve}
          dupeStrategy={dupeStrategy}
          onDupeStrategy={setDupeStrategy}
          droppedCount={counts?.dropped ?? 0}
          onErrorReport={downloadErrorReport}
        />
      ) : null}
    </div>
  )
}

/**
 * C7 mapping step — every column with its auto-detected role (header AND
 * content-based), remappable per column. Unmapped columns become notes, so
 * nothing is dropped silently.
 */
function MappingStep({
  mapping,
  sampleRows,
  onChange,
  onConfirm,
  onCancel,
}: {
  mapping: CsvMapping
  sampleRows: string[][]
  onChange: (m: CsvMapping) => void
  onConfirm: () => void
  onCancel: () => void
}) {
  const setRole = (index: number, role: CsvColumnRole) => {
    onChange({
      ...mapping,
      columns: mapping.columns.map((c) =>
        c.index === index ? { ...c, role, byContent: false } : c
      ),
    })
  }
  return (
    <section className="space-y-5">
      <SectionHeader
        eyebrow="Check the columns"
        title="Check your columns"
        subhead="We matched each column by its header and its contents. Fix anything we got wrong — columns marked “Keep as note” land on the customer's file so nothing is lost."
      />
      <MotionCard interactive={false} className="divide-y divide-border/60 p-0">
        {mapping.columns.map((col) => (
          <div
            key={col.index}
            className="flex flex-wrap items-center gap-3 px-4 py-3 sm:flex-nowrap"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-foreground">{col.header}</p>
              <p className="truncate text-xs text-muted-foreground">
                {sampleRows
                  .map((r) => (r[col.index] ?? "").trim())
                  .filter(Boolean)
                  .slice(0, 2)
                  .join(" · ") || "(empty)"}
              </p>
            </div>
            <Select
              value={col.role}
              onValueChange={(v) => setRole(col.index, v as CsvColumnRole)}
            >
              <SelectTrigger className="w-48 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CSV_COLUMN_ROLES.map((role) => (
                  <SelectItem key={role} value={role}>
                    {ROLE_LABELS[role]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ))}
      </MotionCard>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="button" size="lg" onClick={onConfirm} className="h-11">
          Looks right — scan it
        </Button>
        <Button type="button" variant="ghost" size="lg" onClick={onCancel} className="h-11">
          Start over
        </Button>
      </div>
    </section>
  )
}

function UploadStep({
  software,
  sources,
  source,
  onSource,
  file,
  onFile,
  fileRef,
  accept,
  hint,
  uploading,
  onScan,
  embedded,
}: {
  software: (typeof SHOP_SOFTWARE)[ShopSoftware] | null
  sources: typeof SOURCES
  source: ImportSourceType
  onSource: (s: ImportSourceType) => void
  file: File | null
  onFile: (f: File | null) => void
  fileRef: React.RefObject<HTMLInputElement | null>
  accept: string
  hint: string
  uploading: boolean
  onScan: () => void
  embedded: boolean
}) {
  const [dragging, setDragging] = React.useState(false)
  return (
    <section className="space-y-5">
      {software ? (
        <div className="space-y-2">
          <h2 className="font-medium">Use a spreadsheet</h2>
          <p className="text-sm text-muted-foreground">{software.instructions}</p>
          {software.guide && <a href={software.guide} target="_blank" rel="noreferrer" className="text-sm text-accent-text underline underline-offset-4">How to export from {software.label}</a>}
        </div>
      ) : embedded ? null : (
        <SectionHeader
          eyebrow="Import your customers"
          title="Bring your customers into Gradia"
          subhead="Upload a customer list or email export. Review the matches and choose what to save."
        />
      )}

      {!software && (
        <div className="flex flex-wrap gap-2">
          {sources.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => {
                onSource(s.id)
                onFile(null)
              }}
              className={cn(
                "rounded-full border px-3.5 py-1.5 text-sm transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
                source === s.id
                  ? "border-primary/40 bg-primary/10 text-foreground"
                  : "border-border/60 text-muted-foreground hover:border-border hover:text-foreground"
              )}
            >
              {s.label}
            </button>
          ))}
        </div>
      )}

      <MotionCard interactive={false} className="p-0">
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragging(false)
            const f = e.dataTransfer.files?.[0]
            if (f) onFile(f)
          }}
          className={cn(
            "flex w-full flex-col items-center gap-2 rounded-md border-2 border-dashed px-6 py-12 text-center transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
            dragging ? "border-primary/50 bg-primary/5" : "border-border/60"
          )}
        >
          <FileUp className="size-6 text-primary" aria-hidden />
          <p className="font-display text-lg text-foreground">
            {file ? file.name : "Drop your file here"}
          </p>
          <p className="text-sm text-muted-foreground">{hint}</p>
        </button>
        <input
          ref={fileRef}
          type="file"
          accept={accept}
          className="hidden"
          onChange={(e) => onFile(e.target.files?.[0] ?? null)}
        />
      </MotionCard>

      <Button
        type="button"
        size="lg"
        disabled={!file || uploading}
        onClick={onScan}
        className="h-11 gap-2"
      >
        {uploading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
        {uploading ? "Reading your file…" : "Scan for customers"}
      </Button>
    </section>
  )
}

function EstimateStep({
  counts,
  estimate,
  onConfirm,
  onCancel,
}: {
  counts: { kept: number; dropped: number }
  estimate: { units: number; credits: number }
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <MotionCard interactive={false} className="space-y-4 p-6 sm:p-8">
      <div className="space-y-1">
        <p className="label-eyebrow text-muted-foreground/70">Here&apos;s the plan</p>
        <p className="font-display text-2xl text-foreground">
          {counts.kept} worth a <span className="italic">closer look</span>.
        </p>
        <p className="max-w-prose text-sm text-muted-foreground">
          {counts.dropped > 0
            ? `We set aside ${counts.dropped} rows we couldn't use. `
            : null}
          {estimate.credits > 0 ? (
            <>
              Reading the rest will use about{" "}
              <span className="font-medium text-foreground">
                {estimate.credits} credits
              </span>{" "}
              — your file is staged for review. Only approved customers join your list.
            </>
          ) : (
            <>No credits needed. Your file is staged for review. You choose which customers to add.</>
          )}
        </p>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="button" size="lg" onClick={onConfirm} className="h-11 gap-2">
          {estimate.credits > 0
            ? `Read them (${estimate.credits} credits)`
            : "Review what we found"}
        </Button>
        <Button type="button" variant="ghost" size="lg" onClick={onCancel} className="h-11">
          Start over
        </Button>
      </div>
    </MotionCard>
  )
}

function ExtractingStep({
  progress,
}: {
  progress: { extracted: number; remaining: number } | null
}) {
  const total = (progress?.extracted ?? 0) + (progress?.remaining ?? 0)
  return (
    <MotionCard interactive={false} className="flex items-center gap-4 p-6 sm:p-8">
      <Loader2 className="size-5 animate-spin text-primary" aria-hidden />
      <div>
        <p className="font-display text-lg text-foreground">Reading through them…</p>
        <p className="text-sm text-muted-foreground">
          {progress ? `${progress.extracted} of ${total} so far` : "Getting started"}
        </p>
      </div>
    </MotionCard>
  )
}

function ReviewStep({
  candidates,
  selected,
  onToggle,
  onSelectAll,
  approving,
  onApprove,
  dupeStrategy,
  onDupeStrategy,
  droppedCount,
  onErrorReport,
}: {
  candidates: ReviewCandidate[]
  selected: Set<string>
  onToggle: (key: string) => void
  onSelectAll: (keys: string[]) => void
  approving: boolean
  onApprove: () => void
  dupeStrategy: DuplicateStrategy
  onDupeStrategy: (s: DuplicateStrategy) => void
  droppedCount: number
  onErrorReport: () => void
}) {
  if (candidates.length === 0) {
    return (
      <MotionCard interactive={false} className="px-6 py-16 text-center">
        <p className="font-display text-2xl text-foreground">
          <span className="italic">All</span>{" "}sorted.
        </p>
        <p className="mx-auto mt-1.5 max-w-sm text-sm text-muted-foreground">
          Nothing left to review — the customers you approved are in your list now.
        </p>
      </MotionCard>
    )
  }

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SectionHeader
          eyebrow="What we found"
          title={
            <>
              {candidates.length} past{" "}
              <span className="italic">{candidates.length === 1 ? "customer" : "customers"}</span>.
            </>
          }
        />
        <Button
          type="button"
          size="lg"
          disabled={approving || selected.size === 0}
          onClick={onApprove}
          className="h-11 gap-2"
        >
          {approving ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <UserPlus className="size-4" aria-hidden />}
          Add {selected.size > 0 ? selected.size : ""} selected
        </Button>
      </div>

      {droppedCount > 0 ? (
        <button
          type="button"
          onClick={onErrorReport}
          className="text-sm font-medium text-primary transition-colors hover:text-primary/80"
        >
          {droppedCount} row{droppedCount === 1 ? "" : "s"} couldn&apos;t be imported —
          download the error report
        </button>
      ) : null}

      {DECISION_GROUPS.map((g) => {
        const items = candidates.filter((c) => c.decision.kind === g.kind)
        if (items.length === 0) return null
        const keys = items.map((c) => c.key)
        const allOn = keys.every((k) => selected.has(k))
        return (
          <section key={g.kind} className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="label-eyebrow text-muted-foreground/70">
                  {g.title} · {items.length}
                </p>
                <p className="text-sm text-muted-foreground">{g.blurb}</p>
              </div>
              <div className="flex shrink-0 items-center gap-3">
                {g.kind === "merge_into" ? (
                  <Select
                    value={dupeStrategy}
                    onValueChange={(v) => onDupeStrategy(v as DuplicateStrategy)}
                  >
                    <SelectTrigger className="h-8 w-40 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="update">Fill their gaps</SelectItem>
                      <SelectItem value="skip">Skip them</SelectItem>
                      <SelectItem value="create">Add as new anyway</SelectItem>
                    </SelectContent>
                  </Select>
                ) : null}
                <button
                  type="button"
                  onClick={() => onSelectAll(keys)}
                  className="text-sm font-medium text-primary transition-colors hover:text-primary/80"
                >
                  {allOn ? "Deselect all" : "Select all"}
                </button>
              </div>
            </div>
            <div className="grid gap-2">
              {items.map((c) => (
                <CandidateRow
                  key={c.key}
                  candidate={c}
                  checked={selected.has(c.key)}
                  onToggle={() => onToggle(c.key)}
                />
              ))}
            </div>
          </section>
        )
      })}
    </div>
  )
}

function CandidateRow({
  candidate,
  checked,
  onToggle,
}: {
  candidate: ReviewCandidate
  checked: boolean
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className={cn(
        "flex items-center gap-3 rounded-md border px-4 py-3 text-left transition-colors",
        checked ? "border-primary/40 bg-primary/5" : "border-border/60 hover:border-border"
      )}
    >
      <span
        className={cn(
          "flex size-5 shrink-0 items-center justify-center rounded-md border transition-colors",
          checked ? "border-primary bg-primary text-primary-foreground" : "border-border"
        )}
        aria-hidden
      >
        {checked ? <CheckCircle2 className="size-4" /> : null}
      </span>
      <Users className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-foreground">
          {candidate.name ?? "Unknown name"}
          {candidate.vehicle ? (
            <span className="ml-2 font-normal text-muted-foreground">
              {candidate.vehicle}
            </span>
          ) : null}
          {candidate.stage ? (
            <span className="ml-2 rounded-full border border-border/60 px-2 py-0.5 text-xs font-normal text-muted-foreground">
              {candidate.stage.replace(/_/g, " ")}
            </span>
          ) : null}
        </p>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
          {candidate.phones[0] ? (
            <span className="inline-flex items-center gap-1">
              <Phone className="size-3" aria-hidden />
              {candidate.phones[0]}
            </span>
          ) : null}
          {candidate.emails[0] ? (
            <span className="inline-flex items-center gap-1">
              <Mail className="size-3" aria-hidden />
              {candidate.emails[0]}
            </span>
          ) : null}
        </p>
      </div>
    </button>
  )
}
