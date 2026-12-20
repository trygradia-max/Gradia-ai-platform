"use server"

import { revalidatePath } from "next/cache"

import { requireShop, requireUser } from "@/lib/shop"
import { createClient } from "@/lib/supabase/server"

/**
 * Demo-data hygiene (fix-pass 2026-07-13, P2). seed:smoke rows carry
 * explicit demo markers (SMOKE: names, [smoke-seed] notes, smoke metadata,
 * source='demo'); this deletes EXACTLY those rows, plus rows linked to a demo
 * customer (the lead and jobs a demo approval created), and nothing else — the
 * founder's real pipeline stays untouched. Owner-confirmed, shop-scoped,
 * RLS-bound (runs as the owner's session).
 *
 * A demo can also send one real inquiry through the shop's public website form.
 * Those rows cannot be deleted by any table grant, so the last step asks the
 * owner-only `clear_demo_website_inquiries` function. It removes an inquiry only
 * when every contact on it is reserved and fictional (555-0000-xxxx, @example.com)
 * and nothing real hangs off it; anything else is kept and counted.
 */

export type ClearDemoResult =
  | {
      ok: true
      deleted: Record<string, number>
      /** Inquiries that look like demo but hang off a real customer or lead: kept. */
      keptInquiries: number
      /** Website inquiries could not be checked; everything else was cleared. */
      inquiriesUnchecked?: true
    }
  | { ok: false; error: string }

export async function clearDemoData(): Promise<ClearDemoResult> {
  await requireUser()
  const shop = await requireShop()
  const supabase = await createClient()

  const deleted: Record<string, number> = {}

  // Customers the seed created. A lead or job linked to one of them is demo work
  // too; deleting the customer would otherwise leave it behind unlinked.
  const { data: demoCustomers, error: demoErr } = await supabase
    .from("customers")
    .select("id")
    .eq("shop_id", shop.id)
    .or("name.like.SMOKE:%,source.eq.demo")
  if (demoErr) return { ok: false, error: "Demo rows could not be identified. Nothing was removed." }
  const demoIds = ((demoCustomers as { id: string }[] | null) ?? []).map((c) => c.id)

  // Leads the demo owns: marked ones, and any lead on a demo customer (including the
  // one a demo inquiry created). Read before the deletes so cards naming them can go too.
  const { data: demoLeads, error: demoLeadErr } = await supabase
    .from("leads")
    .select("id")
    .eq("shop_id", shop.id)
    .or(["customer_name.like.SMOKE:%", "source.eq.demo", ...(demoIds.length ? [`customer_id.in.(${demoIds.join(",")})`] : [])].join(","))
  if (demoLeadErr) return { ok: false, error: "Demo rows could not be identified. Nothing was removed." }
  const demoLeadIds = ((demoLeads as { id: string }[] | null) ?? []).map((l) => l.id)

  // Order matters for FKs; customers cascade vehicles/quotes/interactions.
  const steps: { table: string; run: () => PromiseLike<{ count: number | null; error: { message: string } | null }> }[] = [
    {
      table: "pending_actions",
      run: () =>
        supabase
          .from("pending_actions")
          .delete({ count: "exact" })
          .eq("shop_id", shop.id)
          .eq("payload->>smoke", "true"),
    },
    // Cards that name a demo lead or customer (a booking prepared from a demo lead).
    ...(demoLeadIds.length
      ? [{
          table: "pending_actions",
          run: () =>
            supabase.from("pending_actions").delete({ count: "exact" }).eq("shop_id", shop.id).in("payload->>lead_id", demoLeadIds),
        }]
      : []),
    ...(demoIds.length
      ? [{
          table: "pending_actions",
          run: () =>
            supabase.from("pending_actions").delete({ count: "exact" }).eq("shop_id", shop.id).in("payload->>customer_id", demoIds),
        }]
      : []),
    {
      table: "appointments",
      run: () =>
        supabase
          .from("appointments")
          .delete({ count: "exact" })
          .eq("shop_id", shop.id)
          .eq("internal_note", "[smoke-seed]"),
    },
    {
      table: "appointments",
      run: () =>
        supabase
          .from("appointments")
          .delete({ count: "exact" })
          .eq("shop_id", shop.id)
          .in("customer_id", demoIds),
    },
    {
      table: "quotes",
      run: () =>
        supabase
          .from("quotes")
          .delete({ count: "exact" })
          .eq("shop_id", shop.id)
          .eq("internal_note", "[smoke-seed]"),
    },
    {
      table: "leads",
      run: () =>
        supabase
          .from("leads")
          .delete({ count: "exact" })
          .eq("shop_id", shop.id)
          .or("customer_name.like.SMOKE:%,source.eq.demo"),
    },
    {
      table: "leads",
      run: () =>
        supabase
          .from("leads")
          .delete({ count: "exact" })
          .eq("shop_id", shop.id)
          .in("customer_id", demoIds),
    },
    {
      table: "interactions",
      run: () =>
        supabase
          .from("interactions")
          .delete({ count: "exact" })
          .eq("shop_id", shop.id)
          .eq("metadata->>smoke", "true"),
    },
    {
      table: "custom_agents",
      run: () =>
        supabase
          .from("custom_agents")
          .delete({ count: "exact" })
          .eq("shop_id", shop.id)
          .like("name", "SMOKE:%"),
    },
    {
      table: "customers",
      run: () =>
        supabase
          .from("customers")
          .delete({ count: "exact" })
          .eq("shop_id", shop.id)
          .or("name.like.SMOKE:%,source.eq.demo"),
    },
    {
      table: "services",
      run: () =>
        supabase
          .from("services")
          .delete({ count: "exact" })
          .eq("shop_id", shop.id)
          .like("name", "SMOKE:%"),
    },
    {
      table: "services",
      run: () =>
        supabase
          .from("services")
          .delete({ count: "exact" })
          .eq("shop_id", shop.id)
          .like("description", "%[smoke-seed]%"),
    },
  ]

  for (const step of steps) {
    const { count: n, error } = await step.run()
    if (error) {
      // Pre-migration tables (quotes) just skip — never block the sweep.
      console.warn(`[demo-data] ${step.table} skipped:`, error.message)
      continue
    }
    if (n && n > 0) deleted[step.table] = (deleted[step.table] ?? 0) + n
  }

  // Last, so the customers and leads above are already gone and the owner-only function
  // sees only what is left. A failure here never undoes the rest and is reported.
  let keptInquiries = 0
  let inquiriesUnchecked = false
  const inquiries = await supabase.rpc("clear_demo_website_inquiries", { p_shop: shop.id })
  const outcome = inquiries.data as { removed?: unknown; kept?: unknown } | null
  if (inquiries.error || typeof outcome?.removed !== "number" || typeof outcome?.kept !== "number") {
    console.warn("[demo-data] website inquiries not checked")
    inquiriesUnchecked = true
  } else {
    if (outcome.removed > 0) deleted.website_inquiries = outcome.removed
    keptInquiries = outcome.kept
  }

  revalidatePath("/dashboard")
  revalidatePath("/customers")
  revalidatePath("/calendar")
  revalidatePath("/intake")
  return { ok: true, deleted, keptInquiries, ...(inquiriesUnchecked ? { inquiriesUnchecked: true as const } : {}) }
}
