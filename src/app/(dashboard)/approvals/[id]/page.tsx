import {DeliveryReconciliationHistory} from "@/components/gradia/delivery-reconciliation-history"
import {readMessageDeliveryReview} from "@/lib/message-delivery-review"
import {MessageDeliveryReviewPanel} from "@/components/gradia/message-delivery-review"
import {WhisperReplyEvidence} from "@/components/gradia/whisper-reply-evidence"
import { isRecordAction } from "@/lib/control-center/record-command"
import { RecordProposalReview } from "@/components/gradia/record-proposal-review"
import Link from "next/link"
import { notFound } from "next/navigation"
import { ArrowLeft } from "lucide-react"

import { CallerIdentityNote } from "@/components/gradia/caller-identity-note"
import { DecidedRecord } from "@/components/gradia/decided-record"
import { PendingProposalEditor } from "@/components/gradia/pending-proposal-editor"
import { ProposalContext, ProposalFacts } from "@/components/gradia/proposal-details"
import { ProposalReview } from "@/components/gradia/proposal-review"
import { SectionHeader } from "@/components/gradia/section-header"
import { SmsQuickReply } from "@/components/gradia/sms-quick-reply"
import { normalizePhone } from "@/lib/customers"
import { connectionStatus } from "@/lib/data/connections"
import { readDecisionOutcome } from "@/lib/data/decision-result"
import {
  findProposalCustomer,
  listDecisionReasons,
  previewQuoteProposals,
  readShopZone,
} from "@/lib/data/proposal-context"
import { hasProposalEditor } from "@/lib/proposal-view"
import { requireShop } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import type { LeadStatus, PendingActionRow, ShopRow } from "@/lib/types/database"

const A = STRINGS.pages.approvals

export const dynamic = "force-dynamic"

type LeadPayload = {
  customer_name?: string
  phone?: string
  car_info?: string | null
  pin_notes?: string | null
  status?: LeadStatus
  source?: string
}

type NotePayload = {
  content?: string
  customer_name?: string | null
  phone?: string | null
  source?: string
}

type BookingPayload = {
  customer_name?: string
  phone?: string
  car_info?: string | null
  service?: string | null
  iso_start_time?: string
  duration_minutes?: number
  timezone?: string | null
  pin_notes?: string | null
  source?: string
}

type SmsPayload = {
  to_phone?: string
  body?: string
  customer_name?: string | null
  reason?: string | null
  source?: string
}

type EmailPayload = {
  to_email?: string
  subject?: string
  body?: string
  customer_name?: string | null
  reason?: string | null
  source?: string
}

export default async function PendingProposalPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{reviewOffset?: string | string[]}>
}) {
  const { id } = await params
  const shop = await requireShop()
  const supabase = await createClient()

  const { data, error } = await supabase
    .from("pending_actions")
    .select("*")
    .eq("id", id)
    .eq("shop_id", shop.id)
    .maybeSingle()

  if (error) {
    throw new Error(error.message)
  }
  if (!data) {
    notFound()
  }

  const pending = data as PendingActionRow

  const isMessage=pending.action_type === "send_sms" || pending.action_type === "send_email"
  if(isMessage){
    const review=await readMessageDeliveryReview(supabase,shop.id,pending.id)
    if(review.state!=="unspent")return <div className="mx-auto w-full max-w-3xl space-y-6"><BackLink/><MessageDeliveryReviewPanel review={review}/>{review.state!=="unavailable" && <DeliveryReconciliationHistory db={supabase} shopId={shop.id} actionId={pending.id} page={(await searchParams).reviewOffset}/>}</div>
    if(pending.status==="approved"&&!pending.result_id)return <div className="mx-auto w-full max-w-3xl space-y-6"><BackLink/><h1>Execution unconfirmed</h1><p role="alert">Approval is not proof of delivery. Review execution and provider evidence before taking any further action; do not resend automatically.</p></div>
  }

  if (pending.status === "approved" || pending.status === "rejected") {
    // The decision record: what was decided and the record it produced. An
    // approval without a recorded result is said to be unconfirmed.
    const outcome = await readDecisionOutcome(pending)
    return (
      <div className="mx-auto w-full max-w-3xl space-y-6">
        <BackLink />
        <h1 className="sr-only">{A.decided.eyebrow}</h1>
        <DecidedRecord kindLabel={A.review.kind[pending.action_type]} outcome={outcome} />
      </div>
    )
  }

  if(isRecordAction(pending.action_type))return <div className="mx-auto w-full max-w-3xl space-y-6"><BackLink/><h1 className="font-display text-2xl">Review record change</h1><RecordProposalReview id={pending.id} type={pending.action_type} payload={pending.payload as Record<string,unknown>}/></div>

  // Why it was staged (decision log only) and who it is about (one exact match only).
  const [reasons, customer] = await Promise.all([
    listDecisionReasons([pending.id]),
    findProposalCustomer(pending.payload as Record<string, unknown>),
  ])
  const header = (
    <header className="space-y-3">
      <BackLink />
      <SectionHeader
        level={1}
        eyebrow={A.review.eyebrow}
        title={A.review.kind[pending.action_type]}
        subhead={STRINGS.help.approvals[pending.action_type]}
      />
    </header>
  )
  const context = (
    <ProposalContext type={pending.action_type} why={reasons?.[pending.id] ?? null} customer={customer} />
  )

  // A draft quote, a move or a cancellation has no editor: it is reviewed exactly as shown.
  if (!hasProposalEditor(pending.action_type)) {
    const [previews, zone] = await Promise.all([previewQuoteProposals([pending]), readShopZone()])
    return (
      <div className="mx-auto w-full max-w-3xl space-y-6">
        {header}
        <CallerIdentityNote payload={pending.payload as Record<string, unknown>} />
        <ProposalReview id={pending.id} actionType={pending.action_type}>
          <ProposalFacts item={pending} preview={previews[pending.id] ?? null} zone={zone} />
        </ProposalReview>
        {context}
      </div>
    )
  }

  const editorProps = buildEditorProps(pending)
  const quickReplyTarget = await resolveQuickReplyTarget(
    supabase,
    shop.id,
    pending
  )

  return (
    <div className="mx-auto w-full max-w-3xl space-y-8">
      {header}

      {isMessage?<WhisperReplyEvidence db={supabase} shopId={shop.id} actionId={pending.id}/>:null}
      {context}
      <CallerIdentityNote payload={pending.payload as Record<string, unknown>} />
      <PendingProposalEditor {...editorProps} />
      {quickReplyTarget ? (
        <SmsQuickReply
          toPhone={quickReplyTarget.toPhone}
          customerName={quickReplyTarget.customerName}
        />
      ) : null}
    </div>
  )
}

