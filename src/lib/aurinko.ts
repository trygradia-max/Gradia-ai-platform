/**
 * Aurinko API client (server-only).
 *
 * Aurinko is a unified email API — they handle the Gmail/Outlook OAuth
 * dance and give us one webhook stream for inbound messages. The flow:
 *
 *   1. /api/aurinko/auth/start redirects the user to Aurinko's hosted
 *      authorize page with our client credentials and a state nonce.
 *   2. Aurinko sends the user through Gmail OAuth, then redirects to
 *      /api/aurinko/auth/callback?code=...&state=...
 *   3. The callback exchanges the code for an account access token,
 *      reads the account info, and creates a /email/messages
 *      subscription pointed at /api/aurinko/webhook.
 *   4. When new mail arrives, Aurinko POSTs to our webhook with the
 *      message ID. We fetch the message and route it through the HITL
 *      lead-capture flow.
 *
 * Docs: https://docs.aurinko.io
 */

import { createHmac, timingSafeEqual } from "node:crypto"
import { GOOGLE_SCOPES } from "@/lib/google-access"
import type { SupabaseClient } from "@supabase/supabase-js"

import { encryptSecret, tryDecryptSecret } from "@/lib/crypto"
import type { ShopRow } from "@/lib/types/database"

// Env-overridable so tests can point the executor at a mock server.
const AURINKO_API_BASE =
  process.env.AURINKO_API_BASE?.trim() || "https://api.aurinko.io/v1"
const REFRESH_BUFFER_MS = 60 * 1000 // refresh when within 60s of expiry

export class AurinkoError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
    this.name = "AurinkoError"
  }
}

function clientCredentials(): { clientId: string; clientSecret: string } {
  const clientId = process.env.AURINKO_CLIENT_ID?.trim()
  const clientSecret = process.env.AURINKO_CLIENT_SECRET?.trim()
  if (!clientId || !clientSecret) {
    throw new Error(
      "Missing AURINKO_CLIENT_ID or AURINKO_CLIENT_SECRET"
    )
  }
  return { clientId, clientSecret }
}

function basicAuthHeader(): string {
  const { clientId, clientSecret } = clientCredentials()
  return "Basic " + Buffer.from(`${clientId}:${clientSecret}`).toString("base64")
}

/**
 * Builds the hosted authorize URL. The user gets redirected here from
 * /api/aurinko/auth/start; Aurinko owns the Gmail OAuth UI itself.
 */
/**
 * Default scope set — covers inbound email, outbound email, and full
 * calendar access. Existing shops that connected before Calendar
 * support shipped will need to disconnect + reconnect to grant the
 * new scopes.
 */
const DEFAULT_SCOPES = GOOGLE_SCOPES.calendar_and_mail

export function buildAuthorizeUrl(input: {
  returnUrl: string
  state: string
  serviceType?: string
  scopes?: string
}): string {
  const { clientId } = clientCredentials()
  const params = new URLSearchParams({
    clientId,
    serviceType: input.serviceType ?? "Google",
    scopes: input.scopes ?? DEFAULT_SCOPES,
    responseType: "code",
    returnUrl: input.returnUrl,
    state: input.state,
  })
  return `${AURINKO_API_BASE}/auth/authorize?${params.toString()}`
}

export type AurinkoTokenResponse = {
  accountId: number
  accessToken: string
  /** Absolute ISO expiry, or null when Aurinko didn't supply one. */
  expiresAt: string | null
}

function readExpiry(parsed: unknown): string | null {
  const obj = parsed as { expiresIn?: unknown; expires_in?: unknown }
  const seconds =
    typeof obj.expiresIn === "number"
      ? obj.expiresIn
      : typeof obj.expires_in === "number"
        ? obj.expires_in
        : null
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) {
    return null
  }
  return new Date(Date.now() + seconds * 1000).toISOString()
}

/**
 * Exchanges the authorization code for an account access token.
 * Endpoint: POST /v1/auth/token/{code} with Basic auth (clientId:secret).
 */
export async function exchangeAuthCode(code: string): Promise<AurinkoTokenResponse> {
  const res = await fetch(`${AURINKO_API_BASE}/auth/token/${encodeURIComponent(code)}`, {
    method: "POST",
    headers: {
      Authorization: basicAuthHeader(),
      Accept: "application/json",
    },
  })

  const body = await res.text()
  if (!res.ok) {
    throw new AurinkoError(res.status, `Token exchange failed: ${body.slice(0, 200)}`)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    throw new AurinkoError(500, "Token exchange returned non-JSON")
  }

  const obj = parsed as { accountId?: unknown; accessToken?: unknown }
  if (typeof obj.accountId !== "number" || typeof obj.accessToken !== "string") {
    throw new AurinkoError(500, "Token exchange missing accountId or accessToken")
  }

  return {
    accountId: obj.accountId,
    accessToken: obj.accessToken,
    expiresAt: readExpiry(parsed),
  }
}

