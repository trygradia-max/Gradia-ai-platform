import "server-only"

import { unstable_rethrow } from "next/navigation"

import { getAgentsHome, getBuilderResume } from "@/app/actions/agent-definitions"
import { SWITCHABLE_AUTOMATIONS } from "@/lib/automations"
import { getRunState } from "@/lib/data/run-status"
import { FEATURES } from "@/lib/features"
import { loadIntakeSourceEvidence } from "@/lib/data/intake-sources"
import {
  countReal,
  isRealLead,
  leadProven,
  NEXT_STEP_ACTIONS,
  pickFocusAgent,
  proofLeadIds,
  proofRecordIds,
  type AgentFacts,
  type DemoMarkers,
  type FollowUpFacts,
  type JourneyFacts,
  type LeadEvidenceRow,
  type ProofFacts,
  type ProofLeadRow,
  type ProofRecords,
  type ResultEvidenceRow,
} from "@/lib/setup-journey"
import { requireShop } from "@/lib/shop"
import { createClient } from "@/lib/supabase/server"

/** One bounded page per evidence read; "at least one" is all the path needs. Also bounds every id list below. */
const PAGE = 100
/** The API's row cap. A set this large (demo customers, one page of customers' leads) cannot be proven complete. */
const ROW_CAP = 1000

type Db = Awaited<ReturnType<typeof createClient>>
type Read = { data: unknown; error: unknown } | null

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

/** The rows of one settled read; null when it failed. */
function rowsOf<R>(label: string, res: Read): R[] | null {
  if (!res || res.error) {
    if (res?.error) console.error(`[data/setup-journey] ${label} query failed:`, res.error)
    return null
  }
  return (res.data as R[] | null) ?? []
}

/**
 * The records the approved results point at, then the leads those name. Every read is
 * scoped to the shop, so an id from another workspace simply is not found. One failed
 * or capped read makes the whole set unknown: a missing lead could hide a second match.
 */
async function loadProofRecords(db: Db, shopId: string, results: ResultEvidenceRow[]): Promise<ProofRecords | null> {
  const byIds = async <R,>(label: string, ids: string[], read: () => PromiseLike<Read>): Promise<R[] | null> => {
    if (ids.length === 0) return []
    const rows = rowsOf<R>(label, await settled(label, read))
    return rows && rows.length < ROW_CAP ? rows : null
  }
  const want = proofRecordIds(results)
  const [quotes, appointments, interactions] = await Promise.all([
    byIds<ProofRecords["quotes"][number]>("result quotes", want.quotes, () =>
      db.from("quotes").select("id, lead_id, customer_id").eq("shop_id", shopId).in("id", want.quotes)
    ),
    byIds<ProofRecords["appointments"][number]>("result appointments", want.appointments, () =>
      db.from("appointments").select("id, lead_id, customer_id").eq("shop_id", shopId).in("id", want.appointments)
    ),
    byIds<ProofRecords["interactions"][number]>("result interactions", want.interactions, () =>
      db.from("interactions").select("id, customer_id").eq("shop_id", shopId).in("id", want.interactions)
    ),
  ])
  if (!quotes || !appointments || !interactions) return null
  const named = proofLeadIds(results, { quotes, appointments, interactions })
  const columns = "id, customer_id, source, customer_name, quote_id, created_at"
  const [byId, byCustomer] = await Promise.all([
    byIds<ProofLeadRow>("named leads", named.leads, () =>
      db.from("leads").select(columns).eq("shop_id", shopId).in("id", named.leads)
    ),
    byIds<ProofLeadRow>("customers' leads", named.customers, () =>
      db.from("leads").select(columns).eq("shop_id", shopId).in("customer_id", named.customers).limit(ROW_CAP)
    ),
  ])
  if (!byId || !byCustomer) return null
  return { quotes, appointments, interactions, leads: [...new Map([...byId, ...byCustomer].map((l) => [l.id, l])).values()] }
}

