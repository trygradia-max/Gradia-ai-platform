// Demo and smoke seed for the Gradia MVP. Writes one disposable, clearly marked
// synthetic data set so an operator can show or verify the product against a
// real Supabase:
//
//   STORY (investor / first-owner demo): one returning customer, Ada, texts
//       about ceramic coating. Gradia has her vehicle (with its size), her past
//       job and her message on file, and stages two proposals for the owner:
//       save her as a lead, and a draft quote for the menu service she asked
//       about. Approving the quote creates a menu-priced DRAFT and sends
//       nothing. Every proposal carries its decision-log "why" line.
//   P1 (in-app approvals): both proposals show in /approvals and the sidebar
//       badge; Approve finalizes a real lead and a real draft quote.
//   P2 (governed Agent OS builder): Cy's recorded STOP is the evidence for the
//       definition's stop conditions. The agent is created through the real
//       immutable-revision builder, never seeded as a legacy custom_agents row.
//       Its Test step checks governance, not live audience or answer quality.
//   P3 (credits fail-closed): with --fill-credits, the period's usage is
//       pushed to the limit so an agent run pauses (requires FEATURES.paywall).
//   C1 (CRM foundation): sized vehicles, size-class priced services, a sent
//       quote, a booked quote and jobs across confirmed / in-progress / paid.
//
// Markers: seeded customers and leads carry source='demo' and a visible
// "(Demo)" name suffix; services carry "[smoke-seed]" in their description;
// seeded quotes carry internal_note "[smoke-seed]"; pending actions and
// interactions carry smoke=true. Rows linked to a demo customer (the lead and
// draft quote that approving creates, jobs) are demo rows too. Each run removes
// and re-creates exactly these rows, so it never touches your real data.
// Settings -> Developer -> "Clear demo data" removes the same rows.
//
// Run (Node 20.6+):
//   node --env-file=.env.local scripts/seed-smoke.mjs --shop <SHOP_ID>
//   node --env-file=.env.local scripts/seed-smoke.mjs --shop <SHOP_ID> --fill-credits
//   node --env-file=.env.local scripts/seed-smoke.mjs --shop <SHOP_ID> --clean-only
// Add --allow-remote only when intentionally targeting a protected hosted
// preview. Loopback Supabase targets do not require it.
//
// Times: jobs are placed in the shop's own time zone (shops.timezone), the
// zone Home and Calendar both show. The seed never changes that zone; the
// owner sets it in onboarding or Settings -> Time zone.
//
// Needs NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (service role
// bypasses RLS).

import { createClient } from "@supabase/supabase-js"

const args = process.argv.slice(2)
const has = (f) => args.includes(f)
const valOf = (f) => {
  const i = args.indexOf(f)
  return i >= 0 ? args[i + 1] : undefined
}

const SHOP_ID = valOf("--shop") || process.env.SMOKE_SHOP_ID
const CLEAN_ONLY = has("--clean-only")
const FILL_CREDITS = has("--fill-credits")
const ALLOW_REMOTE = has("--allow-remote")

const url = process.env.NEXT_PUBLIC_SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) {
  console.error(
    "Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.\n" +
      "Run with:  node --env-file=.env.local scripts/seed-smoke.mjs --shop <id>"
  )
  process.exit(1)
}

let target
try {
  target = new URL(url)
} catch {
  console.error("NEXT_PUBLIC_SUPABASE_URL is not a valid URL.")
  process.exit(1)
}
const isLoopback = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(target.hostname)
if (!isLoopback && !ALLOW_REMOTE) {
  console.error(
    "Refusing to write demo rows to a remote Supabase target without --allow-remote.\n" +
      "Use a protected preview shop, verify --shop, then rerun with the explicit flag."
  )
  process.exit(1)
}

if (has("--timezone")) {
  // Retired: it changed the shop's real setting, which --clean-only could not undo.
  console.error(
    "--timezone is no longer supported: the seed does not change the shop's time zone.\n" +
      "Set it in Settings -> Time zone (or onboarding), then rerun. Jobs are placed in that zone."
  )
  process.exit(1)
}

const db = createClient(url, key, { auth: { persistSession: false } })

/** The shop's zone, or UTC when the stored value is blank or unusable. */
function usableZone(value) {
  const zone = typeof value === "string" ? value.trim() : ""
  if (!zone) return null
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone }).format()
    return zone
  } catch {
    return null
  }
}