/**
 * Refreshes the access token for a previously-linked Aurinko account.
 * Endpoint: POST /v1/auth/accessToken/{accountId} with the same Basic
 * auth we use for code exchange. Aurinko's model is "app credentials
 * + accountId = authority to mint a new token for that linked
 * account" — no separate refresh_token to track.
 */
export async function refreshAccessToken(
  accountId: number
): Promise<{ accessToken: string; expiresAt: string | null }> {
  const res = await fetch(
    `${AURINKO_API_BASE}/auth/accessToken/${accountId}`,
    {
      method: "POST",
      headers: {
        Authorization: basicAuthHeader(),
        Accept: "application/json",
      },
    }
  )
  const body = await res.text()
  if (!res.ok) {
    throw new AurinkoError(
      res.status,
      `Token refresh failed: ${body.slice(0, 200)}`
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    throw new AurinkoError(500, "Token refresh returned non-JSON")
  }
  const obj = parsed as { accessToken?: unknown }
  if (typeof obj.accessToken !== "string") {
    throw new AurinkoError(500, "Token refresh missing accessToken")
  }
  return {
    accessToken: obj.accessToken,
    expiresAt: readExpiry(parsed),
  }
}

export type AurinkoAccount = {
  id: number
  email: string | null
  serviceType: string | null
}

/**
 * Reads the account info attached to an access token. Endpoint: GET /v1/account.
 */
export async function getAccount(accessToken: string): Promise<AurinkoAccount> {
  const res = await fetch(`${AURINKO_API_BASE}/account`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
  })
  const body = await res.text()
  if (!res.ok) {
    throw new AurinkoError(res.status, `Account fetch failed: ${body.slice(0, 200)}`)
  }
  const obj = JSON.parse(body) as {
    id?: number
    email?: string | null
    serviceType?: string | null
  }
  if (typeof obj.id !== "number") {
    throw new AurinkoError(500, "Account response missing id")
  }
  return {
    id: obj.id,
    email: obj.email ?? null,
    serviceType: obj.serviceType ?? null,
  }
}

export type AurinkoSubscription = {
  id: string
  resource: string
  notificationUrl: string
}

/**
 * Creates a webhook subscription so Aurinko POSTs new email events to us.
 * Endpoint: POST /v1/subscriptions.
 */
export async function createMessagesSubscription(
  accessToken: string,
  notificationUrl: string
): Promise<AurinkoSubscription> {
  const res = await fetch(`${AURINKO_API_BASE}/subscriptions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      resource: "/email/messages",
      notificationUrl,
    }),
  })
  const body = await res.text()
  if (!res.ok) {
    throw new AurinkoError(res.status, `Subscription create failed: ${body.slice(0, 200)}`)
  }
  const obj = JSON.parse(body) as {
    id?: string | number
    resource?: string
    notificationUrl?: string
  }
  if (obj.id === undefined || !obj.resource || !obj.notificationUrl) {
    throw new AurinkoError(500, "Subscription response missing fields")
  }
  return {
    id: String(obj.id),
    resource: obj.resource,
    notificationUrl: obj.notificationUrl,
  }
}

/**
 * Best-effort delete on disconnect. Failures are logged, not thrown — we
 * still want to clear the shop's credentials locally even if Aurinko's
 * subscription is already gone.
 */
export async function deleteSubscription(
  accessToken: string,
  subscriptionId: string
): Promise<void> {
  try {
    await fetch(
      `${AURINKO_API_BASE}/subscriptions/${encodeURIComponent(subscriptionId)}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    )
  } catch (err) {
    console.warn("[aurinko] subscription delete failed:", err)
  }
}

export type AurinkoMessage = {
  id: string
  subject: string | null
  bodyPlain: string | null
  fromName: string | null
  fromEmail: string | null
  receivedAt: string | null
  threadId?: string | null
}

