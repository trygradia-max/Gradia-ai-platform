import type { SupabaseClient } from "@supabase/supabase-js"

import { sendOpsAlert } from "@/lib/alerts"
import { allRows } from "@/lib/scale"
import { createServiceClient } from "@/lib/supabase/service"

/**
 * The accounts every shop shares have limits of their own. This warns the founder at 70% of each, and stops new AI
 * work and sends for the rest of the day once Gradia as a whole has spent its daily limit.
 */
const WARN_AT = 70
const DAY_MS = 86_400_000
const setting = (name: string, fallback: number) => {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n > 0 ? n : fallback
}

type Call = { started_at: string | null; ended_at: string | null }
/** The most calls that were ever open at the same moment. */
export function peakCalls(calls: readonly Call[]): number {
  const edges = calls.flatMap((c) => (c.started_at && c.ended_at ? [[Date.parse(c.started_at), 1], [Date.parse(c.ended_at), -1]] : []))
  let open = 0, most = 0
  // A call that ends as another starts frees its line first.
  for (const [, step] of edges.sort((a, b) => a[0] - b[0] || a[1] - b[1])) most = Math.max(most, (open += step))
  return most
}

export type LimitReading = { kind: "daily_spend" | "ai_month" | "database" | "voice_lines"; label: string; used: number; limit: number; unit: string }

export async function readPlatformLimits(db: SupabaseClient, now = new Date()): Promise<LimitReading[]> {
  const [usage, calls] = await Promise.all([
    db.rpc("platform_usage_snapshot"),
    allRows<Call>((from, to) => db.from("call_records").select("started_at, ended_at").gte("started_at", new Date(now.getTime() - DAY_MS).toISOString()).order("id").range(from, to)),
  ])
  if (usage.error || calls.error) throw new Error("Platform usage could not be read")
  const u = usage.data as { today_cents: number; month_ai_cents: number; database_bytes: number }
  return [
    // $50 unless set. The stop is on by default: a missing setting must not mean unlimited spending.
    { kind: "daily_spend", label: "Spending today", used: u.today_cents / 100, limit: setting("GLOBAL_DAILY_COST_CEILING_CENTS", 5_000) / 100, unit: "dollars" },
    { kind: "ai_month", label: "AI account this month", used: u.month_ai_cents / 100, limit: setting("GRADIA_AI_MONTHLY_CAP_CENTS", 50_000) / 100, unit: "dollars" },
    { kind: "database", label: "Database size", used: u.database_bytes / 1e6, limit: setting("GRADIA_DATABASE_LIMIT_MB", 500), unit: "MB" },
    { kind: "voice_lines", label: "Most calls at once in 24 hours", used: peakCalls(calls.data ?? []), limit: setting("GRADIA_VOICE_LINES", 10), unit: "lines" },
  ]
}

/** Each warning goes out once a day. The row for daily spend at 100 is what `platformStopped` looks for. */
export async function checkPlatformLimits(db: SupabaseClient, now = new Date()): Promise<{ readings: LimitReading[]; alerted: number }> {
  const readings = await readPlatformLimits(db, now)
  const day = now.toISOString().slice(0, 10)
  let alerted = 0
  for (const r of readings) {
    const percent = Math.floor((r.used / r.limit) * 100)
    for (const level of [WARN_AT, 100]) {
      if (percent < level) continue
      const { error } = await db.from("platform_limit_events").insert({ day, kind: r.kind, level, used: r.used, allowed: r.limit })
      if (error) {
        if ((error as { code?: string }).code !== "23505") console.error("[limits] could not record:", error)
        continue
      }
      alerted += 1
      await sendOpsAlert({
        severity: level === 100 ? "SEV-1" : "SEV-2",
        source: "limits",
        title: `${r.label} at ${percent}%`,
        detail: `${r.used.toFixed(r.unit === "lines" ? 0 : 2)} of ${r.limit} ${r.unit}.${r.kind === "daily_spend" && level === 100 ? " New AI work and sends are stopped until midnight UTC." : " Buy more room before shops notice."}`,
        refs: { kind: r.kind, percent },
      })
    }
  }
  return { readings, alerted }
}

let seen: { at: number; stopped: boolean } | null = null
/** Whether today's platform-wide spending stop is on. Remembered for 30 seconds. */
export async function platformStopped(now = new Date()): Promise<boolean> {
  if (seen && now.getTime() - seen.at < 30_000) return seen.stopped
  let stopped = false
  try {
    const { data, error } = await createServiceClient().from("platform_limit_events").select("day").eq("day", now.toISOString().slice(0, 10)).eq("kind", "daily_spend").eq("level", 100).maybeSingle()
    if (error) console.error("[limits] stop could not be read:", error)
    stopped = Boolean(data)
  } catch (err) {
    console.error("[limits] stop could not be read:", err)
  }
  seen = { at: now.getTime(), stopped }
  return stopped
}
