import { CalendarWeekView } from "@/components/gradia/calendar-week"
import { SectionHeader } from "@/components/gradia/section-header"
import type { CalendarSearchParams } from "@/lib/calendar-view"
import { loadCalendar } from "@/lib/data/calendar"
import { STRINGS } from "@/lib/strings"

export const dynamic = "force-dynamic"

/**
 * Calendar (CRM C4b) — the 5th nav destination per the approved IA. A week
 * or day time grid on desktop, the same range as a drive-order list on a
 * phone. `?view=day|week&date=YYYY-MM-DD`; legacy `?week=` links still work.
 */
export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<CalendarSearchParams>
}) {
  const range = await loadCalendar(await searchParams)
  const s = STRINGS.pages.calendar

  return (
    // w-full: the shell lays pages out as flex items, where mx-auto alone
    // shrink-wraps to content and the one-column day view would collapse.
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <SectionHeader level={1} eyebrow={s.eyebrow} title={s.title} subhead={s.subhead} />
      <CalendarWeekView initial={range} />
    </div>
  )
}
