import { createServiceClient } from "@/lib/supabase/service"
import { redeemCode, zapierApp } from "@/lib/zapier/connect"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

const reply = (body: unknown, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } })

/** The last step of "Allow": Zapier trades its one-time code for this shop's key. */
export async function POST(request: Request) {
  if (!zapierApp()) return reply({ error: "temporarily_unavailable" }, 404)
  const raw = await request.text().catch(() => "")
  if (raw.length > 4096) return reply({ error: "invalid_request" }, 400)
  try {
    const key = await redeemCode(createServiceClient(), Object.fromEntries(new URLSearchParams(raw)))
    return key ? reply({ access_token: key, token_type: "Bearer" }, 200) : reply({ error: "invalid_grant" }, 400)
  } catch {
    console.error("[zapier] sign-in could not be finished")
    return reply({ error: "temporarily_unavailable" }, 503)
  }
}
