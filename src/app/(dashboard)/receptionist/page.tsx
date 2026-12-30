import Link from "next/link"
import { redirect } from "next/navigation"
import {
  CalendarClock,
  MessagesSquare,
  PhoneCall,
  Send,
  Wand2,
} from "lucide-react"

import { getAutonomyRecommendationsForCurrentShop } from "@/app/actions/autonomy"
import { AgentCard } from "@/components/gradia/agent-card"
import { AutonomyOffers } from "@/components/gradia/autonomy-offers"
import { CapabilityRow } from "@/components/gradia/capability-row"
import { CustomAgentCard } from "@/components/gradia/custom-agent-card"
import { SectionHeader } from "@/components/gradia/section-header"
import { buttonVariants } from "@/components/ui/button"
import { readAutonomy } from "@/lib/autonomy"
import { FEATURES } from "@/lib/features"
import {
  getAgentsForCurrentShop,
  getLatestRunsByAgent,
  listCustomAgentsForCurrentShop,
} from "@/lib/data/agents"
import { getRunState } from "@/lib/data/run-status"
import { isOffered, packageHas } from "@/lib/packages"
import { requireShop } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"
import type { CustomAgentRow, ShopRow } from "@/lib/types/database"
import { cn } from "@/lib/utils"

export const dynamic = "force-dynamic"

/** Reminder-recipe customs live under "Remind customers"; everything else
 *  an owner plans (follow-ups, thank-yous, freeform) is "Follow up". */
function isReminderAgent(agent: CustomAgentRow): boolean {
  const id = agent.config.recipe?.id
  return id === "appointment_reminder_email" || id === "appointment_reminder_sms"
}

export default async function AgentsPage() {
  if ((await getRunState((await requireShop()).id))?.run_mode) redirect("/dashboard#gradia")
  const [agents, customAgents] = await Promise.all([
    getAgentsForCurrentShop(),
    listCustomAgentsForCurrentShop(),
  ])
  const lastRuns = await getLatestRunsByAgent(customAgents.map((a) => a.id))
  const shopCtx = await requireShop()
  const supabase = await createClient()
  const { data: shopRow } = await supabase
    .from("shops")
    .select("settings, plan, tier")
    .eq("id", shopCtx.id)
    .single()
  const autonomy = readAutonomy({
    settings:
      (shopRow as { settings?: Record<string, unknown> } | null)?.settings ?? {},
  })

  const plan = shopRow as Pick<ShopRow, "plan" | "tier"> | null
  const callsShown = isOffered("receptionist") || (plan !== null && packageHas(plan, "receptionist"))
  const byId = new Map(agents.map((a) => [a.id, a]))
  const active = (id: string) => byId.get(id)?.status === "active"

  const autonomyOffers = await getAutonomyRecommendationsForCurrentShop()

  const reminderCustoms = customAgents.filter(isReminderAgent)
  const followupCustoms = customAgents.filter((a) => !isReminderAgent(a))
  const enabledCustom = customAgents.filter((a) => a.enabled).length
  const activeCount = agents.filter((a) => a.status === "active").length

  const customCard = (agent: CustomAgentRow) => (
    <CustomAgentCard
      key={agent.id}
      agent={agent}
      lastRun={lastRuns.get(agent.id) ?? null}
      initialMode={autonomy.overrides[agent.id] ?? autonomy.default}
    />
  )

  /** The four capabilities, in owner words (UX spec Part 2). */
  const groups = [
    {
      icon: PhoneCall,
      title: "Answer my calls",
      blurb: "Front Desk picks up, quotes, and proposes bookings.",
      members: ["voice"],
      customs: [] as CustomAgentRow[],
      readyAction: { label: "Set it up", href: "/settings#voice" },
    },
    {
      icon: MessagesSquare,
      title: "Reply to texts & emails",
      blurb: "Every inbound message gets a drafted reply waiting on your yes.",
      members: ["sms", "email"],
      customs: [] as CustomAgentRow[],
      readyAction: { label: "Connect a channel", href: "/settings#sms" },
    },
    {
      icon: Send,
      title: "Follow up with leads",
      blurb: "Quotes that went quiet and customers we haven't seen in a while.",
      members: ["chat", "memory", "booking"],
      customs: followupCustoms,
      readyAction: FEATURES.workflowBuilder
        ? { label: "Plan one with us", href: "/agents/build" }
        : null,
    },
    {
      icon: CalendarClock,
      title: "Remind customers before appointments",
      blurb: "A text or email the day before, so nobody no-shows.",
      members: [],
      customs: reminderCustoms,
      readyAction: FEATURES.workflowBuilder
        ? { label: "Plan a reminder", href: "/agents/build" }
        : null,
    },
  ]

  return (
    <div className="mx-auto max-w-6xl space-y-10">
      <SectionHeader
        level={1}
        eyebrow={STRINGS.pages.receptionist.eyebrow}
        title={STRINGS.pages.receptionist.title}
        subhead={`${activeCount} of ${agents.length} built-ins live${
          customAgents.length > 0
            ? ` · ${enabledCustom} of ${customAgents.length} custom on`
            : ""
        }. Open a row to tune it, or plan something new from scratch.`}
        action={
          FEATURES.workflowBuilder ? (
            <Link
              href="/agents/build"
              className={cn(buttonVariants({ size: "lg" }), "h-11 shrink-0 gap-2")}
            >
              <Wand2 className="size-4" aria-hidden />
              Build a new custom job
            </Link>
          ) : null
        }
      />

      <AutonomyOffers recommendations={autonomyOffers} />

      <div className="space-y-3">
        {groups.filter((g) => callsShown || !g.members.includes("voice")).map((group) => {
          const builtins = group.members
            .map((id) => byId.get(id))
            .filter((a): a is NonNullable<typeof a> => Boolean(a))
          const onCount =
            builtins.filter((a) => a.status === "active").length +
            group.customs.filter((c) => c.enabled).length
          const total = builtins.length + group.customs.length
          const on =
            group.members.length > 0
              ? group.members.some(active) ||
                group.customs.some((c) => c.enabled)
              : group.customs.some((c) => c.enabled)
          return (
            <CapabilityRow
              key={group.title}
              // Rendered element, not the component: only serializable
              // values may cross the server→client boundary.
              icon={<group.icon className="size-4.5" aria-hidden />}
              title={group.title}
              blurb={group.blurb}
              on={on}
              detail={total > 0 ? `${onCount} of ${total} on` : null}
              readyAction={!on ? group.readyAction : null}
              defaultOpen={false}
            >
              {builtins.map((agent) => (
                <AgentCard key={agent.id} agent={agent} />
              ))}
              {group.customs.map(customCard)}
            </CapabilityRow>
          )
        })}
      </div>
    </div>
  )
}
