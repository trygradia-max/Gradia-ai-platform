"use server"

import { servicePayload, serviceActionIsUnspent } from "@/lib/service-purpose"
import { revalidatePath } from "next/cache"
import { z } from "zod"

import {
  recordApprovalResolution,
  type ApprovalResolution,
} from "@/lib/trust"

import { executeApproval, executeRejection } from "@/lib/approvals"
import {
  stagingAvailability,
  type AvailabilitySummary,
  type ConflictOverride,
} from "@/lib/availability"
import { requireShop, requireUser } from "@/lib/shop"
import { createClient } from "@/lib/supabase/server"
import type { LeadStatus, PendingActionRow } from "@/lib/types/database"

export type DashboardDecisionResult =
  | { ok: true; alreadyDecided: boolean; calendarUnconfirmed?: boolean }
  | { ok: false; error: string }

export async function approveFromDashboard(
  pendingId: string,
  resolution: ApprovalResolution = "approved_unedited"
): Promise<DashboardDecisionResult> {
  const user = await requireUser()
  // P0-011 (C-2): the claim is tenant-bound — the session-resolved shop is
  // the authorized tenant (RLS already limits the session client; the
  // explicit id makes the binding mechanism, not policy).
  const shop = await requireShop()
  const supabase = await createClient()
  const result = await executeApproval(supabase, pendingId, shop.id, {
    userId: user.id,
  })

  if (!result.ok) {
    return { ok: false, error: result.error }
  }

  // Earned-autonomy signal: approved unedited vs after an edit.
  void recordApprovalResolution(supabase, pendingId, resolution)

  revalidatePath("/dashboard")
  revalidatePath("/customers")
  revalidatePath("/approvals")
  return {
    ok: true,
    alreadyDecided: result.status === "already_decided",
    ...("calendarUnconfirmed" in result && result.calendarUnconfirmed ? { calendarUnconfirmed: true } : {}),
  }
}

/**
 * P0-004 / D-016 — "Book it anyway". Records a ConflictOverride on the
 * payload (actor + timestamp stamped server-side, reason required, conflict
 * keys from a FRESH availability check) and then runs the normal approval
 * engine. The executor re-validates: if the schedule changed and new
 * conflicts appeared that this override doesn't cover, execution refuses
 * and the card returns to pending with refreshed conflict info.
 */
export async function approveWithConflictOverride(
  pendingId: string,
  reason: string
): Promise<DashboardDecisionResult> {
  const trimmed = reason.trim()
  if (!trimmed) {
    return { ok: false, error: "Give a short reason — it's recorded with the override." }
  }
  const user = await requireUser()
  const shop = await requireShop()
  const supabase = await createClient()

  const { data, error } = await supabase
    .from("pending_actions")
    .select("*")
    .eq("id", pendingId)
    .eq("shop_id", shop.id)
    .maybeSingle()
  if (error) return { ok: false, error: error.message }
  const pending = data as PendingActionRow | null
  if (!pending) return { ok: false, error: "Couldn't find that pending action." }
  if (
    pending.action_type !== "book_appointment" &&
    pending.action_type !== "reschedule_appointment"
  ) {
    return { ok: false, error: "Only calendar actions can be conflict-overridden." }
  }
  if (pending.status !== "pending" && pending.status !== "edit_requested") {
    return { ok: true, alreadyDecided: true }
  }

  // Fresh conflict keys — the override records what the owner saw NOW, not
  // whatever was on the card when it was staged.
  const payload = pending.payload as Record<string, unknown>
  const isoStart =
    pending.action_type === "book_appointment"
      ? (payload.iso_start_time as string | undefined)
      : ((payload.iso_new_start_time as string | undefined) ?? undefined)
  const startMs = isoStart ? Date.parse(isoStart) : Number.NaN
  if (Number.isNaN(startMs)) {
    return { ok: false, error: "This card has no exact time — edit one in before overriding." }
  }
  const durationMinutes =
    typeof payload.duration_minutes === "number" && payload.duration_minutes > 0
      ? payload.duration_minutes
      : 90
  const fresh = await stagingAvailability(supabase, shop.id, {
    start: new Date(startMs),
    end: new Date(startMs + durationMinutes * 60_000),
    excludeAppointmentId:
      pending.action_type === "reschedule_appointment"
        ? ((payload.appointment_id as string | null) ?? null)
        : null,
    path: "override:approvals",
  })
  // Internal check failure → no override is offered (founder policy): an
  // override covers conflicts the owner SAW, and a failed check saw nothing.
  // The executor would refuse anyway; refusing here keeps the card pending
  // without recording a conflict_override that covers an empty list.
  if (fresh.failure) {
    return {
      ok: false,
      error:
        "Couldn't verify the schedule just now, so overriding isn't available — nothing was booked. Try again in a moment.",
    }
  }
  const summary: AvailabilitySummary | null = fresh.summary
  const override: ConflictOverride = {
    by: user.id,
    at: new Date().toISOString(),
    reason: trimmed,
    conflicts: summary
      ? summary.conflicts
          .filter((c) => c.severity === "blocking")
          .map((c) => c.key)
      : [],
  }

  const { error: writeErr } = await supabase
    .from("pending_actions")
    .update({
      payload: {
        ...payload,
        ...(summary ? { availability: summary } : {}),
        conflict_override: override,
      },
    })
    .eq("id", pendingId)
    .eq("shop_id", shop.id)
    .in("status", ["pending", "edit_requested"])
  if (writeErr) return { ok: false, error: writeErr.message }

  return approveFromDashboard(pendingId, "approved_unedited")
}

