import { createHmac } from "node:crypto"

/**
 * Meta Graph provider seam for Lead Ads — the only module that talks to Meta.
 * It connects a page, checks its lead subscription and reads one lead. It has
 * no campaign, ad, post or messaging call, and none may be added here.
 *
 * Egress: these calls use the runtime's global fetch, so a deployment-wide
 * proxy freeze blocks them like every other provider. META_GRAPH_API_BASE is the
 * per-provider freeze/fixture override, matching the other providers.
 *
 * Tokens travel in the Authorization header or a POST body, never in a URL, and
 * no Meta response text reaches a log or an error message.
 *
 * Docs (checked 2026-12-11): marketing-api/guides/lead-ads/quickstart/
 * webhooks-integration and lead-ads/retrieving on developers.facebook.com.
 */
const VERSION = "v27.0"
const TIMEOUT_MS = 8_000
const MAX_PAGE_LISTS = 5

/** The permissions Meta's lead webhook and retrieval guides list. */
export const META_LEAD_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_metadata",
  "pages_manage_ads",
  "ads_management",
  "leads_retrieval",
] as const

export type MetaGraphFailure = "not_configured" | "unreachable" | "denied" | "rejected" | "malformed"

export class MetaGraphError extends Error {
  constructor(readonly kind: MetaGraphFailure) {
    super(`Meta request failed: ${kind}`)
    this.name = "MetaGraphError"
  }
}

export type MetaPage = { id: string; name: string; token: string; canAdvertise: boolean }
export type MetaLead = { id: string; formId: string | null; fields: { name: string; values: string[] }[] }

const env = (name: string) => process.env[name]?.trim() || null

function app(): { id: string; secret: string } {
  const id = env("META_APP_ID")
  const secret = env("META_APP_SECRET")
  if (!id || !secret) throw new MetaGraphError("not_configured")
  return { id, secret }
}

/** A Facebook Login for Business configuration replaces the scope list when the app uses one. */
export function metaAuthorizeUrl(input: { redirectUri: string; state: string }): string {
  const config = env("META_LOGIN_CONFIG_ID")
  const params = new URLSearchParams({
    client_id: app().id,
    redirect_uri: input.redirectUri,
    state: input.state,
    response_type: "code",
    ...(config ? { config_id: config } : { scope: META_LEAD_SCOPES.join(",") }),
  })
  return `https://www.facebook.com/${VERSION}/dialog/oauth?${params}`
}

type Json = Record<string, unknown>
const record = (value: unknown): Json | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null

async function call(
  method: "GET" | "POST" | "DELETE",
  path: string,
  params: Record<string, string>,
  token: string | null,
): Promise<Json> {
  const base = env("META_GRAPH_API_BASE") ?? `https://graph.facebook.com/${VERSION}`
  const query = new URLSearchParams(params)
  if (token) query.set("appsecret_proof", createHmac("sha256", app().secret).update(token).digest("hex"))
  const post = method === "POST"
  let response: Response
  let body: unknown
  try {
    response = await fetch(`${base}/${path}${post || query.size === 0 ? "" : `?${query}`}`, {
      method,
      headers: {
        Accept: "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(post ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      },
      ...(post ? { body: query.toString() } : {}),
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    body = await response.json().catch(() => null)
  } catch {
    throw new MetaGraphError("unreachable")
  }
  const parsed = record(body)
  if (!response.ok || record(parsed?.error)) {
    const code = record(parsed?.error)?.code
    // 190 is a dead token; 10 and 200-299 are missing permissions.
    const denied = response.status === 401 || code === 190 || code === 10 || (typeof code === "number" && code >= 200 && code < 300)
    throw new MetaGraphError(denied ? "denied" : "rejected")
  }
  if (!parsed) throw new MetaGraphError("malformed")
  return parsed
}

const graphId = (value: unknown): string | null => {
  const text = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value
  return typeof text === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(text) ? text : null
}

/** Code → short-lived → long-lived user token. Page tokens derived from it do not expire on a clock. */
export async function exchangeMetaCode(input: { code: string; redirectUri: string }): Promise<string> {
  const { id, secret } = app()
  const read = (body: Json) => {
    if (typeof body.access_token !== "string" || !body.access_token) throw new MetaGraphError("malformed")
    return body.access_token
  }
  const short = read(await call("POST", "oauth/access_token", {
    client_id: id, client_secret: secret, redirect_uri: input.redirectUri, code: input.code,
  }, null))
  return read(await call("POST", "oauth/access_token", {
    grant_type: "fb_exchange_token", client_id: id, client_secret: secret, fb_exchange_token: short,
  }, null))
}

export async function listMetaPages(userToken: string): Promise<MetaPage[]> {
  const pages: MetaPage[] = []
  let after: string | null = null
  for (let i = 0; i < MAX_PAGE_LISTS; i++) {
    const body: Json = await call("GET", "me/accounts", {
      fields: "id,name,access_token,tasks", limit: "100", ...(after ? { after } : {}),
    }, userToken)
    if (!Array.isArray(body.data)) throw new MetaGraphError("malformed")
    for (const value of body.data) {
      const row = record(value)
      const id = graphId(row?.id)
      if (!row || !id || typeof row.access_token !== "string" || !row.access_token) continue
      pages.push({
        id,
        name: (typeof row.name === "string" && row.name.trim().slice(0, 200)) || "Untitled page",
        token: row.access_token,
        canAdvertise: Array.isArray(row.tasks) && row.tasks.includes("ADVERTISE"),
      })
    }
    // Follow the cursor, not paging.next: that URL carries the token.
    const paging = record(body.paging)
    const cursor = record(paging?.cursors)?.after
    if (!paging?.next || typeof cursor !== "string" || !cursor) break
    after = cursor
  }
  return pages
}

/** Subscribes this app to the page's new leads, then asks Meta whether it took. */
export async function subscribeMetaLeads(page: { id: string; token: string }): Promise<boolean> {
  const path = `${encodeURIComponent(page.id)}/subscribed_apps`
  await call("POST", path, { subscribed_fields: "leadgen" }, page.token)
  const body = await call("GET", path, { fields: "id,subscribed_fields" }, page.token)
  if (!Array.isArray(body.data)) throw new MetaGraphError("malformed")
  return body.data.some((value) => {
    const row = record(value)
    return graphId(row?.id) === app().id && Array.isArray(row?.subscribed_fields) && row.subscribed_fields.includes("leadgen")
  })
}

export async function unsubscribeMetaLeads(page: { id: string; token: string }): Promise<void> {
  await call("DELETE", `${encodeURIComponent(page.id)}/subscribed_apps`, {}, page.token)
}

export async function fetchMetaLead(leadgenId: string, pageToken: string): Promise<MetaLead> {
  const body = await call("GET", encodeURIComponent(leadgenId), { fields: "id,form_id,field_data" }, pageToken)
  const id = graphId(body.id)
  if (!id || !Array.isArray(body.field_data)) throw new MetaGraphError("malformed")
  const fields = body.field_data.flatMap((value) => {
    const row = record(value)
    if (typeof row?.name !== "string" || !Array.isArray(row.values)) return []
    return [{ name: row.name, values: row.values.filter((v): v is string => typeof v === "string") }]
  })
  return { id, formId: graphId(body.form_id), fields }
}
