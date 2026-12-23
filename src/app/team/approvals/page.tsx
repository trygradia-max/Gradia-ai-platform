import Link from "next/link"
import { EmptyState } from "@/components/gradia/empty-state"
import { ErrorState } from "@/components/gradia/error-state"
import { Pagination } from "@/components/gradia/pagination"
import { ReviewCard } from "@/components/gradia/review-card"
import { SectionHeader } from "@/components/gradia/section-header"
import { TeamChrome } from "@/components/gradia/team-chrome"
import { StatusPill } from "@/components/ui/status-pill"
import { delegatedApprovalsSchema, menuEstimate, type DelegatedApproval } from "@/lib/delegated-approvals"
import { formatPriceUsd } from "@/lib/service-pricing"
import { requireUser } from "@/lib/shop"
import { formatDateTime, resolveTimeZone } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import { canOpenTeamApprovals, type TeamWorkspace } from "@/lib/team-permissions"
import { DelegatedApproveButton } from "./approve-button"

export const dynamic = "force-dynamic"
const T = STRINGS.pages.teamApprovals

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <p>
      <span className="text-muted-foreground">{label}: </span>
      <span className="text-foreground">{children}</span>
    </p>
  )
}

function Evidence({ item, zone, menu }: { item: DelegatedApproval; zone: string; menu: { name: string; price_cents: number }[] }) {
  const when = (value: string) => (Number.isFinite(Date.parse(value)) ? formatDateTime(value, zone, { withZone: true }) : value)
  const message = item.action_type === "send_sms" || item.action_type === "send_email"
  const estimate = item.action_type === "create_quote" ? menuEstimate(item.services, menu) : null
  return (
    <>
      {item.destination ? <Line label={T.to}><span className="font-data">{item.destination}</span></Line> : null}
      {item.vehicle ? <Line label={T.vehicle}>{item.vehicle}</Line> : null}
      {item.current_at ? <Line label={T.now}><time dateTime={item.current_at}>{when(item.current_at)}</time></Line> : null}
      {item.starts_at ? <Line label={T.when}><time dateTime={item.starts_at}>{when(item.starts_at)}</time></Line> : null}
      {!item.starts_at && item.requested_text ? <Line label={T.requested}>{item.requested_text}</Line> : null}
      {!message && item.action_type !== "cancel_appointment" ? <Line label={T.services}>{item.services.join(", ") || T.noServices}</Line> : null}
      {item.action_type === "create_quote" ? (
        estimate === null ? <p>{T.noEstimate}</p> : <Line label={T.estimate}><span className="font-data">{formatPriceUsd(estimate)}</span> · {T.estimateNote}</Line>
      ) : null}
      {item.conflict ? <p role="alert" className="text-status-warning-fg">{T.conflict(item.conflict)}</p> : null}
      {item.subject ? <Line label={T.subject}>{item.subject}</Line> : null}
      {message ? (
        <p className="whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-foreground ring-1 ring-border">{item.body ?? T.missing}</p>
      ) : null}
      {item.purpose === "marketing" ? <p>{T.marketing}</p> : null}
      {item.reason ? <Line label={T.why}>{item.reason}</Line> : null}
    </>
  )
}

/** What the owner lets this manager decide. Address selectors are never authorization; the
 *  list and each decision recheck live membership and the grant in SQL. */
export default async function DelegatedApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ shop?: string; page?: string }>
}) {
  await requireUser()
  const db = await createClient(), params = await searchParams
  const workspaces = await db.rpc("team_workspaces")
  if (workspaces.error) throw new Error("Workspace access could not be verified.")
  const allowed = ((workspaces.data ?? []) as TeamWorkspace[]).filter(canOpenTeamApprovals)
  const workspace = params.shop ? allowed.find((w) => w.id === params.shop) : allowed[0]
  if (!workspace)
    return (
      <TeamChrome className="space-y-4">
        <SectionHeader level={1} eyebrow={T.eyebrow} title={T.refusedTitle} subhead={T.refused} />
        <Link href="/team" className="inline-flex min-h-11 items-center text-sm text-accent-text underline-offset-4 hover:underline">
          {T.back}
        </Link>
      </TeamChrome>
    )
  const base = `/team/approvals?shop=${workspace.id}`
  const rawPage = Number(params.page ?? "1")
  const page = Number.isSafeInteger(rawPage) && rawPage > 0 && rawPage < 5000 ? rawPage : 1
  const [result, clock] = await Promise.all([
    db.rpc("list_delegated_approvals", { p_shop: workspace.id, p_offset: (page - 1) * 20 }),
    db.rpc("team_shop_clock", { p_shop: workspace.id }),
  ])
  const queue = result.error ? null : delegatedApprovalsSchema.safeParse(result.data)
  const { zone } = resolveTimeZone(clock.error ? null : (clock.data as string | null))
  return (
    <TeamChrome className="space-y-6">
      <Link href={`/team?shop=${workspace.id}`} className="inline-flex min-h-11 items-center text-sm text-accent-text underline-offset-4 hover:underline">
        {T.back}
      </Link>
      <SectionHeader
        level={1}
        eyebrow={T.eyebrow}
        title={queue?.success && page === 1 ? T.title(queue.data.items.length) : T.refusedTitle}
        subhead={T.subhead(workspace.name)}
      />
      {!queue?.success ? (
        <ErrorState compact title={T.unreadable} />
      ) : queue.data.items.length === 0 ? (
        <EmptyState title={T.title(0)} />
      ) : (
        <ol className="space-y-4">
          {queue.data.items.slice(0, 20).map((item) => (
            <li key={item.action_id}>
              <ReviewCard
                eyebrow={T.kind[item.action_type]}
                title={item.customer_name ?? T.someone}
                status={
                  <StatusPill tone="warn">
                    {T.pending} · <time dateTime={item.created_at}>{formatDateTime(item.created_at, zone)}</time>
                  </StatusPill>
                }
                evidence={<Evidence item={item} zone={zone} menu={queue.data.menu} />}
                actions={
                  <DelegatedApproveButton
                    shopId={workspace.id}
                    actionId={item.action_id}
                    reviewHash={item.review_hash}
                    label={T.approve[item.action_type]}
                  />
                }
              />
            </li>
          ))}
        </ol>
      )}
      <Pagination
        label={T.pages}
        previous={page > 1 ? { href: `${base}&page=${page - 1}` } : null}
        next={queue?.success && queue.data.items.length > 20 ? { href: `${base}&page=${page + 1}` } : null}
      />
    </TeamChrome>
  )
}