type RawAurinkoAddress = { name?: string | null; address?: string | null }
type RawAurinkoMessage = {
  threadId?: string | null
  id?: string
  subject?: string | null
  bodyPlain?: string | null
  body?: string | null
  from?: RawAurinkoAddress | null
  sender?: RawAurinkoAddress | null
  receivedDateTime?: string | null
  receivedAt?: string | null
}

/**
 * Endpoint: GET /v1/email/messages/{id}. We normalize the response into
 * a small flat shape so the webhook handler doesn't care which provider
 * (Gmail/Outlook) is underneath.
 */
export async function getEmailMessage(
  accessToken: string,
  messageId: string
): Promise<AurinkoMessage> {
  const res = await fetch(
    `${AURINKO_API_BASE}/email/messages/${encodeURIComponent(messageId)}?bodyType=text`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
    }
  )
  const body = await res.text()
  if (!res.ok) {
    throw new AurinkoError(res.status, `Message fetch failed: ${body.slice(0, 200)}`)
  }
  const obj = JSON.parse(body) as RawAurinkoMessage
  if (obj.id !== messageId) throw new AurinkoError(502, "Inbound message identity mismatch")
  const from = obj.from ?? obj.sender ?? null
  return {
    id: obj.id ?? messageId,
    subject: obj.subject ?? null,
    bodyPlain: obj.bodyPlain ?? obj.body ?? null,
    fromName: from?.name ?? null,
    fromEmail: from?.address ?? null,
    receivedAt: obj.receivedDateTime ?? obj.receivedAt ?? null,
    threadId: obj.threadId ?? null,
  }
}

// ---------- outbound email ----------

export type AurinkoSentMessage = {
  id: string
}

/**
 * Sends an email from the connected mailbox.
 * Endpoint: POST /v1/email/messages.
 *
 * Body is plain text (bodyType=text). HTML support exists via the
 * `bodyType=html` query param — not used in the pilot drafter path,
 * which produces plain-text bodies on purpose (no formatting drift
 * across mail clients).
 *
 * Optional reply identity is resolved from trusted shop-scoped inbound evidence.
 * Official contract: POST /v1/email/messages/{messageId}/reply?bodyType=text.
 * No reply-all, CC/BCC inheritance, tracking or standalone fallback.
 */