export async function rejectFromDashboard(
  pendingId: string
): Promise<DashboardDecisionResult> {
  const user = await requireUser()
  const shop = await requireShop()
  const supabase = await createClient()
  const result = await executeRejection(supabase, pendingId, shop.id, {
    userId: user.id,
  })

  if (!result.ok) {
    return { ok: false, error: result.error }
  }

  void recordApprovalResolution(supabase, pendingId, "rejected")

  revalidatePath("/approvals")
  return { ok: true, alreadyDecided: result.status === "already_decided" }
}

/**
 * Undo for "Drop it" (L3 — every reversible mutation gets an undo).
 * A rejection has no side effects, so restoring it just re-stages the
 * HITL card: status back to pending, decision fields cleared. Only a
 * currently-rejected row owned by the caller's shop qualifies — approve
 * is never undoable (it executed a real send).
 */
export async function undoRejectFromDashboard(
  pendingId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const shop = await requireShop()
  const supabase = await createClient()

  const { data, error } = await supabase
    .from("pending_actions")
    .update({
      status: "pending",
      decided_at: null,
      decided_by_slack: null,
      decided_by_user: null,
      resolution: null,
    })
    .eq("id", pendingId)
    .eq("shop_id", shop.id)
    .eq("status", "rejected")
    .select("id")
    .maybeSingle()

  if (error) {
    return { ok: false, error: error.message }
  }
  if (!data) {
    return { ok: false, error: "That one can't be restored." }
  }

  revalidatePath("/approvals")
  return { ok: true }
}

// ---------- Edit / save-and-approve ----------

const leadPatchSchema = z.object({
  type: z.literal("create_lead"),
  customer_name: z.string().trim().min(1, "Customer name is required").max(200),
  phone: z.string().trim().max(60),
  car_info: z.string().trim().max(200).nullable(),
  pin_notes: z.string().trim().max(2000).nullable(),
  status: z.enum(["new", "quoted", "booked"]) satisfies z.ZodType<LeadStatus>,
})

const notePatchSchema = z.object({
  type: z.literal("add_note"),
  content: z.string().trim().min(1, "Note can't be empty").max(4000),
  customer_name: z.string().trim().max(200).nullable(),
  phone: z.string().trim().max(60).nullable(),
})

const bookingPatchSchema = z.object({
  type: z.literal("book_appointment"),
  customer_name: z.string().trim().min(1, "Customer name is required").max(200),
  phone: z.string().trim().max(60),
  car_info: z.string().trim().max(200).nullable(),
  service: z.string().trim().max(200).nullable(),
  iso_start_time: z
    .string()
    .trim()
    .refine(
      (v) => !Number.isNaN(new Date(v).getTime()),
      "Pick a valid date and time."
    ),
  duration_minutes: z.number().int().positive().max(24 * 60),
  timezone: z.string().trim().max(80).nullable(),
  pin_notes: z.string().trim().max(2000).nullable(),
})

