/**
 * Owner-initiated, read-only probe of the connected Google Calendar
 * (via Aurinko). Answers one question: "can Gradia read the primary
 * calendar right now?"
 *
 * Deliberately narrow:
 *  - one read request for a short window on the "primary" calendar, using
 *    the same range contract availability uses (`listCalendarEvents`), so
 *    a pass reflects the read path bookings depend on;
 *  - never refreshes or persists tokens, never writes to the provider;
 *  - never returns, stores or logs event contents — only a state and,
 *    for logs, the HTTP status;
 *  - bounded by a timeout that also covers reading the body;
 *  - "readable" only for a 2xx JSON object with a `records` array of
 *    objects. Anything else is a named non-green state.
 *
 * A readable calendar is NOT proof that Gradia can create events, that a
 * slot is free, or that a live booking will succeed.
 */

export type CalendarReadState =
  | "readable"
  | "no_shop"
  | "shop_changed"
  | "not_connected"
  | "token_expired"
  | "permission_denied"
  | "calendar_not_found"
  | "provider_unavailable"
  | "timeout"
  | "invalid_response"
  | "check_failed"

export type CalendarReadCheckResult = {
  state: CalendarReadState
  /** Shop the check applied to (the active shop at the time of the call). */
  shopId: string | null
  shopName: string | null
  checkedAt: string
}

export const CALENDAR_READ_TIMEOUT_MS = 8_000
/** Short look-ahead window: enough to exercise the range read, small payload. */
export const CALENDAR_READ_WINDOW_MS = 24 * 60 * 60 * 1000

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

function apiBase(): string {
  // Mirrors the module-private base in `@/lib/aurinko` (env-overridable for tests).
  return process.env.AURINKO_API_BASE?.trim() || "https://api.aurinko.io/v1"
}

export function classifyCalendarReadStatus(status: number): CalendarReadState {
  if (status === 401 || status === 403) return "permission_denied"
  if (status === 404) return "calendar_not_found"
  return "provider_unavailable"
}

/** True only for `{ records: object[] }`. Contents are never inspected further. */
export function isReadablePayload(parsed: unknown): boolean {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false
  const records = (parsed as { records?: unknown }).records
  if (!Array.isArray(records)) return false
  return records.every((r) => r !== null && typeof r === "object" && !Array.isArray(r))
}

export async function probePrimaryCalendarRead(
  accessToken: string,
  options: {
    now?: Date
    timeoutMs?: number
    fetchImpl?: FetchLike
  } = {}
): Promise<{ state: CalendarReadState; httpStatus: number | null }> {
  if (!accessToken) return { state: "not_connected", httpStatus: null }
  const now = options.now ?? new Date()
  const timeoutMs = options.timeoutMs ?? CALENDAR_READ_TIMEOUT_MS
  const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init))

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(`${apiBase()}/calendars/primary/events/range`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        timeMin: now.toISOString(),
        timeMax: new Date(now.getTime() + CALENDAR_READ_WINDOW_MS).toISOString(),
      }),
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
      return { state: classifyCalendarReadStatus(res.status), httpStatus: res.status }
    }
    const text = await res.text()
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return { state: "invalid_response", httpStatus: res.status }
    }
    return {
      state: isReadablePayload(parsed) ? "readable" : "invalid_response",
      httpStatus: res.status,
    }
  } catch {
    if (controller.signal.aborted) return { state: "timeout", httpStatus: null }
    return { state: "provider_unavailable", httpStatus: null }
  } finally {
    clearTimeout(timer)
  }
}