function zoneOffsetMs(atMs, zone) {
  const p = {}
  for (const part of new Intl.DateTimeFormat("en-US", {
    timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric",
    hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(new Date(atMs))) {
    if (part.type !== "literal") p[part.type] = Number(part.value)
  }
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(atMs / 1000) * 1000
}

/** The instant of `hour`:00 on the shop-local date `days` after today (same rule as src/lib/shop-day.ts). */
function shopLocalInstant(nowMs, zone, days, hour) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(nowMs))
  const [y, m, d] = today.split("-").map(Number)
  const wall = Date.UTC(y, m - 1, d + days, hour)
  const before = zoneOffsetMs(wall - 86_400_000, zone)
  const after = zoneOffsetMs(wall + 86_400_000, zone)
  const valid = [wall - before, wall - after].filter((t) => t + zoneOffsetMs(t, zone) === wall)
  return new Date(valid.length ? Math.min(...valid) : wall - before)
}

const MARKER = "[smoke-seed]"
const minutesAgo = (n) => new Date(Date.now() - n * 60_000).toISOString()
const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString()
const must = (label, res) => {
  if (res.error) throw new Error(`${label}: ${res.error.message}`)
  return res.data
}

async function listShopsAndExit() {
  const { data, error } = await db
    .from("shops")
    .select("id, name")
    .order("created_at", { ascending: false })
    .limit(20)
  if (error) {
    console.error("Couldn't list shops:", error.message)
    process.exit(1)
  }
  console.log("Pass one of these with --shop <id>:\n")
  for (const s of data ?? []) console.log(`  ${s.id}   ${s.name}`)
  if (!data?.length) console.log("  (no shops yet — create one via onboarding)")
  process.exit(1)
}

// Removes exactly the marked rows (current and earlier seed versions) and rows
// linked to a demo customer. Order matters: rows that only SET NULL on a
// customer delete must go before the customer does.
async function clean(shopId) {
  const demo = must(
    "demo customers",
    await db.from("customers").select("id").eq("shop_id", shopId).or("name.like.SMOKE:%,source.eq.demo")
  )
  const demoIds = (demo ?? []).map((c) => c.id)
  await db.from("pending_actions").delete().eq("shop_id", shopId).eq("payload->>smoke", "true")
  await db.from("usage_events").delete().eq("shop_id", shopId).like("ref_id", "smoke-%")
  await db.from("custom_agents").delete().eq("shop_id", shopId).like("name", "SMOKE:%")
  await db.from("appointments").delete().eq("shop_id", shopId).eq("internal_note", MARKER)
  await db.from("quotes").delete().eq("shop_id", shopId).eq("internal_note", "[smoke-seed]")
  await db.from("leads").delete().eq("shop_id", shopId).or("customer_name.like.SMOKE:%,source.eq.demo")
  if (demoIds.length) {
    await db.from("appointments").delete().eq("shop_id", shopId).in("customer_id", demoIds)
    await db.from("leads").delete().eq("shop_id", shopId).in("customer_id", demoIds)
  }
  await db.from("interactions").delete().eq("shop_id", shopId).eq("metadata->>smoke", "true")
  await db.from("customers").delete().eq("shop_id", shopId).or("name.like.SMOKE:%,source.eq.demo")
  await db.from("services").delete().eq("shop_id", shopId).like("name", "SMOKE:%")
  await db.from("services").delete().eq("shop_id", shopId).like("description", `%${MARKER}%`)
  console.log("✓ removed any prior demo rows")
}

async function insertCustomer(shopId, name, phone, email) {
  return must(
    `customer ${name}`,
    await db.from("customers").insert({ shop_id: shopId, name, phone, email, source: "demo" }).select("id").single()
  ).id
}

