import "server-only"

import { unstable_rethrow } from "next/navigation"

import { getAgentsHome, getBuilderResume } from "@/app/actions/agent-definitions"
import {
  countReal,
  isRealLead,
  isRealResult,
  pickFocusAgent,
  type AgentFacts,
  type DemoMarkers,
  type JourneyFacts,
  type LeadEvidenceRow,
  type ProofFacts,
  type ResultEvidenceRow,
} from "@/lib/setup-journey"
import { requireShop } from "@/lib/shop"
import { createClient } from "@/lib/supabase/server"

/** One bounded page per evidence read; "at least one" is all the path needs. */
const PAGE = 50
/** Demo customers the seed can create; a full page means the set cannot be proven complete. */
const DEMO_PAGE = 1000

async function settled<R>(label: string, read: () => PromiseLike<R>): Promise<R | null> {
  try {
    return await read()
  } catch (err) {
    unstable_rethrow(err) // auth redirects are control flow, not a failed read
    console.error(`[data/setup-journey] ${label} failed:`, err)
    return null
  }
}

/**
 * The agent half: the same session-derived Agent OS reads `/agents` and the builder
 * use. The builder's own step status is read only for the one agent the path follows,
 * and only while its latest revision is not yet the active one.
 */
async function loadAgentFacts(): Promise<AgentFacts> {
  const home = await settled("agents", () => getAgentsHome())
  if (!home || home.status !== "ok") return { status: "unavailable" }
  const focus = pickFocusAgent(home.data.agents)
  let focusTest: Extract<AgentFacts, { status: "ok" }>["focusTest"] = null
  if (focus?.latestRevision && !focus.activeRevision) {
    const resume = await settled("builder", () => getBuilderResume(focus.agentId))
    focusTest = resume?.status === "ok" ? resume.data.steps.test : "unavailable"
  }
  return { status: "ok", canManage: home.data.canManage, focus, focusTest }
}

/**
 * The proof half, through the session client (RLS) and the active shop. Demo work is
 * excluded by the seed's explicit markers only (the same markers Clear demo data
 * uses), never by guessing from a name.
 */
async function loadProofFacts(): Promise<ProofFacts> {
  const shop = await requireShop()
  const db = await createClient()
  const [demoRes, leadsRes, resultsRes, waitingRes] = await Promise.all([
    settled("demo customers", () =>
      db.from("customers").select("id").eq("shop_id", shop.id).or("name.like.SMOKE:%,source.eq.demo").limit(DEMO_PAGE)
    ),
    settled("leads", () =>
      db
        .from("leads")
        .select("id, customer_id, source, customer_name")
        .eq("shop_id", shop.id)
        .or("source.is.null,source.neq.demo")
        .not("customer_name", "like", "SMOKE:%")
        .order("created_at", { ascending: true })
        .limit(PAGE)
    ),
    // "Approved with a recorded result" is the decision record's own rule for a confirmed outcome.
    // Filing the lead itself (Quick add stages `create_lead`) is not a next step for it.
    settled("approved results", () =>
      db
        .from("pending_actions")
        .select("id, customer_id:payload->>customer_id, smoke:payload->>smoke")
        .eq("shop_id", shop.id)
        .eq("status", "approved")
        .neq("action_type", "create_lead")
        .not("result_id", "is", null)
        .order("decided_at", { ascending: true })
        .limit(PAGE)
    ),
    settled("waiting approvals", () =>
      db.from("pending_actions").select("id", { count: "exact", head: true }).eq("shop_id", shop.id).eq("status", "pending")
    ),
  ])

  const demoRows = !demoRes || demoRes.error ? null : ((demoRes.data as { id: string }[] | null) ?? [])
  if (demoRes?.error) console.error("[data/setup-journey] demo customers query failed:", demoRes.error)
  // Without the demo set, demo work cannot be told apart from real work: unknown, not zero.
  const markers: DemoMarkers | null =
    demoRows && demoRows.length < DEMO_PAGE ? { demoCustomerIds: new Set(demoRows.map((r) => r.id)) } : null
  const page = <R,>(label: string, res: { data: unknown; error: unknown } | null): R[] | null => {
    if (!res || res.error) {
      if (res?.error) console.error(`[data/setup-journey] ${label} query failed:`, res.error)
      return null
    }
    return (res.data as R[] | null) ?? []
  }
  const leads = page<LeadEvidenceRow>("leads", leadsRes)
  const results = page<ResultEvidenceRow>("approved results", resultsRes)
  if (waitingRes?.error) console.error("[data/setup-journey] waiting approvals query failed:", waitingRes.error)

  return {
    realLeads: markers ? countReal(leads, (r) => isRealLead(r, markers), PAGE) : null,
    approvedResults: markers ? countReal(results, (r) => isRealResult(r, markers), PAGE) : null,
    waiting: !waitingRes || waitingRes.error ? null : waitingRes.count ?? null,
  }
}

/** Everything the path to a first lead reads. Reads only: no provider call, no write. */
export async function loadSetupJourneyFacts(): Promise<JourneyFacts> {
  const [agents, proof] = await Promise.all([loadAgentFacts(), loadProofFacts()])
  return { agents, proof }
}
