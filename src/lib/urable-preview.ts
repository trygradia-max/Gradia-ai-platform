import "server-only"
import { quoteInternalCsvField } from "@/lib/csv"

/**
 * Urable customer preview: a manual, one-time, read-only pull of a shop's
 * Urable customer list, run by the owner with an API key they paste in.
 *
 * The result is an internal UTF-8 CSV (Name,Phone,Email,Source) that goes into
 * the existing structured_csv preview. Nothing is written anywhere: the key is
 * used only for the Authorization header of GET requests to one hardcoded
 * official endpoint. It is never stored, logged or returned. Only names and
 * contact values are kept; notes, tags, spend and everything else are dropped.
 *
 * Official API (https://app.urable.com/docs/openapi.yaml):
 *   GET https://app.urable.com/api/v1/customers?limit=100[&startAfter=<last id>]
 *   Authorization: Bearer <key> (scope customers:read)
 *   200 {success:true, data: Customer[]} newest first; 401 bad key; 403 scope; 429 rate.
 */

export const URABLE_CUSTOMERS_URL = "https://app.urable.com/api/v1/customers"
const URABLE_ORIGIN = "https://app.urable.com"
export const URABLE_PAGE_SIZE = 100
export const URABLE_MAX_PAGES = 5
export const URABLE_PREVIEW_CSV_HEADER = "Name,Phone,Email,Source"
export const URABLE_SOURCE_LABEL = "Urable"

/** Soft per-shop abuse bound for the owner action (enforceRateLimit). */
export const URABLE_PREVIEW_RATE_LIMIT = { limit: 10, windowSeconds: 3_600 } as const

const MAX_KEY_LENGTH = 512
const MAX_PAGE_BYTES = 2 * 1024 * 1024
const PAGE_TIMEOUT_MS = 10_000
const TOTAL_TIMEOUT_MS = 30_000
const MAX_ID_LENGTH = 200
const MAX_NAME_LENGTH = 200
const MAX_VALUE_LENGTH = 254
const MAX_VALUES_PER_KIND = 5
const MAX_CONTACT_ENTRIES = 50

export const URABLE_ERRORS = {
  disabled: "Urable import isn't available.",
  ownerOnly: "Only the shop owner can preview a Urable import.",
  shopChanged: "Your active shop changed. Refresh and try again.",
  rateLimited: "Too many Urable previews. Wait a while and try again.",
  invalidKey: "Enter a valid Urable API key.",
  rejectedKey: "Urable didn't accept that API key.",
  wrongScope: "That Urable API key needs the customers:read permission.",
  providerBusy: "Urable is busy right now. Try again in a few minutes.",
  timeout: "Urable took too long to respond. Try again.",
  unavailable: "Couldn't reach Urable. Try again.",
  malformed: "Urable sent a response Gradia couldn't read.",
  tooLarge: "Urable sent more data than expected.",
  repeated: "Urable returned the same customers twice. Try again later.",
  empty: "No customers with a name, phone or email were found in Urable.",
  generic: "Couldn't preview the Urable import. Try again.",
} as const

export type UrablePreviewResult =
  | { ok: true; csv: string; count: number; limited: boolean }
  | { ok: false; error: string }

type ContactEntry = { value: string; label?: string | null }

export type UrableCustomer = {
  id: string
  firstName?: string | null
  lastName?: string | null
  name?: string | null
  emails: ContactEntry[]
  phoneNumbers: ContactEntry[]
}

const fail = (error: string): UrablePreviewResult => ({ ok: false, error })

/** Printable ASCII without whitespace, 1–512 characters. */
export function isValidUrableApiKey(key: unknown): key is string {
  return typeof key === "string" && key.length > 0 && key.length <= MAX_KEY_LENGTH && /^[\x21-\x7E]+$/.test(key)
}

// --- response parsing (fail closed) -------------------------------------------

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function isOptionalString(v: unknown): v is string | null | undefined {
  return v === undefined || v === null || typeof v === "string"
}

function parseContactList(v: unknown): ContactEntry[] | null {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > MAX_CONTACT_ENTRIES) return null
  const out: ContactEntry[] = []
  for (const entry of v) {
    if (!isRecord(entry) || typeof entry.value !== "string" || !isOptionalString(entry.label)) return null
    out.push({ value: entry.value, label: entry.label ?? null })
  }
  return out
}