async function main() {
  if (!SHOP_ID) await listShopsAndExit()

  const { data: shop, error: shopErr } = await db
    .from("shops")
    .select("id, name, owner_id, credit_limit, credit_period_start, timezone")
    .eq("id", SHOP_ID)
    .maybeSingle()
  if (shopErr) {
    console.error("Shop lookup failed:", shopErr.message)
    process.exit(1)
  }
  if (!shop) {
    console.error(`No shop with id ${SHOP_ID}.`)
    await listShopsAndExit()
  }
  const owner = shop.owner_id

  console.log(`\nSeeding demo data for "${shop.name}" (${shop.id})\n`)
  await clean(shop.id)
  if (CLEAN_ONLY) {
    console.log("\nDone (clean-only).")
    return
  }

  // Home and Calendar both read the shop's zone, so jobs are placed in it.
  const shopZone = usableZone(shop.timezone) ?? "UTC"
  if (shopZone !== shop.timezone) {
    console.log(`  Note: the shop has no usable time zone ("${shop.timezone ?? ""}"); placing jobs in UTC.`)
  }

  // --- Menu: size-class priced services (resolve through lib/service-pricing) ---
  const services = must(
    "services",
    await db
      .from("services")
      .insert([
        {
          shop_id: shop.id,
          name: "Ceramic Coating (Demo)",
          description: `Synthetic demo service. ${MARKER}`,
          price_cents: 65000,
          duration_minutes: 300,
          category: "protection",
          base_price_by_size: { sedan: 60000, truck_suv: 70000 },
          duration_by_size: { sedan: 270, truck_suv: 330 },
          condition_multipliers: [{ key: "heavy_soil", label: "Heavy soiling", multiplier: 1.2 }],
        },
        {
          shop_id: shop.id,
          name: "Full Interior Detail (Demo)",
          description: `Synthetic demo service. ${MARKER}`,
          price_cents: 24000,
          duration_minutes: 180,
          category: "interior",
          base_price_by_size: { sedan: 22000, truck_suv: 26000 },
          duration_by_size: { sedan: 150, truck_suv: 180 },
        },
      ])
      .select("id, name")
  )
  const ceramic = services.find((s) => s.name.startsWith("Ceramic"))
  const interior = services.find((s) => s.name.startsWith("Full Interior"))

  // --- People (synthetic: 555-01xx numbers, example.com addresses) ---
  const ada = await insertCustomer(shop.id, "Ada Rivera (Demo)", "+15550000101", "ada.rivera@example.com")
  const cy = await insertCustomer(shop.id, "Cy Brooks (Demo)", "+15550000102", "cy.brooks@example.com")
  const bo = await insertCustomer(shop.id, "Bo Tran (Demo)", "+15550000103", "bo.tran@example.com")
  const dee = await insertCustomer(shop.id, "Dee Walker (Demo)", "+15550000105", "dee.walker@example.com")
  const eli = await insertCustomer(shop.id, "Eli Moss (Demo)", "+15550000106", "eli.moss@example.com")

  const vehicles = must(
    "vehicles",
    await db
      .from("vehicles")
      .insert([
        { shop_id: shop.id, customer_id: ada, year: 2022, make: "Tesla", model: "Model Y", color: "White", size_class: "truck_suv" },
        { shop_id: shop.id, customer_id: cy, year: 2019, make: "Ford", model: "F-150", color: "Black", size_class: "truck_suv" },
        { shop_id: shop.id, customer_id: bo, year: 2015, make: "Honda", model: "Civic", color: "Silver", size_class: "sedan" },
        { shop_id: shop.id, customer_id: dee, year: 2021, make: "Subaru", model: "Outback", color: "Green", size_class: "truck_suv" },
        { shop_id: shop.id, customer_id: eli, year: 2020, make: "Toyota", model: "Camry", color: "Blue", size_class: "sedan" },
      ])
      .select("id, customer_id")
  )
  const vehicleOf = Object.fromEntries(vehicles.map((v) => [v.customer_id, v.id]))

  // --- Pipeline and quotes for the supporting cast ---
  const leads = must(
    "leads",
    await db
      .from("leads")
      .insert([
        {
          shop_id: shop.id, customer_id: cy, customer_name: "Cy Brooks (Demo)", phone: "+15550000102",
          car_info: "2019 Ford F-150, black", vehicle_id: vehicleOf[cy],
          pin_notes: "Quoted ceramic coating, then texted STOP.", status: "quoted", stage: "quote_sent",
          source: "demo", created_at: daysAgo(18),
        },
        {
          shop_id: shop.id, customer_id: eli, customer_name: "Eli Moss (Demo)", phone: "+15550000106",
          car_info: "2020 Toyota Camry, blue", vehicle_id: vehicleOf[eli],
          pin_notes: "Accepted the ceramic quote online.", status: "booked", stage: "booked",
          source: "demo", created_at: daysAgo(9),
        },
      ])
      .select("id, customer_id")
  )
  const cyLead = leads.find((l) => l.customer_id === cy)
  const eliLead = leads.find((l) => l.customer_id === eli)
  const line = (svc, cents) => ({ service_id: svc.id, name: svc.name, base_cents: cents, modifiers: [], price_cents: cents })
  const quotes = must(
    "quotes",
    await db
      .from("quotes")
      .insert([
        {
          shop_id: shop.id, customer_id: cy, vehicle_id: vehicleOf[cy], lead_id: cyLead.id, status: "sent",
          line_items: [line(ceramic, 70000)], subtotal_cents: 70000, discount_cents: 0, total_cents: 70000,
          sent_via: "sms", sent_at: daysAgo(17), internal_note: "[smoke-seed]", created_by: "owner",
        },
        {
          shop_id: shop.id, customer_id: eli, vehicle_id: vehicleOf[eli], lead_id: eliLead.id, status: "booked",
          line_items: [line(ceramic, 60000)], subtotal_cents: 60000, discount_cents: 0, total_cents: 60000,
          sent_via: "sms", sent_at: daysAgo(8), responded_at: daysAgo(7), internal_note: "[smoke-seed]", created_by: "owner",
        },
      ])
      .select("id, customer_id")
  )
  const cyQuote = quotes.find((q) => q.customer_id === cy)
  const eliQuote = quotes.find((q) => q.customer_id === eli)
  await db.from("leads").update({ quote_id: cyQuote.id }).eq("id", cyLead.id)
  await db.from("leads").update({ quote_id: eliQuote.id }).eq("id", eliLead.id)

  // --- Jobs: one per interesting status (confirmed / in progress / paid) ---
  const tomorrow = shopLocalInstant(Date.now(), shopZone, 1, 10)
  must(
    "appointments",
    await db.from("appointments").insert([
      {
        // Ada's past job: the history behind her message today.
        shop_id: shop.id, customer_id: ada, vehicle_id: vehicleOf[ada], scheduled_at: daysAgo(152),
        duration_minutes: 180, service_name: interior.name, service_ids: [interior.id], status: "paid",
        location_type: "shop", payment_status: "paid", quoted_amount_cents: 26000,
      },
      {
        // On the bay today: a mobile interior job in progress.
        shop_id: shop.id, customer_id: dee, vehicle_id: vehicleOf[dee],
        scheduled_at: new Date(Date.now() - 2 * 3_600_000).toISOString(), duration_minutes: 180,
        service_name: interior.name, service_ids: [interior.id], status: "in_progress", location_type: "mobile",
        address: { line1: "123 Example Ln", city: "Testville" }, travel_fee_cents: 2500, payment_status: "deposit",
        quoted_amount_cents: 26000,
      },
      {
        // Tomorrow: the booked result of an accepted quote.
        shop_id: shop.id, lead_id: eliLead.id, customer_id: eli, vehicle_id: vehicleOf[eli], quote_id: eliQuote.id,
        scheduled_at: tomorrow.toISOString(), duration_minutes: 270, service_name: ceramic.name,
        service_ids: [ceramic.id], status: "confirmed", location_type: "shop", payment_status: "unpaid",
        quoted_amount_cents: 60000,
      },
    ])
  )

  // --- Conversation evidence ---
  must(
    "interactions",
    await db.from("interactions").insert([
      {
        // Today's message: the new lead.
        shop_id: shop.id, customer_id: ada, channel: "sms", role: "customer",
        content: "Hi, it's Ada. You did the interior on my Model Y over the summer. What would ceramic coating cost? I'd like it done before the holidays.",
        metadata: { smoke: true, direction: "inbound" }, occurred_at: minutesAgo(125),
      },
      {
        // Cy opted out. The send policy and the agent stop conditions honor it.
        shop_id: shop.id, customer_id: cy, channel: "sms", role: "customer", content: "STOP",
        metadata: { smoke: true, direction: "inbound" }, occurred_at: daysAgo(10),
      },
      {
        // Bo is stale: one old question, well past any cooldown.
        shop_id: shop.id, customer_id: bo, channel: "sms", role: "customer",
        content: "Do you do headlight restoration?",
        metadata: { smoke: true, direction: "inbound" }, occurred_at: daysAgo(75),
      },
    ])
  )

  // --- The proposals Gradia staged for the owner (P1) ---
  // The same shapes the receptionist stages from a conversation, marked smoke=true
  // and source='demo' so nothing pretends to be a live channel. The lead is
  // staged a moment after the quote so the queue (newest first) reads in story
  // order: lead, then quote. The quote names the lead proposal it belongs to
  // (lead_action_id), so approving both links the draft to the saved lead.
  const pendingLead = must(
    "pending create_lead",
    await db
      .from("pending_actions")
      .insert({
        shop_id: shop.id,
        action_type: "create_lead",
        status: "pending",
        requested_by: owner,
        created_at: minutesAgo(120),
        payload: {
          smoke: true,
          source: "demo",
          customer_name: "Ada Rivera (Demo)",
          phone: "+15550000101",
          car_info: "2022 Tesla Model Y, white",
          pin_notes: "Asked by text what ceramic coating costs. Wants it before the holidays.",
          status: "new",
        },
      })
      .select("id")
      .single()
  )
  const pendingQuote = must(
    "pending create_quote",
    await db
      .from("pending_actions")
      .insert({
        shop_id: shop.id,
        action_type: "create_quote",
        status: "pending",
        requested_by: owner,
        created_at: minutesAgo(121),
        payload: {
          smoke: true,
          source: "demo",
          customer_name: "Ada Rivera (Demo)",
          phone: "+15550000101",
          car_info: "2022 Tesla Model Y, white",
          services: ["Ceramic Coating (Demo)"],
          notes: "Wants it done before the holidays.",
          lead_action_id: pendingLead.id,
        },
      })
      .select("id")
      .single()
  )
  // Decision-log rows, as staging writes them (one per proposal, cascades with it).
  must(
    "action_decisions",
    await db.from("action_decisions").insert([
      {
        shop_id: shop.id, pending_action_id: pendingLead.id, source: "demo",
        because: "Staged this lead because Ada asked by text about ceramic coating and is not in your pipeline yet.",
        inputs: { rule: "demo_seed", interaction: "sms_inbound" },
      },
      {
        shop_id: shop.id, pending_action_id: pendingQuote.id, source: "demo",
        because: "Staged a draft quote because Ada asked what ceramic coating costs. Her Model Y is on file as a truck or SUV, and quotes always wait for your review.",
        inputs: { rule: "demo_seed", services: ["Ceramic Coating (Demo)"] },
      },
    ])
  )

  // --- Optional: push credits to the limit (P3 fail-closed) --------------
  let creditNote = "skipped (pass --fill-credits to test P3 fail-closed)"
  if (FILL_CREDITS) {
    must(
      "usage_events",
      await db.from("usage_events").insert({
        shop_id: shop.id, kind: "message", quantity: 1, credits: shop.credit_limit, ref_id: "smoke-fill",
      })
    )
    creditNote = `filled to limit (${shop.credit_limit} credits this period)`
  }

  // --- Report ------------------------------------------------------------
  console.log("✓ seeded:")
  console.log("    story: Ada Rivera (Demo) texted about ceramic coating; her Model Y is on file as Truck / SUV")
  console.log(`    pending: save the lead (${pendingLead.id}) and a draft quote (${pendingQuote.id}), each with a "why"`)
  console.log("            approving the quote creates a $700 DRAFT from the menu and sends nothing")
  console.log("            save the lead first: the draft is then linked to Ada's lead in the pipeline")
  console.log("    cast: Cy (quoted, then STOP), Bo (stale), Dee (on the bay today), Eli (booked tomorrow)")
  console.log("    menu: Ceramic Coating (Demo) $600 sedan / $700 truck-SUV, Full Interior Detail (Demo) $220 / $260")
  console.log("    governed agent: create live in /agents/build (no legacy row seeded)")
  console.log(`    credits: ${creditNote}\n`)
  console.log(`    times: in the shop's time zone, ${shopZone} (Eli: tomorrow 10:00 AM there); Home and Calendar show the same zone\n`)

  console.log("Walk the story (docs/demo/INVESTOR_DEMO_RUNBOOK.md):\n")
  console.log("  Home -> Needs your attention: each row says why and what Gradia proposes.")
  console.log("  Review the lead -> Open customer record (vehicle, past job, message) -> back -> Save the lead.")
  console.log("  /approvals -> the draft quote shows the menu price -> Create draft quote -> View result.")
  console.log("  The record shows the $700 draft, not sent. Activity and Home show what was created.\n")
  console.log("  P2 — /agents/build → create \"Ceramic quote recovery\" through")
  console.log("       Job, Schedule, Tools, Knowledge, Limits, Test and Activate.")
  console.log("       Add explicit STOP/opt-out stop conditions, save an immutable")
  console.log("       revision, then run its deterministic governance checks. The Test")
  console.log("       step does not inspect a live audience or score model quality.")
  console.log("       Activation stays blocked until exact-revision evidence and")
  console.log("       connector checks pass.\n")
  console.log("  P3 — requires FEATURES.paywall=true. With --fill-credits, open the")
  console.log("       governed agent you created and Run now → it should NOT fire ('credit limit")
  console.log("       reached'). Raise the limit in /settings → Usage to clear it.\n")
  console.log("Re-run anytime (it re-seeds cleanly); `--clean-only` to remove.")
}

main().catch((err) => {
  console.error("\nSeed failed:", err.message)
  process.exit(1)
})