export async function sendEmailMessage(
  accessToken: string,
  input: {
    subject: string
    body: string
    to: string
    cc?: string | null
    replyToMessageId?: string
  }
): Promise<AurinkoSentMessage> {
  if (input.replyToMessageId !== undefined && (!/^[A-Za-z0-9_+=.-]{1,1024}$/.test(input.replyToMessageId) || [".",".."].includes(input.replyToMessageId) || input.cc)) throw new AurinkoError(400,"Invalid reply identity")
  const trimmedSubject = input.subject.trim()
  const trimmedBody = input.body.trim()
  if (!trimmedSubject) {
    throw new AurinkoError(400, "Email subject is empty")
  }
  if (!trimmedBody) {
    throw new AurinkoError(400, "Email body is empty")
  }
  if (!input.to.trim()) {
    throw new AurinkoError(400, "Missing recipient")
  }

  const body: Record<string, unknown> = {
    subject: trimmedSubject,
    body: trimmedBody,
    bodyType: "text",
    to: [{ address: input.to.trim() }],
  }
  if (input.cc?.trim()) {
    body.cc = [{ address: input.cc.trim() }]
  }

  if (input.replyToMessageId) { delete body.bodyType; body.cc=[]; body.bcc=[] }
  const endpoint=input.replyToMessageId ? `/email/messages/${encodeURIComponent(input.replyToMessageId)}/reply?bodyType=text&returnIds=true` : "/email/messages"
  const res = await fetch(`${AURINKO_API_BASE}${endpoint}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify(body),
  })
  const raw = await res.text()
  if (!res.ok) {
    throw new AurinkoError(res.status, "Email submission failed; review delivery before retrying")
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new AurinkoError(500, "Email send response was not JSON")
  }
  const obj = parsed as { id?: string | number; status?: string; processingStatus?: string }
  if (input.replyToMessageId && (obj.status!=="Ok" || obj.processingStatus==="Incomplete" || typeof obj.id!=="string" || !obj.id.trim())) throw new AurinkoError(502,"Reply submission uncertain; reconcile delivery before any replacement")
  return { id: obj.id !== undefined ? String(obj.id) : "" }
}

// ---------- calendar ----------

export type AurinkoCalendarEvent = {
  id: string
  subject: string | null
  start: string | null
  end: string | null
  location: string | null
  /** The dates of an all-day entry, last day included. Its start and end are then null; read it with `eventSpan`. */
  allDay?: { from: string; to: string }
  /** Marked as free time, or a cancelled meeting. It takes nothing up. */
  free?: boolean
  /** On a calendar other than the shop's main one, when several are read. */
  side?: boolean
}

type RawCalendarEvent = {
  id?: string
  subject?: string | null
  start?: RawEventTime
  end?: RawEventTime
  location?: string | null
  /** "free" is an entry its owner marked as not taking up their time. */
  showAs?: string | null
  meetingInfo?: { canceled?: boolean | null } | null
}
/** `dateOnly` is what the provider sends for an all-day entry. */
type RawEventTime = { dateTime?: string | null; dateOnly?: string | null; date?: string | null; timezone?: string | null } | string | null

/** ISO datetime carries its own UTC anchor: `Z` or a ±hh[:]mm offset. */
const HAS_UTC_ANCHOR = /(Z|[+-]\d{2}:?\d{2})$/

/**
 * Converts a wall-clock datetime in an IANA timezone to a UTC instant.
 * Two-pass Intl inverse: guess UTC, measure the zone's rendering of the
 * guess, correct by the difference (second pass settles DST edges).
 * Returns null for unparseable input or an unknown timezone.
 */
export function wallTimeToInstant(
  wallIso: string,
  timezone: string
): string | null {
  const naive = Date.parse(`${wallIso}Z`)
  if (Number.isNaN(naive)) return null
  const wallAt = (ms: number): number | null => {
    let parts: Intl.DateTimeFormatPart[]
    try {
      parts = new Intl.DateTimeFormat("en-US", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      }).formatToParts(new Date(ms))
    } catch {
      return null
    }
    const get = (type: Intl.DateTimeFormatPart["type"]): string =>
      parts.find((p) => p.type === type)?.value ?? "00"
    return Date.parse(
      `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}Z`
    )
  }
  let instant = naive
  for (let pass = 0; pass < 2; pass += 1) {
    const rendered = wallAt(instant)
    if (rendered === null) return null
    const diff = naive - rendered
    if (diff === 0) break
    instant += diff
  }
  return new Date(instant).toISOString()
}

/**
 * Normalizes a provider event datetime to an absolute UTC instant.
 * Aurinko's event model is `{ dateTime, timezone }`, and `dateTime` is not
 * guaranteed to carry a UTC offset — an offsetless value is wall time in the
 * declared `timezone`. Offsetless values are NEVER handed onward bare
 * (`Date.parse` would read them in server-local time): with a declared
 * timezone they are converted; without one they are dropped with a warning
 * (calendar input is advisory — an honest gap beats a guessed instant).
 */
function normalizeEventDateTime(
  value: RawCalendarEvent["start"]
): string | null {
  if (!value) return null
  const dateTime = typeof value === "string" ? value : (value.dateTime ?? null)
  if (!dateTime) return null
  if (HAS_UTC_ANCHOR.test(dateTime.trim())) return dateTime
  const timezone = typeof value === "string" ? null : (value.timezone ?? null)
  if (timezone) {
    const instant = wallTimeToInstant(dateTime.trim(), timezone)
    if (instant) return instant
  }
  console.warn(
    `[aurinko] event datetime "${dateTime}" has no UTC offset${timezone ? ` and timezone "${timezone}" could not be resolved` : " and no timezone"} — dropped rather than guessed`
  )
  return null
}

const DATE_ONLY = /^(\d{4}-\d{2}-\d{2})(?:T00:00(?::00(?:\.0+)?)?)?$/
/** The dates an all-day event covers, last day included, or null for a timed one. It has no time zone: the shop's applies. */
function allDayDates(raw: RawCalendarEvent): { from: string; to: string } | null {
  const date = (v: RawCalendarEvent["start"]) => DATE_ONLY.exec((typeof v === "string" ? v : (v?.dateOnly ?? v?.date ?? v?.dateTime ?? "")).trim())?.[1] ?? null
  const from = date(raw.start)
  const until = date(raw.end)
  if (!from || !until || until < from) return null
  // Providers end an all-day event on the morning after its last day.
  const last = until === from ? from : new Date(Date.parse(`${until}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
  return { from, to: last }
}