/**
 * Validates one page body. Any shape problem (not success:true, data not an
 * array, more rows than requested, a customer without a usable id, a field of
 * the wrong type, a duplicate id within the page) rejects the whole page.
 */
export function parseUrableCustomerPage(body: unknown): UrableCustomer[] | null {
  if (!isRecord(body) || body.success !== true || !Array.isArray(body.data)) return null
  if (body.data.length > URABLE_PAGE_SIZE) return null
  const ids = new Set<string>()
  const customers: UrableCustomer[] = []
  for (const raw of body.data) {
    if (!isRecord(raw)) return null
    const { id, firstName, lastName, name } = raw
    if (typeof id !== "string" || id.trim() === "" || id.length > MAX_ID_LENGTH || ids.has(id)) return null
    if (!isOptionalString(firstName) || !isOptionalString(lastName) || !isOptionalString(name)) return null
    const emails = parseContactList(raw.emails)
    const phoneNumbers = parseContactList(raw.phoneNumbers)
    if (!emails || !phoneNumbers) return null
    ids.add(id)
    customers.push({ id, firstName, lastName, name, emails, phoneNumbers })
  }
  return customers
}

// --- CSV ------------------------------------------------------------------------

function cleanText(raw: string): string {
  return raw.replace(/[\u0000-\u001F\u007F]+/g, " ").replace(/\s+/g, " ").trim()
}

/** The structured_csv parser splits a cell on ";", ",", "/" and ":::" to read
 *  alternates, so a value containing one of those can't be carried faithfully. */
function cellSafeValue(raw: string): string | null {
  const v = cleanText(raw)
  if (!v || v.length > MAX_VALUE_LENGTH || /[;,/]|:::/.test(v)) return null
  return v
}

function contactCell(entries: ContactEntry[]): string {
  const seen = new Set<string>()
  const values: string[] = []
  for (const entry of entries) {
    const v = cellSafeValue(entry.value)
    if (!v || seen.has(v.toLowerCase())) continue
    seen.add(v.toLowerCase())
    values.push(v)
    if (values.length >= MAX_VALUES_PER_KIND) break
  }
  return values.join("; ")
}

function displayName(c: UrableCustomer): string {
  const full = cleanText(c.name ?? "")
  const joined = full || cleanText([c.firstName ?? "", c.lastName ?? ""].join(" "))
  return joined.slice(0, MAX_NAME_LENGTH).trim()
}

/** One CSV line, or null when the customer has no name and no contact value. */
export function customerCsvRow(c: UrableCustomer): string | null {
  const name = displayName(c)
  const phone = contactCell(c.phoneNumbers)
  const email = contactCell(c.emails)
  if (!name && !phone && !email) return null
  return [name, phone, email, URABLE_SOURCE_LABEL].map(quoteInternalCsvField).join(",")
}

// --- network ----------------------------------------------------------------------

type FetchLike = (input: string, init: RequestInit) => Promise<Response>

export type UrablePreviewOptions = {
  /** Test seam; defaults to the global fetch at call time. */
  fetchImpl?: FetchLike
  pageTimeoutMs?: number
  totalTimeoutMs?: number
}

class PreviewStop extends Error {
  constructor(readonly safeMessage: string) {
    super("urable preview stopped")
  }
}

function abortPromise(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const stop = () => reject(new PreviewStop(URABLE_ERRORS.timeout))
    if (signal.aborted) stop()
    else signal.addEventListener("abort", stop, { once: true })
  })
}

function discardBody(res: Response): void {
  res.body?.cancel().catch(() => {})
}

async function readBoundedText(res: Response, signal: AbortSignal): Promise<string> {
  const declared = res.headers.get("content-length")
  if (declared !== null && Number(declared) > MAX_PAGE_BYTES) {
    discardBody(res)
    throw new PreviewStop(URABLE_ERRORS.tooLarge)
  }
  if (!res.body) throw new PreviewStop(URABLE_ERRORS.malformed)
  const reader = res.body.getReader()
  const aborted = abortPromise(signal)
  aborted.catch(() => {})
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      // The timeout covers the body too: a stalled stream loses this race.
      const { done, value } = await Promise.race([reader.read(), aborted])
      if (done) break
      total += value.byteLength
      if (total > MAX_PAGE_BYTES) throw new PreviewStop(URABLE_ERRORS.tooLarge)
      chunks.push(value)
    }
  } catch (err) {
    reader.cancel().catch(() => {})
    if (err instanceof PreviewStop) throw err
    throw new PreviewStop(signal.aborted ? URABLE_ERRORS.timeout : URABLE_ERRORS.unavailable)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    throw new PreviewStop(URABLE_ERRORS.malformed)
  }
}

