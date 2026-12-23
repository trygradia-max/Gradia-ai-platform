import { shopDate } from "@/lib/shop-day"

const FINISHED = new Set(["completed", "paid", "closed"])

/**
 * The team's work in the order people need it. `earlier` is work whose day passed without anyone
 * marking it done; finished work only stays on the list for the day it belongs to.
 */
export function groupTeamJobs<T extends { scheduled_at: string; status: string }>(jobs: readonly T[], zone: string, now: Date = new Date()): { today: T[]; upcoming: T[]; earlier: T[] } {
  const today = shopDate(now, zone)
  const out: { today: T[]; upcoming: T[]; earlier: T[] } = { today: [], upcoming: [], earlier: [] }
  for (const job of [...jobs].sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at))) {
    const day = shopDate(new Date(job.scheduled_at), zone)
    if (day === today) out.today.push(job)
    else if (FINISHED.has(job.status)) continue
    else (day > today ? out.upcoming : out.earlier).push(job)
  }
  return out
}
