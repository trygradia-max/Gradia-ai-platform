import { CircleAlert, CircleCheck, CircleDashed } from "lucide-react"
import Link from "next/link"

import { ErrorState } from "@/components/gradia/error-state"
import { IntakeFileLeadForm, type IntakeLeadChoice } from "@/components/gradia/intake-file-lead-form"
import { ReviewCard } from "@/components/gradia/review-card"
import { buttonVariants } from "@/components/ui/button"
import { StatusPill } from "@/components/ui/status-pill"
import { leadStage, leadStageLabel, type IntakePipelineResult } from "@/lib/intake-pipeline"
import { STRINGS } from "@/lib/strings"
import { cn } from "@/lib/utils"

const P = STRINGS.pages.inquiry.pipeline

const primary = cn(buttonVariants(), "min-h-11")
const quiet =
  "inline-flex min-h-11 items-center text-sm text-accent-text underline-offset-4 hover:underline"
const icon = "size-3.5"

/**
 * Where this inquiry stands between intake and the board, and the one thing to do
 * next. A failed read says so; it is never shown as "not in your pipeline".
 */
export function IntakePipeline({
  result,
  shopId,
  commandId,
  isOwner,
}: {
  result: IntakePipelineResult
  shopId: string
  commandId: string
  isOwner: boolean
}) {
  if (!result.ok) return <ErrorState compact title={P.unread} />
  const { data } = result
  const intake = `/intake?shop=${encodeURIComponent(shopId)}`

  if (data.lead && data.customer_id) {
    const { lead, customer_id } = data
    const open = !["booked", "lost"].includes(leadStage(lead))
    return (
      <ReviewCard
        eyebrow={P.eyebrow}
        title={P.filedTitle}
        status={
          <StatusPill tone="good" icon={<CircleCheck className={icon} aria-hidden />}>
            {leadStageLabel(lead)}
          </StatusPill>
        }
        evidence={<p>{data.state === "identity_review" ? P.filedReopened : P.filedBody}</p>}
        actions={
          isOwner ? (
            <>
              {data.state === "identity_review" ? (
                <Link className={primary} href={intake}>
                  {P.openIntake}
                </Link>
              ) : lead.has_quote ? (
                <Link className={primary} href="/customers?tab=quotes">
                  {P.openQuotes}
                </Link>
              ) : open ? (
                <Link className={primary} href={`/customers/quotes/new?customer=${customer_id}&lead=${lead.id}`}>
                  {P.startQuote}
                </Link>
              ) : null}
              <Link className={quiet} href={`/customers/${customer_id}`}>
                {STRINGS.pages.customers.openRecord}
              </Link>
              <Link className={quiet} href="/customers">
                {P.openPipeline}
              </Link>
            </>
          ) : undefined
        }
      />
    )
  }

  if (data.state !== "identity_linked" || !data.customer_id) {
    return (
      <ReviewCard
        eyebrow={P.eyebrow}
        title={P.unlinkedTitle}
        status={
          <StatusPill tone="warn" icon={<CircleDashed className={icon} aria-hidden />}>
            {P.unlinkedStatus}
          </StatusPill>
        }
        evidence={<p>{P.unlinkedBody}</p>}
        actions={
          <Link className={isOwner ? primary : quiet} href={intake}>
            {P.openIntake}
          </Link>
        }
      />
    )
  }

  const approval = data.text_approval
  const waiting = isOwner && approval?.status === "waiting"
  // This text's own approved lead, when it belongs to the customer linked here.
  const own =
    approval?.status === "approved" && approval.customer_id === data.customer_id ? approval.lead_id : null
  const choices: IntakeLeadChoice[] = data.open_leads.map((lead) => ({
    id: lead.id,
    title: P.chooseOpen(lead.car_info),
    hint: P.chooseOpenHint(leadStageLabel(lead), lead.has_quote),
  }))
  const canFile = isOwner && data.can_file && !waiting

  return (
    <ReviewCard
      eyebrow={P.eyebrow}
      title={waiting ? P.waitingTitle : P.notFiledTitle}
      status={
        <StatusPill tone="warn" icon={<CircleAlert className={icon} aria-hidden />}>
          {P.notFiledStatus}
        </StatusPill>
      }
      evidence={
        <>
          <p>{waiting ? P.waitingBody : own && canFile ? P.own : P.notFiledBody}</p>
          {!isOwner ? <p>{P.ownerOnly}</p> : !waiting && !data.can_file ? <p>{P.testOnly}</p> : null}
          {canFile && approval?.status === "unconfirmed" ? <p>{P.unconfirmed}</p> : null}
          {canFile && approval?.status === "approved" && !own ? (
            <p>
              {P.elsewhere}{" "}
              {approval.customer_id ? (
                <Link className={quiet} href={`/customers/${approval.customer_id}`}>
                  {P.elsewhereAction}
                </Link>
              ) : null}
            </p>
          ) : null}
        </>
      }
      actions={
        waiting ? (
          <Link className={primary} href={`/approvals/${approval.action_id}`}>
            {P.waitingAction}
          </Link>
        ) : undefined
      }
    >
      {canFile ? (
        <IntakeFileLeadForm
          key={commandId}
          shopId={shopId}
          workflowId={data.workflow_id}
          revision={data.revision}
          commandId={commandId}
          customerId={data.customer_id}
          choices={choices}
          ownLeadId={own}
        />
      ) : null}
    </ReviewCard>
  )
}
