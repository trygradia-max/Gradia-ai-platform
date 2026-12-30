import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"

import { describe, expect, it } from "vitest"

import { forShop } from "@/lib/supabase/for-shop"

/**
 * P0-011 — tenant-scoping regression locks.
 *
 * 1. CLAIM CALL SITES: every executeApproval / executeRejection /
 *    markEditRequested call in src passes an explicit shopId argument.
 *    TypeScript already enforces arity; this scan catches the failure mode
 *    the compiler can't — someone passing the PENDING id twice or a decider
 *    object in the shop slot reads fine to tsc if the types line up wrong
 *    in a refactor. The scan asserts the 3rd argument is not an object
 *    literal (deciders are `{ … }`; shop ids are identifiers/strings).
 *
 * 2. SERVICE-ROLE IMPORTER INVENTORY: importing createServiceClient means
 *    RLS is bypassed and tenant scoping is on the author. New importers must
 *    be added here DELIBERATELY — the failure message routes the author to
 *    the P0-011 sweep discipline. This is a review-visibility mechanism,
 *    not a style rule: the list is expected to change; changing it silently
 *    is what this test prevents.
 */

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry)
    const st = statSync(p)
    if (st.isDirectory()) out.push(...walk(p))
    else if (/\.(ts|tsx)$/.test(entry)) out.push(p)
  }
  return out
}

const SRC = walk("src")