function normalizeEvent(raw: RawCalendarEvent): AurinkoCalendarEvent {
  const allDay = allDayDates(raw)
  // Google marks every all-day entry "free" unless somebody changes it, so that only means something on a timed one.
  const free = raw.meetingInfo?.canceled === true || (!allDay && raw.showAs === "free") ? { free: true } : {}
  if (allDay) return { id: raw.id ?? "", subject: raw.subject ?? null, start: null, end: null, location: raw.location ?? null, allDay, ...free }
  return {
    ...free,
    id: raw.id ?? "",
    subject: raw.subject ?? null,
    start: normalizeEventDateTime(raw.start),
    end: normalizeEventDateTime(raw.end),
    location: raw.location ?? null,
  }
}

async function getPage<T>(path: string, query: Record<string, string>, accessToken: string, signal?: AbortSignal | null): Promise<{ records: T[]; next: string | null }> {
  const res = await fetch(`${AURINKO_API_BASE}${path}?${new URLSearchParams(query)}`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
    signal: signal ?? null,
  })
  const body = await res.text()
  if (!res.ok) throw new AurinkoError(res.status, `Calendar read failed: ${body.slice(0, 200)}`)
  const page = JSON.parse(body) as { records?: T[]; nextPageToken?: string | null }
  if (!Array.isArray(page.records)) throw new AurinkoError(502, "Calendar read returned no list")
  return { records: page.records, next: page.nextPageToken?.trim() || null }
}

const MAX_PAGES = 40
/** Every page, or an error. A calendar read halfway would show busy time as free. */
async function getAll<T>(path: string, query: Record<string, string>, accessToken: string, signal?: AbortSignal | null): Promise<T[]> {
  const out: T[] = []
  let pageToken: string | null = null
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const got: { records: T[]; next: string | null } = await getPage<T>(path, pageToken ? { ...query, pageToken } : query, accessToken, signal)
    out.push(...got.records)
    if (!got.next) return out
    pageToken = got.next
  }
  throw new AurinkoError(502, "Calendar read has too many pages")
}

/** Lists events from one calendar in a time range. Endpoint: GET /v1/calendars/{id}/events/range, a page at a time. */
export async function listCalendarEvents(
  accessToken: string,
  calendarId: string,
  range: { timeMin: string; timeMax: string },
  options?: { signal?: AbortSignal }
): Promise<AurinkoCalendarEvent[]> {
  const records = await getAll<RawCalendarEvent>(`/calendars/${encodeURIComponent(calendarId)}/events/range`, { timeMin: range.timeMin, timeMax: range.timeMax }, accessToken, options?.signal)
  return records.map(normalizeEvent)
}

export type AurinkoCalendar = { id: string; name: string; primary: boolean; /** Gradia may add events to it. */ writable: boolean }

/** Every calendar this account can see, shared ones included. Endpoint: GET /v1/calendars. */
export async function listCalendars(accessToken: string, options?: { signal?: AbortSignal }): Promise<AurinkoCalendar[]> {
  const records = await getAll<{ id?: string; name?: string | null; primary?: boolean | null; accessRole?: string | null }>("/calendars", { withShared: "true" }, accessToken, options?.signal)
  return records.flatMap((c) => (c.id ? [{ id: c.id, name: c.name?.trim() || "Untitled calendar", primary: c.primary === true, writable: c.accessRole === "owner" || c.accessRole === "writer" }] : []))
}

export type CreateEventInput = {
  subject: string
  startIso: string
  endIso: string
  timezone?: string
  location?: string | null
  attendeeEmail?: string | null
}

/**
 * Creates a calendar event. POST /v1/calendars/{id}/events.
 * Pilot scope uses calendarId = "primary" which Aurinko resolves to
 * the connected account's main calendar.
 */
export async function createCalendarEvent(
  accessToken: string,
  calendarId: string,
  input: CreateEventInput
): Promise<AurinkoCalendarEvent> {
  const tz = input.timezone ?? "UTC"
  const body: Record<string, unknown> = {
    subject: input.subject,
    start: { dateTime: input.startIso, timezone: tz },
    end: { dateTime: input.endIso, timezone: tz },
  }
  if (input.location) body.location = input.location
  if (input.attendeeEmail) {
    body.meetingInfo = {
      attendees: [
        {
          emailAddress: { address: input.attendeeEmail },
          type: "required",
        },
      ],
    }
  }

  const res = await fetch(
    `${AURINKO_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
    }
  )
  const raw = await res.text()
  if (!res.ok) {
    throw new AurinkoError(res.status, `Event create failed: ${raw.slice(0, 200)}`)
  }
  return normalizeEvent(JSON.parse(raw) as RawCalendarEvent)
}

/** Moves an existing event to a new time (reschedule executor). */
export async function updateCalendarEventTime(
  accessToken: string,
  calendarId: string,
  eventId: string,
  input: { startIso: string; endIso: string; timezone?: string | null }
): Promise<void> {
  const tz = input.timezone ?? "UTC"
  const res = await fetch(
    `${AURINKO_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        start: { dateTime: input.startIso, timezone: tz },
        end: { dateTime: input.endIso, timezone: tz },
      }),
    }
  )
  if (!res.ok) {
    const raw = await res.text()
    throw new AurinkoError(res.status, `Event update failed: ${raw.slice(0, 200)}`)
  }
}