function statusError(status: number): string {
  if (status === 401) return URABLE_ERRORS.rejectedKey
  if (status === 403) return URABLE_ERRORS.wrongScope
  if (status === 429) return URABLE_ERRORS.providerBusy
  return URABLE_ERRORS.unavailable
}

async function fetchPage(
  fetchImpl: FetchLike,
  apiKey: string,
  cursor: string | null,
  overall: AbortSignal,
  pageTimeoutMs: number
): Promise<UrableCustomer[]> {
  const url = new URL(URABLE_CUSTOMERS_URL)
  url.searchParams.set("limit", String(URABLE_PAGE_SIZE))
  if (cursor !== null) url.searchParams.set("startAfter", cursor)
  if (url.origin !== URABLE_ORIGIN) throw new PreviewStop(URABLE_ERRORS.generic)

  const signal = AbortSignal.any([overall, AbortSignal.timeout(pageTimeoutMs)])
  const aborted = abortPromise(signal)
  aborted.catch(() => {}) // the loser of the race must not become an unhandled rejection
  let res: Response
  try {
    res = await Promise.race([
      fetchImpl(url.toString(), {
        method: "GET",
        headers: { Accept: "application/json", Authorization: `Bearer ${apiKey}` },
        redirect: "manual",
        cache: "no-store",
        signal,
      }),
      aborted,
    ])
  } catch (err) {
    if (err instanceof PreviewStop) throw err
    throw new PreviewStop(signal.aborted ? URABLE_ERRORS.timeout : URABLE_ERRORS.unavailable)
  }

  // Exactly 200 only: redirects (manual → 3xx/opaque) are never followed.
  if (res.status !== 200 || res.type === "opaqueredirect" || res.redirected) {
    discardBody(res)
    throw new PreviewStop(statusError(res.status))
  }

  const text = await readBoundedText(res, signal)
  if (!text.trim()) throw new PreviewStop(URABLE_ERRORS.malformed)
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    throw new PreviewStop(URABLE_ERRORS.malformed)
  }
  const customers = parseUrableCustomerPage(body)
  if (!customers) throw new PreviewStop(URABLE_ERRORS.malformed)
  return customers
}

/**
 * Reads up to URABLE_MAX_PAGES pages (500 customers) newest-first and builds
 * the preview CSV. `limited` is true when the cap was reached on a full page
 * (more customers may exist). A page repeating any already-seen id fails the
 * whole preview. Callers must authorize first; this only talks to Urable.
 */
export async function fetchUrableCustomerPreview(
  apiKey: string,
  options: UrablePreviewOptions = {}
): Promise<UrablePreviewResult> {
  if (!isValidUrableApiKey(apiKey)) return fail(URABLE_ERRORS.invalidKey)
  const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))
  const overall = AbortSignal.timeout(options.totalTimeoutMs ?? TOTAL_TIMEOUT_MS)
  const pageTimeoutMs = options.pageTimeoutMs ?? PAGE_TIMEOUT_MS

  const seen = new Set<string>()
  const lines: string[] = [URABLE_PREVIEW_CSV_HEADER]
  let cursor: string | null = null
  let limited = false

  try {
    for (let page = 0; page < URABLE_MAX_PAGES; page++) {
      const customers = await fetchPage(fetchImpl, apiKey, cursor, overall, pageTimeoutMs)
      for (const customer of customers) {
        if (seen.has(customer.id)) return fail(URABLE_ERRORS.repeated)
        seen.add(customer.id)
        const line = customerCsvRow(customer)
        if (line) lines.push(line)
      }
      if (customers.length < URABLE_PAGE_SIZE) break
      if (page === URABLE_MAX_PAGES - 1) {
        limited = true
        break
      }
      cursor = customers[customers.length - 1].id
    }
  } catch (err) {
    return fail(err instanceof PreviewStop ? err.safeMessage : URABLE_ERRORS.generic)
  }

  const count = lines.length - 1
  if (count === 0) return fail(URABLE_ERRORS.empty)
  return { ok: true, csv: lines.join("\r\n") + "\r\n", count, limited }
}