const smsPatchSchema = z.object({
  type: z.literal("send_sms"),
  to_phone: z
    .string()
    .trim()
    .refine(
      (v) => /^\+\d{8,15}$/.test(v),
      "Recipient must be in E.164 format."
    ),
  body: z.string().trim().min(1, "Message can't be empty.").max(1600),
  customer_name: z.string().trim().max(200).nullable(),
  reason: z.string().trim().max(200).nullable(),
})

const emailPatchSchema = z.object({
  type: z.literal("send_email"),
  to_email: z.string().trim().email("Recipient must be a valid email."),
  subject: z.string().trim().min(1, "Subject can't be empty.").max(200),
  body: z.string().trim().min(1, "Body can't be empty.").max(8_000),
  customer_name: z.string().trim().max(200).nullable(),
  reason: z.string().trim().max(200).nullable(),
})

const patchSchema = z.discriminatedUnion("type", [
  leadPatchSchema,
  notePatchSchema,
  bookingPatchSchema,
  smsPatchSchema,
  emailPatchSchema,
])

export type ProposalPatch = z.infer<typeof patchSchema>

export type UpdateProposalResult =
  | { ok: true; alreadyDecided: false; pending: PendingActionRow }
  | { ok: true; alreadyDecided: true }
  | { ok: false; error: string }

/**
 * Merges the editor's patch onto the existing payload (preserving
 * source-specific extras like vapi_call_id / aurinko_message_id /
 * transcript) and writes it back. The action stays in pending /
 * edit_requested status — approval is a separate step so the editor
 * can offer "Save" and "Save & approve" independently.
 */
export async function updatePendingProposal(
  pendingId: string,
  patch: ProposalPatch
): Promise<UpdateProposalResult> {
  const parsed = patchSchema.safeParse(patch)
  if (!parsed.success) {
    return {
      ok: false,
      error:
        parsed.error.issues[0]?.message ??
        "Please check the form and try again.",
    }
  }

  await requireUser()
  const shop = await requireShop()
  const supabase = await createClient()

  const { data: existing, error: fetchErr } = await supabase
    .from("pending_actions")
    .select("*")
    .eq("id", pendingId)
    .eq("shop_id", shop.id)
    .maybeSingle()

  if (fetchErr) {
    return { ok: false, error: fetchErr.message }
  }
  if (!existing) {
    return { ok: false, error: "Couldn't find that pending action." }
  }
  const current = existing as PendingActionRow
  if (current.action_type !== parsed.data.type) {
    return { ok: false, error: "Edit type doesn't match the pending action." }
  }
  if (current.status !== "pending" && current.status !== "edit_requested") {
    return { ok: true, alreadyDecided: true }
  }

  if (["send_sms","send_email"].includes(current.action_type) && !await serviceActionIsUnspent(supabase,shop.id,pendingId)) {
    return {ok:false,error:"Held for review — execution is already claimed or could not be verified. Reconcile delivery; do not edit or resend."}
  }

  const mergedPayload =
    parsed.data.type === "create_lead"
      ? {
          ...current.payload,
          customer_name: parsed.data.customer_name,
          phone: parsed.data.phone,
          car_info: parsed.data.car_info,
          pin_notes: parsed.data.pin_notes,
          status: parsed.data.status,
        }
      : parsed.data.type === "book_appointment"
        ? {
            ...current.payload,
            customer_name: parsed.data.customer_name,
            phone: parsed.data.phone,
            car_info: parsed.data.car_info,
            service: parsed.data.service,
            iso_start_time: new Date(parsed.data.iso_start_time).toISOString(),
            duration_minutes: parsed.data.duration_minutes,
            timezone: parsed.data.timezone,
            pin_notes: parsed.data.pin_notes,
          }
        : parsed.data.type === "send_sms"
          ? {
              ...current.payload,
              to_phone: parsed.data.to_phone,
              body: parsed.data.body,
              customer_name: parsed.data.customer_name,
              reason: parsed.data.reason,
            }
          : parsed.data.type === "send_email"
            ? {
                ...current.payload,
                to_email: parsed.data.to_email,
                subject: parsed.data.subject,
                body: parsed.data.body,
                customer_name: parsed.data.customer_name,
                reason: parsed.data.reason,
              }
            : {
                ...current.payload,
                content: parsed.data.content,
                customer_name: parsed.data.customer_name,
                phone: parsed.data.phone,
              }

  // P0-004: an edited booking time invalidates the staged conflict snapshot
  // and any override recorded against the OLD conflicts — drop both rather
  // than show stale warnings. The executor re-checks at approve time.
  if (parsed.data.type === "book_appointment") {
    delete (mergedPayload as Record<string, unknown>).availability
    delete (mergedPayload as Record<string, unknown>).conflict_override
    // The owner reviewed and saved this length: their decision, not a model's.
    ;(mergedPayload as Record<string, unknown>).duration_source = "owner"
  }

  const { data: updated, error: updateErr } = await supabase
    .from("pending_actions")
    .update({ payload: mergedPayload })
    .eq("id", pendingId)
    .eq("shop_id", shop.id)
    .in("status", ["pending", "edit_requested"])
    .eq("payload", JSON.stringify(current.payload))
    .select("*")
    .single()

  if (updateErr || !updated) {
    return { ok: false, error: updateErr?.message ?? "Couldn't save changes." }
  }

  revalidatePath("/approvals")
  revalidatePath(`/approvals/${pendingId}`)
  return { ok: true, alreadyDecided: false, pending: updated as PendingActionRow }
}