/** Removes an event from the calendar (cancel executor). 404 = already gone. */
export async function deleteCalendarEvent(
  accessToken: string,
  calendarId: string,
  eventId: string
): Promise<void> {
  const res = await fetch(
    `${AURINKO_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`,
    {
      method: "DELETE",
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  )
  if (!res.ok && res.status !== 404) {
    const raw = await res.text()
    throw new AurinkoError(res.status, `Event delete failed: ${raw.slice(0, 200)}`)
  }
}

/**
 * Verifies the X-Aurinko-Signature header against the raw POST body using
 * the app's signing secret. Format mirrors Slack's `v0:{timestamp}:{body}`
 * signed string with HMAC-SHA256. Replay protection: reject anything older
 * than 5 minutes.
 */
export function verifyAurinkoSignature(input: {
  rawBody: string
  timestamp: string | null
  signature: string | null
}): boolean {
  const signingSecret = process.env.AURINKO_SIGNING_SECRET?.trim()
  if (!signingSecret) return false
  if (!input.timestamp || !input.signature) return false

  const ts = Number.parseInt(input.timestamp, 10)
  if (!Number.isFinite(ts)) return false
  // Aurinko sends seconds; tolerate ms by normalizing if obviously ms-sized.
  const seconds = ts > 1e12 ? Math.floor(ts / 1000) : ts
  const ageSeconds = Math.abs(Date.now() / 1000 - seconds)
  if (ageSeconds > 300) return false

  const expected = createHmac("sha256", signingSecret)
    .update(`v0:${input.timestamp}:${input.rawBody}`)
    .digest("hex")

  const a = Buffer.from(expected)
  const b = Buffer.from(input.signature.trim())
  if (a.length !== b.length) return false
  try {
    return timingSafeEqual(a, b)
  } catch {
    return false
  }
}

// ---------- per-shop token helper ----------

type ShopForAurinkoToken = Pick<
  ShopRow,
  | "id"
  | "aurinko_account_id"
  | "aurinko_access_token_enc"
  | "aurinko_token_expires_at"
>

/**
 * Returns a usable Aurinko access token for the shop, refreshing
 * transparently when the stored token is within REFRESH_BUFFER_MS
 * of expiry. Persists the new token + expiry before returning so
 * concurrent callers share the fresh one.
 *
 * Returns null when there's no token to start with — callers should
 * treat that as "Aurinko not connected" rather than an error. Throws
 * AurinkoError on refresh failure (revoked grant, etc.) so callers
 * can prompt a reconnect.
 */
export async function getAccessTokenForShop(
  supabase: SupabaseClient,
  shop: ShopForAurinkoToken
): Promise<string | null> {
  const decrypted = tryDecryptSecret(shop.aurinko_access_token_enc)
  if (!decrypted) return null
  if (!shop.aurinko_account_id) return decrypted // pre-refresh-era shops

  const expiresAtMs = shop.aurinko_token_expires_at
    ? new Date(shop.aurinko_token_expires_at).getTime()
    : 0
  // No expiry recorded → assume long-lived; only refresh when the
  // existing call fails. Treat 0 as "unknown, don't preemptively
  // refresh" so we don't burn an extra round-trip on every send.
  const stale =
    expiresAtMs > 0 && expiresAtMs - Date.now() < REFRESH_BUFFER_MS
  if (!stale) return decrypted

  let next
  try {
    next = await refreshAccessToken(shop.aurinko_account_id)
  } catch (err) {
    console.warn("[aurinko] preemptive refresh failed:", err)
    throw err
  }

  const { error } = await supabase
    .from("shops")
    .update({
      aurinko_access_token_enc: encryptSecret(next.accessToken),
      aurinko_token_expires_at: next.expiresAt,
    })
    .eq("id", shop.id)
  if (error) {
    console.error("[aurinko] failed to persist refreshed token:", error)
  }
  return next.accessToken
}