describe("claim call sites pass an explicit shop id (C-2 lock)", () => {
  it("no executeApproval/executeRejection/markEditRequested call puts a decider in the shop slot", () => {
    const offenders: string[] = []
    for (const file of SRC) {
      const source = readFileSync(file, "utf8")
      if (!/execute(Approval|Rejection)\(|markEditRequested\(/.test(source)) {
        continue
      }
      // Collapse whitespace so multi-line calls scan as one line.
      const flat = source.replace(/\s+/g, " ")
      for (const match of flat.matchAll(
        /(?:executeApproval|executeRejection|markEditRequested)\(\s*[^,()]+,\s*[^,()]+,\s*(\{)/g
      )) {
        offenders.push(`${file}: 3rd argument is an object — expected a trusted shopId`)
        void match
      }
    }
    expect(offenders).toEqual([])
  })
})

describe("service-role importer inventory (sweep visibility)", () => {
  // The P0-011 sweep classified every file below (completion report table).
  // Adding an importer? Scope every tenant-owned query per the sweep rules
  // (trusted server-side shop resolution; no bare-id mutations; forShop
  // where it fits) and add the file here in the same PR.
  const REVIEWED_IMPORTERS = new Set([
    // A shop's Zapier connection. The shop is the one the presented key was made for (app_connections, by digest);
    // no shop id is read from the request, and every query in src/lib/zapier is scoped to that shop.
    "src/app/api/zapier/[resource]/route.ts",
    // Zapier's one-time code for that key. Reaches only redeem_app_connection, which re-checks the code, its
    // challenge, its return address and that the same person still owns the shop.
    "src/app/api/zapier/token/route.ts",
    // Gradia-wide spend totals and alert bookkeeping. Reads no shop's customers and writes no shop row.
    "src/lib/platform-limits.ts",
    // The owner's Playbook. The shop comes from requireShop(); the service client only removes that shop's answered
    // suggestions, starts a read of its own calendar and counts its menu-reader spend.
    "src/app/actions/playbook.ts",
    "src/app/actions/a2p.ts",
    // Commercial billing (PR C, sandbox only). The shop and actor are resolved
    // server-side from the signed-in session (requireShop/requireUser), never from
    // input. The service client is used ONLY to call the commercial_checkout_*
    // writer functions, which re-verify in the database that the named actor is a
    // live, active owner of that exact shop; it has no direct table write grant.
    "src/app/actions/commercial-billing.ts",
    // Signed PLATFORM commercial webhook (PR E1, sandbox only). The route has NO tenant input: it verifies the raw-body
    // signature first, then makes ONE call to commercial_webhook_ingest, which resolves the tenant inside the database
    // only from server-held bindings (bound customer, known subscription, own Checkout attempt). The service client has
    // no table write grant; the function is service-role only and takes no shop id.
    "src/app/api/stripe/commercial-webhook/route.ts",
    // First-agent-activation seam wiring. Same authority model as above: the service
    // client is created lazily and only after the existing-gate and active-agent
    // checks pass, and it reaches nothing but the owner-verified Checkout writers.
    "src/app/actions/custom-agents.ts",
    // Agent OS definition revisions (Build 1). The actor and shop come only from the
    // session (requireUser/requireShop); the service client reaches nothing but the
    // service-only agent_definition_* commands (each re-verifies a LIVE OWNER of that exact
    // shop in the database) and tenant-filtered reads. It has no direct table write grant.
    "src/app/actions/agent-definitions.ts",
    // Call Copilot "Prepare proposals" (owner's explicit request only). The member comes from requireUser and the shop
    // from getOptionalShop (the owner's own shop), never from input; the input schema admits only a call id. The service
    // client is created only after that and after the approved extractor is available. It reaches only service-only
    // call_copilot_* functions keyed by that shop id (the evidence, transcript, claim and record functions re-verify the
    // member there with call_copilot_actor_ok; finish accepts only the claiming member), the forShop-scoped CRM snapshot
    // and the shop's own time zone. It writes no table directly.
    "src/app/actions/call-copilot-prepare.ts",
    // Channel readiness. Read-only. The shop is resolved server-side by
    // requireShop (the signed-in owner's shop); the service client is used
    // only afterwards, because meta_lead_page_bindings is service-role only,
    // and loadChannelReadiness scopes both reads to that shop id.
    "src/app/actions/channel-readiness.ts",
    // Delegated manager message approval. The service client is handed to
    // executeApproval only as the execution client: the claim runs first on
    // the manager's own session (claim_delegated_message proves the live
    // grant in that shop and binds the reviewed message), and the executors
    // scope every query to the shop id returned by that claim. The client is
    // never used to authorize, and a refused claim never touches it.
    "src/app/actions/delegated-approvals.ts",
    "src/app/actions/jobs.ts",
    // Meta Lead Ads connection. The shop comes only from requireShop (or, for the intake retry, must be one of the
    // person's own shops). Every row read or write filters by that shop id, except one read of meta_lead_page_bindings
    // by page id: it returns only the bound shop id, to refuse a page another shop holds. Tokens are never returned.
    "src/app/actions/meta-lead-ads.ts",
    "src/app/actions/payments.ts",
    "src/app/actions/quote-response.ts",
    // The unsubscribe link in a follow-up email. The message's own random id is the only input;
    // stop_marketing_email reads the shop and address from that approved record in the database.
    "src/app/actions/unsubscribe.ts",
    // A shop's public inquiry page. public_lead_page takes the form's random id and Gradia's own address,
    // and returns the shop's name and menu names only while the owner has the page on. No table reads.
    "src/app/l/[formId]/page.tsx",
    // I1: shops.twilio_phone_number is server-written. saveTwilioNumber and
    // disconnectSms write it with the service role, scoped to the shop id
    // getOptionalShop returned (a shop this user owns); the number itself is
    // checked against the shop's own account first (shop-texting-number.ts).
    "src/app/actions/shop.ts",
    // Security audit #2/#5/#8 (shops_protected_columns_guard): billing, voice-enforcement
    // and Gradia/Twilio identity columns on shops are server-written. These owner
    // actions and routes authorize with requireShop()/getOptionalShop() (a shop this
    // user owns), then write ONLY those columns with the service role, scoped by that
    // shop id: stripe-connect.ts and the two Connect routes (stripe_account_id,
    // stripe_charges_enabled), shop.ts disconnectStripe, voice-builder.ts
    // saveVoiceMinutesBudget (voice_minutes_budget, value validated first).
    "src/app/actions/stripe-connect.ts",
    "src/app/actions/twilio-provision.ts",
    "src/app/actions/voice-builder.ts",
    "src/app/api/admin/margin-report/route.ts",
    "src/app/api/aurinko/webhook/route.ts",
    // P0-012: public uptime endpoint — one fixed service-role read of
    // cron_heartbeats (no request input, no tenant data in the response).
    "src/app/api/health/route.ts",
    // Meta Lead Ads intake. The shop id is the unique page binding.
    // The webhook body cannot name the tenant. Signature is checked first.
    // record_lead_intake is service-role only and rechecks the shop row.
    "src/app/api/intake/meta-lead-ads/route.ts",
    // Website form intake. The shop id is the signed-in owner's active shop.
    // A body shop_id that does not match is refused before the write.
    // record_lead_intake is service-role only and rechecks the shop row.
    "src/app/api/intake/website-form/route.ts",
  // Tenant comes only from the owner-configured form; RPC rechecks binding atomically.
  "src/app/api/intake/public-form/[formId]/route.ts",
    "src/app/api/cron/agents/route.ts",
    "src/app/api/cron/automations/route.ts",
    // PR F2 commercial billing worker: cross-shop by design like the crons; every item is bound to its own shop by the
    // database row it claims (settlement line / adjustment). The request names no tenant. Disabled unless enabled.
    "src/app/api/cron/commercial-billing/route.ts",
    "src/app/api/cron/no-show-ladder/route.ts",
    // P0-005A: tenant-blind by spec — its only query is the service-role
    // prune_provider_events RPC (time/status keyed, reads no request input).
    "src/app/api/cron/provider-events-prune/route.ts",
    // Held A2P reconciler (off by default, not scheduled). Cross-shop by design
    // like the crons: it lists due registrations, then every read and write is
    // scoped to one shop_id, and each provider call uses that shop's own
    // subaccount (syncA2pStatus).
    "src/app/api/internal/a2p-reconcile/route.ts",
    "src/app/api/cron/reconcile/route.ts",
    "src/app/api/cron/recovery-retention/route.ts",
    "src/app/api/cron/reminders/route.ts",
    "src/app/api/cron/roi-receipt/route.ts",
    "src/app/api/cron/voice-sync/route.ts",
    "src/app/api/mcp/route.ts",
    "src/app/api/recovery/import/[jobId]/extract/route.ts",
    "src/app/api/recovery/import/route.ts",
    // Same audit #2 rule as stripe-connect.ts above: shop id from requireShop().
    "src/app/api/stripe/connect/return/route.ts",
    "src/app/api/stripe/connect/start/route.ts",
    "src/app/api/stripe/webhook/route.ts",
    "src/app/api/twilio/a2p/status/route.ts",
    "src/app/api/twilio/sms/route.ts",
    "src/app/api/twilio/sms/status/route.ts",
    "src/app/api/vapi/webhook/route.ts",
    "src/lib/agent-events.ts",
    // P0-012: cron wrapper — writes cron_heartbeats by cron name only.
    "src/lib/cron-run.ts",
    "src/lib/credits.ts",
    // Public quote page: the unguessable token selects one quote, and every other read is
    // by that quote's shop_id. Returns start times and a zone, never what fills the calendar.
    "src/lib/data/quote-times.ts",
    "src/lib/mcp/auth.ts",
    "src/lib/rate-limit.ts",
    "src/lib/supabase/service.ts",
    // Audit finding #6: test-call guard. Every read is by explicit shop id AND owner_id (the
    // session user); the claim RPC is service-role only and re-scopes by both.
    "src/lib/voice-test-call.ts",
  ])

  it("every createServiceClient importer is on the reviewed list", () => {
    const current = SRC.filter((f) =>
      readFileSync(f, "utf8").includes("createServiceClient")
    ).map((f) => f.replace(/\\/g, "/"))

    const unreviewed = current.filter((f) => !REVIEWED_IMPORTERS.has(f))
    expect(
      unreviewed,
      `New service-role importer(s) — the service client bypasses RLS. ` +
        `Scope every tenant-owned query (P0-011 sweep rules / ADR-003 forShop) ` +
        `and add the file to REVIEWED_IMPORTERS in the same PR.`
    ).toEqual([])

    // Stale entries rot the list's meaning — prune removed files too.
    const gone = [...REVIEWED_IMPORTERS].filter((f) => !current.includes(f))
    expect(gone, "Remove deleted files from REVIEWED_IMPORTERS").toEqual([])
  })
})

describe("forShop facade (ADR-003 design proof)", () => {
  it("refuses construction without a shop id (fail closed)", () => {
    expect(() =>
      forShop({} as never, "")
    ).toThrowError(/requires a non-empty trusted shopId/)
  })

  it("stamps the authorized shop over a forged shop_id on update (cannot re-tenant)", () => {
    const captured: Record<string, unknown>[] = []
    const builder = {
      eq: () => builder,
    }
    const client = {
      from: () => ({
        update: (values: Record<string, unknown>) => {
          captured.push(values)
          return builder
        },
      }),
    }
    forShop(client as never, "shop-A").update("leads", {
      status: "lost",
      shop_id: "shop-B", // forged — must lose, or the row MOVES tenants
    })
    expect(captured[0].shop_id).toBe("shop-A")
    expect(captured[0].status).toBe("lost")
  })

  it("stamps the authorized shop over a forged shop_id on insert", () => {
    const captured: Record<string, unknown>[] = []
    const client = {
      from: () => ({
        insert: (rows: Record<string, unknown>) => {
          captured.push(rows)
          return { ok: true }
        },
      }),
    }
    forShop(client as never, "shop-A").insert("leads", {
      customer_name: "Mallory",
      shop_id: "shop-B", // forged — must lose
    })
    expect(captured[0].shop_id).toBe("shop-A")
  })

  it("applies the shop predicate on update/delete/select by construction", () => {
    const eqCalls: Array<[string, unknown]> = []
    const builder = {
      eq: (col: string, val: unknown) => {
        eqCalls.push([col, val])
        return builder
      },
    }
    const client = {
      from: () => ({
        update: () => builder,
        delete: () => builder,
        select: () => builder,
      }),
    }
    const db = forShop(client as never, "shop-A")
    db.update("import_jobs", { status: "failed" })
    db.delete("services")
    db.select("leads")
    expect(eqCalls).toEqual([
      ["shop_id", "shop-A"],
      ["shop_id", "shop-A"],
      ["shop_id", "shop-A"],
    ])
  })
})