export type ApproveWithEditsResult =
  | { ok: true; alreadyDecided: boolean; calendarUnconfirmed?: boolean }
  | { ok: false; error: string }

/**
 * Persists the edited payload, then runs the standard approval engine.
 * Atomically: the engine's claim still gates against concurrent decisions
 * elsewhere (/approvals).
 */
export async function approveWithEdits(
  pendingId: string,
  patch: ProposalPatch
): Promise<ApproveWithEditsResult> {
  const updateResult = await updatePendingProposal(pendingId, patch)
  if (!updateResult.ok) {
    return { ok: false, error: updateResult.error }
  }
  if (updateResult.alreadyDecided) {
    return { ok: true, alreadyDecided: true }
  }

  return approveFromDashboard(pendingId, "approved_edited")
}

/** Explicit review changes purpose only; sending still goes through all consent gates. */
export async function reviewCommunicationPurpose(pendingId:string, purpose:"marketing"|"reply"):Promise<DashboardDecisionResult> {
  if(!z.string().uuid().safeParse(pendingId).success || !["marketing","reply"].includes(purpose)) return {ok:false,error:"Invalid purpose review."}
  const user=await requireUser(),shop=await requireShop(),db=await createClient()
  const {data,error}=await db.from("pending_actions").select("*").eq("shop_id",shop.id).eq("id",pendingId).in("status",["pending","edit_requested"]).maybeSingle()
  if(error||!data||data.shop_id!==shop.id||data.id!==pendingId||!["send_sms","send_email"].includes(data.action_type)) return {ok:false,error:"Pending customer message could not be verified."}
  if (!await serviceActionIsUnspent(db,shop.id,pendingId)) return {ok:false,error:"Held for review — execution is already claimed or could not be verified. Reconcile delivery; do not resend."}
  const original=data.payload as Record<string,unknown>
  let reviewed:Record<string,unknown>={...original,category:"marketing",service_proof:null}
  if(purpose==="reply") {
    // Do not pass caller-editable quote/appointment IDs to the service issuer.
    const reply=await servicePayload(db,shop.id,{to_phone:original.to_phone,to_email:original.to_email,body:original.body,subject:original.subject,customer_id:original.customer_id,source:"verified_reply"},pendingId)
    if(!reply.service_proof) return {ok:false,error:"Held for review — no verified inbound conversation or inquiry for this recipient within 48 hours."}
    reviewed={...reviewed,...reply,source:original.source,category:"transactional"}
  }
  reviewed.purpose_review={by:user.id,at:new Date().toISOString(),purpose}
  const result=await db.from("pending_actions").update({payload:reviewed}).eq("shop_id",shop.id).eq("id",pendingId).in("status",["pending","edit_requested"]).eq("payload",JSON.stringify(original)).select("id").maybeSingle()
  if(result.error||!result.data) return {ok:false,error:"Message changed during review. Refresh and review again."}
  revalidatePath(`/approvals/${pendingId}`)
  return {ok:true,alreadyDecided:false}
}
