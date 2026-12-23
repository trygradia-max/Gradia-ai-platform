"use client"

import { isRecordAction } from "@/lib/control-center/record-command"
import { CALENDAR_NOTICE_MS, calendarNotice } from "@/lib/calendar-notice"
import type { QuotePreview } from "@/lib/data/proposal-context"
import { hasProposalEditor, readAppointmentChange, readQuoteProposal } from "@/lib/proposal-view"
import { formatPriceUsd } from "@/lib/service-pricing"
import { RecordProposalDetails } from "./record-proposal-details"
import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { AnimatePresence, motion, useReducedMotion } from "framer-motion"
import {
  Calendar,
  FileText,
  Loader2,
  Mail,
  MessageSquare,
  Pencil,
  StickyNote,
  TriangleAlert,
  User,
  type LucideIcon,
} from "lucide-react"
import { toast } from "sonner"

import {
  approveFromDashboard,
  approveWithConflictOverride,
  rejectFromDashboard,
  undoRejectFromDashboard,
} from "@/app/actions/approvals"
import type { AvailabilitySummary } from "@/lib/availability"
import { groupCampaigns } from "@/lib/campaigns"
import { CampaignCard } from "@/components/gradia/campaign-card"
import { CallerIdentityNote } from "@/components/gradia/caller-identity-note"
import { STRINGS } from "@/lib/strings"
import { Button, buttonVariants } from "@/components/ui/button"
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill"
import { MotionCard } from "@/components/gradia/motion/motion-card"
import {
  PageStagger,
  StaggerItem,
} from "@/components/gradia/motion/page-stagger"
import { SectionHeader } from "@/components/gradia/section-header"
import type {
  LeadStatus,
  PendingActionRow,
  PendingActionType,
} from "@/lib/types/database"
import { cn } from "@/lib/utils"

type LeadProposal = {
  customer_name: string
  phone: string
  car_info: string | null
  pin_notes: string | null
  status: LeadStatus
}

type NoteProposal = {
  content: string
  customer_name: string | null
  phone: string | null
}

type BookingProposal = {
  customer_name: string
  phone: string
  car_info: string | null
  service: string | null
  iso_start_time: string
  duration_minutes: number
  timezone: string | null
  pin_notes: string | null
}

type SmsProposal = {
  to_phone: string
  body: string
  customer_name: string | null
  reason: string | null
}

type EmailProposal = {
  to_email: string
  subject: string
  body: string
  customer_name: string | null
  reason: string | null
}

function formatWhen(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const opts: Intl.DateTimeFormatOptions = {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }
  return new Intl.DateTimeFormat(undefined, opts).format(d)
}

function formatBookingWhen(iso: string, minutes: number): string {
  return `${formatWhen(iso)} · ${minutes} min`
}

