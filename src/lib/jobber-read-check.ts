/**
 * Owner-initiated, read-only probe of the connected Jobber account.
 * Answers one question: "does the stored Jobber token still read the
 * account we saved at connect time?"
 *
 * Deliberately narrow:
 *  - one GraphQL query, `account { id }`, on Jobber's existing endpoint and
 *    version header (shared with `@/lib/jobber`);
 *  - never refreshes or persists tokens, never writes to the provider;
 *  - never returns or logs the token or the response body — only a state,
 *    the HTTP status for logs, and (to the server action only) the account id;
 *  - bounded by a timeout that also covers reading the body;
 *  - "connected" only for a 2xx JSON object with no GraphQL errors and a
 *    non-empty string `data.account.id`. Anything else is a named non-green
 *    state.
 *
 * A pass is NOT proof that Gradia can create clients or requests in Jobber.
 */

import { JOBBER_API_VERSION, JOBBER_GRAPHQL_URL } from "@/lib/jobber"

export type JobberReadState =
  | "connected"
  | "no_shop"
  | "shop_changed"
  | "not_connected"
  | "token_expired"
  | "account_mismatch"
  | "connection_changed"
  | "permission_denied"
  | "provider_unavailable"
  | "timeout"
  | "graphql_error"
  | "invalid_response"
  | "check_failed"

export type JobberReadCheckResult = {
  state: JobberReadState
  /** Shop the check applied to (the active shop at the time of the call). */
  shopId: string | null
  shopName: string | null
  checkedAt: string
}

export const JOBBER_READ_TIMEOUT_MS = 8_000
export const JOBBER_READ_QUERY = "query { account { id } }"

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export type JobberProbeResult = {
  state: JobberReadState
  httpStatus: number | null
  /** Present only when state is "connected". Server-side use only. */
  accountId: string | null
}

/**
 * Returns the account id only for `{ data: { account: { id: string } } }`
 * with no GraphQL errors. Any `errors` value other than an empty array fails.
 */
export function parseJobberAccountPayload(
  parsed: unknown
): { state: "connected"; accountId: string } | { state: "graphql_error" | "invalid_response" } {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { state: "invalid_response" }
  }
  const root = parsed as { data?: unknown; errors?: unknown }
  if (root.errors !== undefined && !(Array.isArray(root.errors) && root.errors.length === 0)) {
    return { state: "graphql_error" }
  }
  const data = root.data
  if (!data || typeof data !== "object" || Array.isArray(data)) return { state: "invalid_response" }
  const account = (data as { account?: unknown }).account
  if (!account || typeof account !== "object" || Array.isArray(account)) {
    return { state: "invalid_response" }
  }
  const id = (account as { id?: unknown }).id
  if (typeof id !== "string" || !id.trim()) return { state: "invalid_response" }
  return { state: "connected", accountId: id }
}

export async function probeJobberAccountRead(
  accessToken: string,
  options: { timeoutMs?: number; fetchImpl?: FetchLike } = {}
): Promise<JobberProbeResult> {
  if (!accessToken) return { state: "not_connected", httpStatus: null, accountId: null }
  const timeoutMs = options.timeoutMs ?? JOBBER_READ_TIMEOUT_MS
  const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init))

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(JOBBER_GRAPHQL_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-JOBBER-GRAPHQL-VERSION": JOBBER_API_VERSION,
      },
      body: JSON.stringify({ query: JOBBER_READ_QUERY, variables: {} }),
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
    })
    if (!res.ok) {
      // Drain nothing: the error body may echo account details.
      try {
        await res.body?.cancel()
      } catch {
        // ignore
      }
      const state = res.status === 401 || res.status === 403 ? "permission_denied" : "provider_unavailable"
      return { state, httpStatus: res.status, accountId: null }
    }
    const text = await res.text()
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return { state: "invalid_response", httpStatus: res.status, accountId: null }
    }
    const out = parseJobberAccountPayload(parsed)
    return {
      state: out.state,
      httpStatus: res.status,
      accountId: out.state === "connected" ? out.accountId : null,
    }
  } catch {
    if (controller.signal.aborted) return { state: "timeout", httpStatus: null, accountId: null }
    return { state: "provider_unavailable", httpStatus: null, accountId: null }
  } finally {
    clearTimeout(timer)
  }
}