function BackLink() {
  return (
    <Link
      href="/approvals"
      className="group inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
    >
      <ArrowLeft
        className="size-3.5 transition-transform duration-200 group-hover:-translate-x-0.5"
        aria-hidden
      />
      {A.decided.backToQueue}
    </Link>
  )
}

async function resolveQuickReplyTarget(
  supabase: Awaited<ReturnType<typeof createClient>>,
  shopId: string,
  pending: PendingActionRow
): Promise<{ toPhone: string; customerName: string | null } | null> {
  // Only surface Quick Reply for lead/booking pendings that arrived via
  // SMS — outbound HITL (`send_sms` itself) has its own editor surface,
  // and notes aren't SMS-bound.
  if (pending.action_type === "send_sms" || pending.action_type === "add_note") {
    return null
  }
  const payload = pending.payload as Record<string, unknown>
  const source = typeof payload.source === "string" ? payload.source : ""
  if (source !== "sms") return null

  const phoneCandidate =
    typeof payload.phone === "string"
      ? payload.phone
      : typeof payload.from_phone === "string"
        ? payload.from_phone
        : ""
  const normalized = normalizePhone(phoneCandidate)
  if (!normalized) return null

  const customerName =
    typeof payload.customer_name === "string" && payload.customer_name.trim()
      ? payload.customer_name
      : null

  // Confirm the shop is wired up for outbound SMS — otherwise no point
  // showing the form.
  const { data: shopRow } = await supabase
    .from("shops")
    .select("twilio_phone_number")
    .eq("id", shopId)
    .single()
  const shop = shopRow as Pick<ShopRow, "twilio_phone_number"> | null
  // One connection truth (UX-001): same predicate as Home/Settings.
  if (!connectionStatus(shop).sms.connected) return null

  return { toPhone: normalized, customerName }
}

function buildEditorProps(
  pending: PendingActionRow
): React.ComponentProps<typeof PendingProposalEditor> {
  const status =
    pending.status === "edit_requested" ? "edit_requested" : "pending"

  if (pending.action_type === "create_lead") {
    const p = pending.payload as LeadPayload
    return {
      pendingId: pending.id,
      source: typeof p.source === "string" ? p.source : null,
      submittedAt: pending.created_at,
      status,
      initial: {
        type: "create_lead",
        customer_name: p.customer_name ?? "",
        phone: p.phone ?? "",
        car_info: p.car_info ?? null,
        pin_notes: p.pin_notes ?? null,
        status: (p.status ?? "new") as LeadStatus,
      },
    }
  }

  if (pending.action_type === "book_appointment") {
    const p = pending.payload as BookingPayload
    return {
      pendingId: pending.id,
      source: typeof p.source === "string" ? p.source : null,
      submittedAt: pending.created_at,
      status,
      initial: {
        type: "book_appointment",
        customer_name: p.customer_name ?? "",
        phone: p.phone ?? "",
        car_info: p.car_info ?? null,
        service: p.service ?? null,
        iso_start_time: p.iso_start_time ?? "",
        duration_minutes:
          typeof p.duration_minutes === "number" ? p.duration_minutes : 90,
        timezone: p.timezone ?? null,
        pin_notes: p.pin_notes ?? null,
      },
    }
  }

  if (pending.action_type === "send_sms") {
    const p = pending.payload as SmsPayload
    return {
      pendingId: pending.id,
      source: typeof p.source === "string" ? p.source : null,
      submittedAt: pending.created_at,
      status,
      initial: {
        type: "send_sms",
        to_phone: p.to_phone ?? "",
        body: p.body ?? "",
        customer_name: p.customer_name ?? null,
        reason: p.reason ?? null,
      },
    }
  }

  if (pending.action_type === "send_email") {
    const p = pending.payload as EmailPayload
    return {
      pendingId: pending.id,
      source: typeof p.source === "string" ? p.source : null,
      submittedAt: pending.created_at,
      status,
      initial: {
        type: "send_email",
        to_email: p.to_email ?? "",
        subject: p.subject ?? "",
        body: p.body ?? "",
        customer_name: p.customer_name ?? null,
        reason: p.reason ?? null,
      },
    }
  }

  const p = pending.payload as NotePayload
  return {
    pendingId: pending.id,
    source: typeof p.source === "string" ? p.source : null,
    submittedAt: pending.created_at,
    status,
    initial: {
      type: "add_note",
      content: p.content ?? "",
      customer_name: p.customer_name ?? null,
      phone: p.phone ?? null,
    },
  }
}