function formatRelative(iso: string): string {
  const then = new Date(iso).getTime()
  const seconds = Math.max(0, Math.round((Date.now() - then) / 1000))
  if (seconds < 60) return "just now"
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} hr${hours === 1 ? "" : "s"} ago`
  const days = Math.round(hours / 24)
  return `${days} day${days === 1 ? "" : "s"} ago`
}

type ActionMeta = {
  icon: LucideIcon
  label: string
  /** Color tone of the icon tile + accent rail. */
  tone: "lead" | "booking" | "outbound" | "money" | "note"
}

const ACTION_META: Record<PendingActionType, ActionMeta> = {
  update_customer: { icon: User, label: "Customer edit", tone: "lead" },
  resolve_customer: { icon: User, label: "Customer identity", tone: "lead" },
  record_interaction: { icon: StickyNote, label: "Reported history", tone: "note" },
  create_lead: { icon: User, label: "Lead", tone: "lead" },
  add_note: { icon: StickyNote, label: "Note", tone: "note" },
  book_appointment: { icon: Calendar, label: "Booking", tone: "booking" },
  reschedule_appointment: { icon: Calendar, label: "Reschedule", tone: "booking" },
  cancel_appointment: { icon: Calendar, label: "Cancellation", tone: "booking" },
  send_sms: { icon: MessageSquare, label: "SMS", tone: "outbound" },
  send_email: { icon: Mail, label: "Email", tone: "outbound" },
  create_quote: { icon: FileText, label: "Draft quote", tone: "money" },
}

const TONE_STYLE: Record<
  ActionMeta["tone"],
  { tile: string; rail: string; pill: StatusPillTone }
> = {
  lead: {
    tile: "bg-primary/12 text-primary ring-primary/25",
    rail: "before:bg-gradient-to-b before:from-primary/40 before:via-primary/15 before:to-transparent",
    pill: "accent",
  },
  booking: {
    tile: "bg-status-success-bg text-status-success-fg ring-status-success/25",
    rail: "before:bg-gradient-to-b before:from-status-success-fg/40 before:via-status-success-fg/15 before:to-transparent",
    pill: "good",
  },
  outbound: {
    tile: "bg-status-warning-bg text-status-warning-fg ring-status-warning/25",
    rail: "before:bg-gradient-to-b before:from-status-warning-fg/40 before:via-status-warning-fg/15 before:to-transparent",
    pill: "warn",
  },
  money: {
    tile: "bg-status-warning-bg text-status-warning-fg ring-status-warning/25",
    rail: "before:bg-gradient-to-b before:from-status-warning-fg/40 before:via-status-warning-fg/15 before:to-transparent",
    pill: "warn",
  },
  note: {
    tile: "bg-muted text-muted-foreground ring-border/60",
    rail: "",
    pill: "muted",
  },
}

/** Cards drawn per page of the queue (PERF-001); "Show N more" adds a page. */
const APPROVALS_PAGE = 12

const A = STRINGS.pages.approvals

export function ApprovalsList({
  items: serverItems,
  reasons = {},
  previews = {},
}: {
  items: PendingActionRow[]
  /** Decision-log "why" lines by action id. Absent: nothing was logged. */
  reasons?: Record<string, string>
  /** Menu-price previews for draft-quote proposals by action id. */
  previews?: Record<string, QuotePreview>
}) {
  const router = useRouter()
  const reduce = useReducedMotion()
  // Track only what we've optimistically dropped, derived against the server
  // list at render — no effect, no re-seeding. A decided card slides out the
  // instant it's tapped (optimistic, no reload — FOCUS spec §4.4); after the
  // background refresh the server list no longer carries it anyway.
  const [removed, setRemoved] = React.useState<Set<string>>(new Set())
  // Guards a double-tap in the window before the card animates away.
  const inFlight = React.useRef<Set<string>>(new Set())
  // PERF-001: handlers read the latest server list through a ref so they stay
  // referentially stable — that lets ApprovalCard be memoized, so tapping one
  // card re-renders one card, not all sixty (baseline: 216 ms to next paint
  // on a 4× throttled CPU — PERF-001 ticket §Measurements).
  const serverItemsRef = React.useRef(serverItems)
  React.useEffect(() => {
    serverItemsRef.current = serverItems
  }, [serverItems])

  // PERF-001: draw the queue a page at a time. Every card is a memoized
  // ApprovalCard, but a 60-card list still costs React a reconcile and the
  // browser a layout on every decision (179 ms to next paint on a 4× throttled
  // CPU with all 59 cards mounted). The page header already says the true
  // pending count; the rest is one tap away and never silently hidden.
  const [pageSize, setPageSize] = React.useState(APPROVALS_PAGE)
  const open = serverItems.filter((i) => !removed.has(i.id))
  // A campaign is one card with one decision until the owner opens it up. While its sending runs, or its
  // result is showing, the card stays: `campaigns` keys on the server list so it can't vanish mid-send.
  const campaigns = groupCampaigns(serverItems)
  const [expanded, setExpanded] = React.useState<Set<string>>(new Set())
  const folded = new Set(campaigns.filter((c) => !expanded.has(c.id)).flatMap((c) => c.items.map((i) => i.id)))
  const listed = open.filter((i) => !folded.has(i.id))
  const visible = listed.slice(0, pageSize)
  const remaining = listed.length - visible.length
  const markSent = React.useCallback((id: string) => setRemoved((prev) => new Set(prev).add(id)), [])

  const handleDecision = React.useCallback(async function handleDecision(
    id: string,
    decision: "approve" | "reject"
  ): Promise<void> {
    if (inFlight.current.has(id)) return
    if (!serverItemsRef.current.some((i) => i.id === id)) return
    inFlight.current.add(id)

    // Optimistic: hide the card now; "Sent ✓" is implied by the toast.
    setRemoved((prev) => new Set(prev).add(id))

    const rollback = () => {
      setRemoved((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      inFlight.current.delete(id)
    }

    let result: Awaited<ReturnType<typeof approveFromDashboard>>
    try {
      result =
        decision === "approve"
          ? await approveFromDashboard(id)
          : await rejectFromDashboard(id)
    } catch {
      // Network-level failure (the action never reached the server, or the
      // response never came back): un-hide the card, say so out loud.
      // Silent failure is forbidden.
      rollback()
      toast.error(STRINGS.toasts.decisionFailed)
      return
    }

    if (!result.ok) {
      // Reconcile failure — un-hide the card so the owner can retry. The
      // refresh pulls any conflict info the executor wrote back (P0-004).
      rollback()
      toast.error(result.error)
      router.refresh()
      return
    }

    if (result.alreadyDecided) {
      toast.message(STRINGS.toasts.alreadyDecided)
    } else if (decision === "approve") {
      // Approve executed for real, so no undo is offered. The toast says what the
      // executor did for this kind of action; only a message says it was sent.
      const type = serverItemsRef.current.find((i) => i.id === id)?.action_type
      const action = { label: A.viewResult, onClick: () => router.push(`/approvals/${id}`) }
      const notice = calendarNotice(type, result.calendarUnconfirmed)
      if (notice) toast.warning(notice, { action, duration: CALENDAR_NOTICE_MS })
      else toast.success(type ? A.done[type] : STRINGS.toasts.saved, { action })
    } else {
      // Drop is reversible: undo restores the card to the queue.
      toast.success(STRINGS.toasts.approvalDropped, {
        action: {
          label: STRINGS.actions.undo,
          onClick: () => {
            void (async () => {
              let undo: Awaited<ReturnType<typeof undoRejectFromDashboard>>
              try {
                undo = await undoRejectFromDashboard(id)
              } catch {
                toast.error(STRINGS.toasts.couldntSave)
                return
              }
              if (!undo.ok) {
                toast.error(undo.error)
                return
              }
              setRemoved((prev) => {
                const next = new Set(prev)
                next.delete(id)
                return next
              })
              toast.success(STRINGS.toasts.approvalRestored)
              router.refresh()
            })()
          },
        },
      })
    }

    // Background reconcile: refresh the badge + any server-derived state. The
    // card is already gone, so this never blocks the interaction.
    inFlight.current.delete(id)
    router.refresh()
  }, [router])

  // P0-004 / D-016: "Book it anyway" — approve through a known conflict with
  // a recorded reason. Same optimistic pattern as a normal approve.
  const handleOverride = React.useCallback(async function handleOverride(
    id: string,
    reason: string
  ): Promise<void> {
    if (inFlight.current.has(id)) return
    if (!serverItemsRef.current.some((i) => i.id === id)) return
    inFlight.current.add(id)
    setRemoved((prev) => new Set(prev).add(id))
    const rollback = () => {
      setRemoved((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      inFlight.current.delete(id)
    }

    let result: Awaited<ReturnType<typeof approveWithConflictOverride>>
    try {
      result = await approveWithConflictOverride(id, reason)
    } catch {
      rollback()
      toast.error(STRINGS.toasts.decisionFailed)
      return
    }
    if (!result.ok) {
      rollback()
      toast.error(result.error)
      router.refresh()
      return
    }
    if (result.alreadyDecided) {
      toast.message(STRINGS.toasts.alreadyDecided)
    } else {
      toast.success(STRINGS.conflicts.overrideRecorded)
      const notice = calendarNotice(serverItemsRef.current.find((i) => i.id === id)?.action_type, result.calendarUnconfirmed)
      if (notice) toast.warning(notice, { duration: CALENDAR_NOTICE_MS })
    }
    inFlight.current.delete(id)
    router.refresh()
  }, [router])

  if (open.length === 0) {
    return <EmptyState />
  }

  return (
    <div className="space-y-4">
      {campaigns.map((c) => (
        <CampaignCard
          key={c.id}
          campaign={{ ...c, items: c.items.filter((i) => !removed.has(i.id)), sendable: c.sendable.filter((i) => !removed.has(i.id)) }}
          expanded={expanded.has(c.id)}
          onToggle={() => setExpanded((prev) => {
            const next = new Set(prev)
            if (!next.delete(c.id)) next.add(c.id)
            return next
          })}
          onSent={markSent}
        />
      ))}
      <PageStagger className="grid gap-3">
        <AnimatePresence initial={false}>
          {visible.map((item) => {
            const meta = ACTION_META[item.action_type]
            const isEditRequested = item.status === "edit_requested"

            return (
              <motion.div
                key={item.id}
                // PERF-001: position-only layout animation — siblings slide up
                // without framer re-measuring every card's size on each change.
                layout={reduce ? false : "position"}
                exit={
                  reduce
                    ? { opacity: 0 }
                    : { opacity: 0, x: 24, transition: { duration: 0.15 } }
                }
              >
                <StaggerItem>
                  <ApprovalCard
                    item={item}
                    meta={meta}
                    reason={reasons[item.id] ?? null}
                    preview={previews[item.id] ?? null}
                    isEditRequested={isEditRequested}
                    approveBusy={false}
                    rejectBusy={false}
                    anyBusy={false}
                    onDecision={handleDecision}
                    onOverride={handleOverride}
                  />
                </StaggerItem>
              </motion.div>
            )
          })}
        </AnimatePresence>
      </PageStagger>
      {remaining > 0 ? (
        <Button
          type="button"
          variant="outline"
          className="w-full sm:w-auto"
          onClick={() => setPageSize((n) => n + APPROVALS_PAGE)}
        >
          {STRINGS.pages.approvals.showMore(remaining)}
        </Button>
      ) : null}
    </div>
  )
}

/** Memoized (PERF-001): props are the row + stable callbacks, so a decision
 *  on one card leaves the other cards' render output untouched. */
const ApprovalCard = React.memo(function ApprovalCard({
  item,
  meta,
  reason,
  preview,
  isEditRequested,
  approveBusy,
  rejectBusy,
  anyBusy,
  onDecision,
  onOverride,
}: {
  item: PendingActionRow
  meta: ActionMeta
  reason: string | null
  preview: QuotePreview | null
  isEditRequested: boolean
  approveBusy: boolean
  rejectBusy: boolean
  anyBusy: boolean
  onDecision: (id: string, decision: "approve" | "reject") => void
  onOverride: (id: string, reason: string) => void
}) {
  const Icon = meta.icon
  const tone = TONE_STYLE[meta.tone]

  // P0-004: conflict info staged with (or written back onto) the card.
  const isCalendarAction =
    item.action_type === "book_appointment" ||
    item.action_type === "reschedule_appointment"
  const availability = isCalendarAction
    ? (item.payload as { availability?: AvailabilitySummary }).availability
    : undefined
  const blockingConflicts =
    availability?.conflicts.filter((c) => c.severity === "blocking") ?? []
  const [overrideOpen, setOverrideOpen] = React.useState(false)
  const [overrideReason, setOverrideReason] = React.useState("")

  return (
    <MotionCard
      interactive={false}
      className={cn(
        "relative overflow-hidden p-5 sm:p-6",
        // Accent rail on the left edge, color-coded to the action type.
        // Notes get no rail (low stakes); everything else does.
        tone.rail &&
          "before:absolute before:inset-y-0 before:left-0 before:w-[2px] before:content-['']",
        tone.rail
      )}
    >
      <header className="flex flex-wrap items-start justify-between gap-3 pb-3">
        <div className="flex min-w-0 items-start gap-3">
          <div
            className={cn(
              "flex size-10 shrink-0 items-center justify-center rounded-xl ring-1",
              tone.tile
            )}
          >
            <Icon className="size-[18px]" aria-hidden />
          </div>
          <div className="min-w-0 space-y-0.5">
            <p className="label-eyebrow text-muted-foreground">{meta.label}</p>
            <div className="font-display text-lg leading-tight tracking-tight text-foreground">
              <ActionHeader item={item} />
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill tone={isEditRequested ? "warn" : tone.pill}>
            {isEditRequested ? "Edit needed" : "Pending"}
          </StatusPill>
        </div>
      </header>

      <div className="space-y-3 sm:pl-[52px]">
        <ActionBody item={item} preview={preview} />
        <CallerIdentityNote payload={item.payload as Record<string, unknown>} />
        {availability ? <ConflictWarning availability={availability} /> : null}
        <dl className="space-y-1 text-xs">
          {reason ? (
            <div>
              <dt className="inline font-medium text-foreground">{A.why}: </dt>
              <dd className="inline text-muted-foreground">{reason}</dd>
            </div>
          ) : null}
          <div>
            <dt className="inline font-medium text-foreground">{A.ifApproved}: </dt>
            <dd className="inline text-muted-foreground">
              {/* Said before anyone decides, not hidden behind an icon. */}
              {STRINGS.help.approvals[item.action_type]}
            </dd>
          </div>
        </dl>
        <p className="text-xs text-muted-foreground">
          Caught {formatRelative(item.created_at)}
        </p>
      </div>

      {/* Equal visual weight on all three (founder decision + pack
          guardrail: no false hierarchy on the decline). A card with a known
          blocking conflict swaps the plain approve for the documented
          override path — approving without one would only be refused. */}
      <div className="mt-5 flex flex-col gap-2 pl-0 sm:flex-row sm:items-center sm:pl-[52px]">
        {blockingConflicts.length > 0 ? (
          <Button
            onClick={() => setOverrideOpen((v) => !v)}
            disabled={anyBusy}
            variant="outline"
            className="h-11 gap-2 transition-transform duration-(--duration-fast) active:scale-[0.98] sm:px-5"
          >
            <TriangleAlert className="size-4 text-status-warning-fg" aria-hidden />
            {item.action_type === "reschedule_appointment"
              ? STRINGS.conflicts.moveAnyway
              : STRINGS.conflicts.bookAnyway}
          </Button>
        ) : (
          <Button
            onClick={() => onDecision(item.id, "approve")}
            disabled={anyBusy}
            variant="outline"
            className="h-11 gap-2 transition-transform duration-(--duration-fast) active:scale-[0.98] sm:px-5"
          >
            {approveBusy ? (
              <Loader2 className="size-4 animate-spin" aria-hidden />
            ) : null}
            {A.cta[item.action_type]}
          </Button>
        )}
        <div className="grid grid-cols-2 gap-2 sm:contents">
          <Link
            href={`/approvals/${item.id}`}
            aria-disabled={anyBusy}
            className={cn(
              buttonVariants({ variant: "outline" }),
              "h-11 gap-2"
            )}
          >
            <Pencil className="size-4" aria-hidden />
            {hasProposalEditor(item.action_type) ? "Tweak it" : A.reviewDetails}
          </Link>
          <Button
            onClick={() => onDecision(item.id, "reject")}
            disabled={anyBusy}
            variant="outline"
            className="h-11 gap-2 transition-colors duration-(--duration-fast) hover:text-status-danger-fg"
          >
            {rejectBusy ? (
              <Loader2 className="size-4 animate-spin" aria-hidden />
            ) : null}
            Drop it
          </Button>
        </div>
      </div>

      {overrideOpen && blockingConflicts.length > 0 ? (
        <form
          className="mt-3 space-y-2 pl-0 sm:pl-[52px]"
          onSubmit={(e) => {
            e.preventDefault()
            const reason = overrideReason.trim()
            if (!reason) {
              toast.error(STRINGS.conflicts.overrideReasonRequired)
              return
            }
            onOverride(item.id, reason)
          }}
        >
          <label
            htmlFor={`override-reason-${item.id}`}
            className="block text-xs font-medium text-muted-foreground"
          >
            {STRINGS.conflicts.overrideReasonLabel}
          </label>
          <input
            id={`override-reason-${item.id}`}
            value={overrideReason}
            onChange={(e) => setOverrideReason(e.target.value)}
            placeholder={STRINGS.conflicts.overrideReasonPlaceholder}
            maxLength={300}
            className="w-full rounded-sm border border-border/60 bg-muted/20 px-3 py-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <div className="flex gap-2">
            <Button
              type="submit"
              disabled={anyBusy || overrideReason.trim().length === 0}
              variant="outline"
              className="h-9 gap-2"
            >
              {item.action_type === "reschedule_appointment"
                ? STRINGS.conflicts.moveAnyway
                : STRINGS.conflicts.bookAnyway}
            </Button>
            <Button
              type="button"
              variant="ghost"
              className="h-9"
              onClick={() => {
                setOverrideOpen(false)
                setOverrideReason("")
              }}
            >
              {STRINGS.conflicts.keepSlot}
            </Button>
          </div>
        </form>
      ) : null}
    </MotionCard>
  )
})

/** P0-004 conflict rendering — icon + text (never color alone). Blocking
 *  conflicts warn; advisory findings note; a failed check says "unverified"
 *  and NEVER pretends the slot is clear. No data → nothing rendered. */
function ConflictWarning({
  availability,
}: {
  availability: AvailabilitySummary
}) {
  if (availability.error) {
    return (
      <p className="flex items-start gap-2 rounded-md border border-status-warning/25 bg-status-warning-bg px-2.5 py-2 text-xs text-status-warning-fg">
        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span>{STRINGS.conflicts.unverified}</span>
      </p>
    )
  }
  const blocking = availability.conflicts.filter(
    (c) => c.severity === "blocking"
  )
  const advisory = availability.conflicts.filter(
    (c) => c.severity === "advisory"
  )
  if (blocking.length === 0 && advisory.length === 0) return null
  return (
    <div className="space-y-1.5">
      {blocking.length > 0 ? (
        <div className="rounded-md border border-status-warning/25 bg-status-warning-bg px-2.5 py-2 text-xs text-status-warning-fg">
          <p className="flex items-center gap-2 font-medium">
            <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
            {STRINGS.conflicts.warningTitle}
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {blocking.map((c) => (
              <li key={c.key}>{c.label}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {advisory.length > 0 ? (
        <div className="rounded-md border border-border/60 bg-muted/20 px-2.5 py-2 text-xs text-muted-foreground">
          <p className="font-medium">{STRINGS.conflicts.advisoryTitle}</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {advisory.map((c) => (
              <li key={c.key}>{c.label}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

function EmptyState() {
  return (
    <MotionCard
      interactive={false}
      className="overflow-hidden px-6 py-16 text-center"
    >
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.15, ease: "easeOut" }}
        className="space-y-2"
      >
        <p className="font-display text-2xl text-foreground">
          {STRINGS.pages.approvals.titleAllClear}.
        </p>
        <p className="mx-auto max-w-sm text-sm text-muted-foreground">
          {STRINGS.empty.approvalsEmpty}
        </p>
      </motion.div>
    </MotionCard>
  )
}

// --- per-action renderers ---------------------------------------------------

function ActionHeader({ item }: { item: PendingActionRow }) {
  if(isRecordAction(item.action_type))return <span>{ACTION_META[item.action_type].label}</span>
  switch (item.action_type) {
    case "create_quote": {
      const q = readQuoteProposal(item.payload)
      return <PersonHeader name={q.customerName} phone={q.phone} />
    }
    case "reschedule_appointment":
    case "cancel_appointment": {
      const c = readAppointmentChange(item.payload)
      return <PersonHeader name={c.customerName} phone={c.phone} />
    }
    case "add_note":
      return <NoteHeader proposal={item.payload as unknown as NoteProposal} />
    case "book_appointment":
      return (
        <BookingHeader
          proposal={item.payload as unknown as BookingProposal}
        />
      )
    case "send_sms":
      return <SmsHeader proposal={item.payload as unknown as SmsProposal} />
    case "send_email":
      return (
        <EmailHeader proposal={item.payload as unknown as EmailProposal} />
      )
    case "create_lead":
    default:
      return <LeadHeader proposal={item.payload as unknown as LeadProposal} />
  }
}

function ActionBody({ item, preview }: { item: PendingActionRow; preview: QuotePreview | null }) {
  if(isRecordAction(item.action_type))return <RecordProposalDetails type={item.action_type} payload={item.payload as Record<string,unknown>}/>
  switch (item.action_type) {
    case "create_quote":
      return <QuoteBody item={item} preview={preview} />
    case "reschedule_appointment":
    case "cancel_appointment":
      return <AppointmentChangeBody item={item} />
    case "add_note":
      return <NoteBody proposal={item.payload as unknown as NoteProposal} />
    case "book_appointment":
      return (
        <BookingBody proposal={item.payload as unknown as BookingProposal} />
      )
    case "send_sms":
      return <SmsBody proposal={item.payload as unknown as SmsProposal} />
    case "send_email":
      return <EmailBody proposal={item.payload as unknown as EmailProposal} />
    case "create_lead":
    default:
      return <LeadBody proposal={item.payload as unknown as LeadProposal} />
  }
}

function PersonHeader({ name, phone }: { name: string | null; phone: string | null }) {
  return (
    <span>
      {name || "Unknown customer"}
      {phone ? (
        <span className="ml-2 align-middle text-sm font-normal tabular-nums text-muted-foreground">
          {phone}
        </span>
      ) : null}
    </span>
  )
}

/** The services asked for, and what the menu would price them at today. */
function QuoteBody({ item, preview }: { item: PendingActionRow; preview: QuotePreview | null }) {
  const q = readQuoteProposal(item.payload)
  return (
    <>
      {preview && preview.lines.length > 0 ? (
        <ul className="space-y-0.5 text-sm">
          {preview.lines.map((line) => (
            <li key={line.name} className="flex flex-wrap items-baseline justify-between gap-x-3">
              <span className="font-medium text-foreground">{line.name}</span>
              <span className="font-data text-foreground">{formatPriceUsd(line.cents)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm font-medium text-foreground">
          {q.services.length ? q.services.join(", ") : "No services named"}
        </p>
      )}
      {q.vehicle ? <p className="text-sm text-muted-foreground">{q.vehicle}</p> : null}
      <p className="text-xs text-muted-foreground">
        {!preview
          ? A.quote.pricedOnApproval
          : preview.lines.length === 0
            ? A.quote.noneMatched
            : A.quote.priceToday(preview.size)}
      </p>
      {preview && preview.unmatched.length > 0 && preview.lines.length > 0 ? (
        <p className="text-xs text-status-warning-fg">{A.quote.unmatched(preview.unmatched.join(", "))}</p>
      ) : null}
      {q.notes ? <p className="text-sm text-muted-foreground">{q.notes}</p> : null}
    </>
  )
}

/** A requested move or cancellation: which booking, and the customer's own words. */
function AppointmentChangeBody({ item }: { item: PendingActionRow }) {
  const c = readAppointmentChange(item.payload)
  return (
    <>
      <p className="text-sm text-foreground/90">
        <span className="font-medium text-foreground">{c.service ?? "Booking"}</span>
        {c.currentAt ? ` — ${formatWhen(c.currentAt)}` : null}
      </p>
      {item.action_type === "reschedule_appointment" && (c.requestedAt || c.requestedText) ? (
        <p className="text-sm text-muted-foreground">
          {A.review.requestedTime}:{" "}
          {c.requestedAt ? formatWhen(c.requestedAt) : c.requestedText}
        </p>
      ) : null}
      {c.reason ? <p className="text-sm text-muted-foreground">{c.reason}</p> : null}
    </>
  )
}

function LeadHeader({ proposal }: { proposal: LeadProposal }) {
  return (
    <span>
      {proposal.customer_name || "Unknown caller"}
      {proposal.phone ? (
        <span className="ml-2 align-middle text-sm font-normal tabular-nums text-muted-foreground">
          {proposal.phone}
        </span>
      ) : null}
    </span>
  )
}

function LeadBody({ proposal }: { proposal: LeadProposal }) {
  return (
    <>
      {proposal.car_info ? (
        <p className="text-sm text-foreground/90">{proposal.car_info}</p>
      ) : null}
      {proposal.pin_notes ? (
        <p className="text-sm text-muted-foreground">{proposal.pin_notes}</p>
      ) : null}
    </>
  )
}

function NoteHeader({ proposal }: { proposal: NoteProposal }) {
  const subject =
    proposal.customer_name?.trim() ||
    proposal.phone?.trim() ||
    "General note"
  return (
    <span>
      {subject}
      <span className="ml-2 align-middle text-xs font-normal text-muted-foreground">
        from Whisper
      </span>
    </span>
  )
}

function NoteBody({ proposal }: { proposal: NoteProposal }) {
  return (
    <p className="whitespace-pre-line text-sm text-foreground/90">
      {proposal.content}
    </p>
  )
}

function BookingHeader({ proposal }: { proposal: BookingProposal }) {
  return (
    <span>
      {proposal.customer_name || "Unknown customer"}
      {proposal.phone ? (
        <span className="ml-2 align-middle text-sm font-normal tabular-nums text-muted-foreground">
          {proposal.phone}
        </span>
      ) : null}
    </span>
  )
}

function BookingBody({ proposal }: { proposal: BookingProposal }) {
  return (
    <>
      <p className="text-sm text-foreground/90">
        <span className="font-medium text-foreground">
          {proposal.service ?? "Service TBD"}
        </span>{" "}
        — {formatBookingWhen(proposal.iso_start_time, proposal.duration_minutes)}
      </p>
      {proposal.car_info ? (
        <p className="text-sm text-muted-foreground">{proposal.car_info}</p>
      ) : null}
      {proposal.pin_notes ? (
        <p className="text-sm text-muted-foreground">{proposal.pin_notes}</p>
      ) : null}
    </>
  )
}

function SmsHeader({ proposal }: { proposal: SmsProposal }) {
  const target =
    proposal.customer_name?.trim() || proposal.to_phone || "Unknown"
  return (
    <span>
      To {target}
      {proposal.reason ? (
        <span className="ml-2 align-middle text-xs font-normal text-muted-foreground">
          {proposal.reason}
        </span>
      ) : null}
    </span>
  )
}

/** Cross-model verifier objection (sharpening brief P1) — the draft was
 *  staged anyway, flagged so the approver knows what smells off. */
function VerifierFlag({ proposal }: { proposal: Record<string, unknown> }) {
  const verifier = proposal.verifier as
    | { flagged?: boolean; objections?: string[] }
    | undefined
  if (!verifier?.flagged) return null
  return (
    <p className="mt-1.5 rounded-md border border-status-warning/25 bg-status-warning-bg px-2 py-1.5 text-xs text-status-warning-fg">
      ⚠ Our reviewer flagged this draft:{" "}
      {(verifier.objections ?? []).join(" ") || "double-check before sending."}
    </p>
  )
}

function SmsBody({ proposal }: { proposal: SmsProposal }) {
  return (
    <>
      <MessagePreview body={proposal.body} />
      <VerifierFlag proposal={proposal as unknown as Record<string, unknown>} />
    </>
  )
}

function EmailHeader({ proposal }: { proposal: EmailProposal }) {
  const target =
    proposal.customer_name?.trim() || proposal.to_email || "Unknown"
  return (
    <span>
      To {target}
      <span className="ml-2 align-middle truncate text-xs font-normal text-muted-foreground">
        {proposal.subject || "(no subject)"}
      </span>
    </span>
  )
}

function EmailBody({ proposal }: { proposal: EmailProposal }) {
  const preview =
    proposal.body.length > 240
      ? `${proposal.body.slice(0, 240).trim()}…`
      : proposal.body
  return (
    <>
      <MessagePreview body={preview} />
      <VerifierFlag proposal={proposal as unknown as Record<string, unknown>} />
    </>
  )
}

function MessagePreview({ body }: { body: string }) {
  return (
    <p className="relative whitespace-pre-line break-words rounded-lg border border-border/60 bg-muted/20 px-3.5 py-2.5 text-sm text-foreground/90">
      {body}
    </p>
  )
}

// Re-export SectionHeader so its import isn't unused if a parent wants
// to slot one above this list. (Kept inline-importable for the page.)
export { SectionHeader }
