import Link from "next/link"
import { OperationsOverviewBrief } from "@/components/gradia/operations-overview"
import { SectionHeader } from "@/components/gradia/section-header"
import { TeamChrome } from "@/components/gradia/team-chrome"
import { loadOperationsOverviewForWorkspace } from "@/lib/data/operations-queue"
import type { OperationsOverview } from "@/lib/operations-queue-reader"
import { getOptionalShop, requireUser } from "@/lib/shop"
import { packageFor } from "@/lib/packages"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import { resolveTimeZone } from "@/lib/shop-day"
import { canOpenTeamApprovals, delegatedBaselineWorkspace, pickWorkspace, type TeamWorkspace } from "@/lib/team-permissions"
import { describeVehicle, leadVehicle, vehiclesByCustomerIds } from "@/lib/vehicles"
import { AcceptInvitation, TeamPanel, type TeamData, type TeamJob } from "./team-panel"

export const dynamic = "force-dynamic"
const T = STRINGS.pages.team
const DAY_MS = 86_400_000
const link = "inline-flex min-h-11 items-center text-sm text-accent-text underline-offset-4 hover:underline"
export default async function TeamPage({
  searchParams,
}: {
  searchParams: Promise<{ shop?: string }>
}) {
  await requireUser()
  const db = await createClient()
  const { data, error } = await db.rpc("team_workspaces")
  if (error) throw new Error("Team access could not be verified.")
  const workspaces = (data ?? []) as TeamWorkspace[]
  const { shop } = await searchParams
  // Caller-supplied IDs are selectors, never authorization.
  const activeShop = await getOptionalShop()
  const workspace = pickWorkspace(workspaces, shop, activeShop?.id)
  // The Starting point action addresses an owned shop first, otherwise exactly this delegated workspace.
  // Offer the draft link only where the two agree; the database still decides every read and write.
  const baselineTarget = activeShop ? undefined : delegatedBaselineWorkspace(workspaces)
  const offerBaselineDraft = Boolean(workspace && baselineTarget && baselineTarget.id === workspace.id)
  let team: TeamData | null = null
  let operations: OperationsOverview | null = null
  if (workspace) {
    const now = new Date()
    const [results, overview, clock, plan] = await Promise.all([
      Promise.all([
        db
          .from("shop_memberships")
          .select("id,user_id,display_name,role,active,capabilities")
          .eq("shop_id", workspace.id)
          .order("created_at"),
        db
          .from("customers")
          .select("id,name")
          .eq("shop_id", workspace.id)
          .order("created_at", { ascending: false })
          .limit(50),
        db
          .from("appointments")
          .select("id,customer_id,vehicle_id,service_name,scheduled_at,status,customer:customers(name,phone)")
          .eq("shop_id", workspace.id)
          .gte("scheduled_at", new Date(now.getTime() - 14 * DAY_MS).toISOString())
          .lt("scheduled_at", new Date(now.getTime() + 30 * DAY_MS).toISOString())
          // Blocked time is not a job.
          .not("customer_id", "is", null)
          .order("scheduled_at", { ascending: true })
          .limit(200),
        db
          .from("shop_assignments")
          .select("id,member_id,customer_id,appointment_id")
          .eq("shop_id", workspace.id),
        workspace.role === "owner"
          ? db.rpc("team_list_invites", { p_shop: workspace.id })
          : Promise.resolve({ data: [], error: null }),
        workspace.role === "owner"
          ? db
              .from("shop_team_audit")
              .select("id,actor_id,event,created_at")
              .eq("shop_id", workspace.id)
              .order("created_at", { ascending: false })
              .limit(50)
          : Promise.resolve({ data: [], error: null }),
        db
          .from("interactions")
          .select("id,customer_id,content,created_at")
          .eq("shop_id", workspace.id)
          .eq("channel", "note")
          .order("created_at", { ascending: false })
          .limit(100),
      ]),
      loadOperationsOverviewForWorkspace(workspace.id, { limit: 8 }),
      db.rpc("team_shop_clock", { p_shop: workspace.id }),
      workspace.role === "owner" ? db.from("shops").select("tier").eq("id", workspace.id).maybeSingle() : { data: null },
    ])
    if (results.some((r) => r.error))
      throw new Error("Team records could not be loaded.")
    const lists = Object.fromEntries(
      [
        "members",
        "customers",
        "jobs",
        "assignments",
        "invitations",
        "audit",
        "notes",
      ].map((key, i) => [key, results[i].data ?? []])
    ) as Omit<TeamData, "zone" | "seats">
    const jobs = lists.jobs as (TeamJob & { vehicle_id: string | null })[]
    const vehicles = await vehiclesByCustomerIds(db, workspace.id, jobs.flatMap((j) => (j.customer_id ? [j.customer_id] : [])))
    team = {
      ...lists,
      seats: plan.data ? packageFor(plan.data as { tier: string }).seats : null,
      zone: resolveTimeZone(typeof clock.data === "string" ? clock.data : null).zone,
      jobs: jobs.map((j) => ({ ...j, vehicle: j.customer_id ? describeVehicle(leadVehicle(vehicles.get(j.customer_id), { vehicle_id: j.vehicle_id })) : null })),
    }
    operations = overview
  }
  const manager = workspace?.role === "manager" ? workspace : null
  const reads = workspace?.role === "owner" || Boolean(manager?.capabilities.includes("crm.read"))
  const stuck = workspace?.role === "owner" || Boolean(reads && manager?.capabilities.includes("delivery.reconcile"))
  return (
    <TeamChrome>
      {workspaces.length > 1 ? (
        <nav className="flex flex-wrap gap-4" aria-label="Your shops">
          {workspaces.map((w) => (
            <Link key={w.id} aria-current={w.id === workspace?.id ? "page" : undefined} className={link} href={`/team?shop=${w.id}`}>
              {w.name}
            </Link>
          ))}
        </nav>
      ) : null}
      <SectionHeader
        level={1}
        eyebrow={T.eyebrow}
        title={workspace?.name ?? T.eyebrow}
        subhead={workspace ? T.role[workspace.role] : shop ? T.unavailable : T.none}
      />
      {workspace ? (
        <nav className="flex flex-wrap gap-x-5" aria-label={T.eyebrow}>
          {workspace.role === "owner" ? <Link href="/dashboard" className={link}>{T.backHome}</Link> : null}
          {canOpenTeamApprovals(workspace) ? <Link href={`/team/approvals?shop=${workspace.id}`} className={link}>{T.links.approvals}</Link> : null}
          {reads ? <Link href={`/intake?shop=${workspace.id}`} className={link}>{T.links.intake}</Link> : null}
          {stuck ? <Link href={`/team/delivery-reviews?shop=${workspace.id}`} className={link}>{T.links.stuck}</Link> : null}
          {manager && reads ? <Link href={`/team/calls?shop=${workspace.id}`} className={link}>{T.links.calls}</Link> : null}
          <Link href={`/conversations?shop=${workspace.id}`} className={link}>{T.links.conversations}</Link>
        </nav>
      ) : (
        <Link href="/onboarding?new=1" className={link}>{T.ownShop}</Link>
      )}
      {operations ? <OperationsOverviewBrief overview={operations} /> : null}
      {workspace && team ? <TeamPanel key={workspace.id} workspace={workspace} data={team} /> : null}
      {offerBaselineDraft && workspace ? (
        <div className="space-y-1">
          <Link href="/starting-point" className={link}>
            {STRINGS.pages.startingPoint.teamLink(workspace.name)}
          </Link>
          <p className="text-xs text-muted-foreground">{STRINGS.pages.startingPoint.teamLinkNote}</p>
        </div>
      ) : null}
      {workspace?.role === "owner" ? null : <AcceptInvitation />}
    </TeamChrome>
  )
}