/**
 * The proof half, through the session client (RLS) and the active shop. Demo work is
 * excluded by the seed's explicit markers only (the same markers Clear demo data
 * uses), never by guessing from a name.
 */
async function loadProofFacts(): Promise<ProofFacts> {
  const shop = await requireShop()
  const db = await createClient()
  const [demoRes, leadsRes, resultsRes, waitingRes, intake] = await Promise.all([
    settled("demo customers", () =>
      db.from("customers").select("id").eq("shop_id", shop.id).or("name.like.SMOKE:%,source.eq.demo").limit(ROW_CAP)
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
    // Only next steps whose result can name a lead; filing the lead itself (`create_lead`) is not one.
    settled("approved results", () =>
      db
        .from("pending_actions")
        .select(
          "id, action_type, result_id, decided_at, smoke:payload->>smoke, source:payload->>source, lead_id:payload->>lead_id, quote_id:payload->>quote_id"
        )
        .eq("shop_id", shop.id)
        .eq("status", "approved")
        .in("action_type", NEXT_STEP_ACTIONS)
        .not("result_id", "is", null)
        .order("decided_at", { ascending: true })
        .limit(PAGE)
    ),
    settled("waiting approvals", () =>
      db.from("pending_actions").select("id", { count: "exact", head: true }).eq("shop_id", shop.id).eq("status", "pending")
    ),
    loadIntakeSourceEvidence(shop.id),
  ])

  const demoRows = rowsOf<{ id: string }>("demo customers", demoRes)
  // Without the demo set, demo work cannot be told apart from real work: unknown, not zero.
  const markers: DemoMarkers | null =
    demoRows && demoRows.length < ROW_CAP ? { demoCustomerIds: new Set(demoRows.map((r) => r.id)) } : null
  const leads = rowsOf<LeadEvidenceRow>("leads", leadsRes)
  const results = rowsOf<ResultEvidenceRow>("approved results", resultsRes)
  const records = markers && results ? await loadProofRecords(db, shop.id, results) : null
  if (waitingRes?.error) console.error("[data/setup-journey] waiting approvals query failed:", waitingRes.error)

  return {
    realLeads: markers ? countReal(leads, (r) => isRealLead(r, markers), PAGE) : null,
    proven: leadProven(results, records, markers, PAGE),
    waiting: !waitingRes || waitingRes.error ? null : waitingRes.count ?? null,
    inquiry: intake?.next_inquiry_id
      ? { count: intake.waiting, href: `/intake/${intake.next_inquiry_id}?shop=${encodeURIComponent(shop.id)}` }
      : null,
  }
}

/** Everything the path to a first lead reads. Reads only: no provider call, no write. */
export async function loadSetupJourneyFacts(): Promise<JourneyFacts> {
  if (!FEATURES.ownerBuildsAgents) {
    const [followUps, proof] = await Promise.all([loadFollowUpFacts(), loadProofFacts()])
    return { agents: { status: "unavailable" }, proof, followUps }
  }
  const [agents, proof] = await Promise.all([loadAgentFacts(), loadProofFacts()])
  return { agents, proof }
}

async function loadFollowUpFacts(): Promise<FollowUpFacts> {
  const shop = await requireShop()
  const db = await createClient()
  const total = SWITCHABLE_AUTOMATIONS.length
  // With Gradia's one switch there are no follow-ups to choose: they are all on.
  if ((await getRunState(shop.id))?.run_mode) return { on: total, total, chosen: true }
  const rows = rowsOf<{ catalog_key: string; enabled: boolean }>(
    "follow-ups",
    await settled("follow-ups", () => db.from("automations").select("catalog_key, enabled").eq("shop_id", shop.id))
  )
  if (!rows) return { on: null, total, chosen: false }
  const isOn = (e: (typeof SWITCHABLE_AUTOMATIONS)[number]) => rows.find((r) => r.catalog_key === e.key)?.enabled ?? e.defaultEnabled
  return { on: SWITCHABLE_AUTOMATIONS.filter(isOn).length, total, chosen: rows.some((r) => r.catalog_key === "quote_followup" && r.enabled) }
}
