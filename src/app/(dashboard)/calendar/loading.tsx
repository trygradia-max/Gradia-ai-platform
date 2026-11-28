import { CalendarSkeleton } from "@/components/gradia/calendar-skeleton"
import { Skeleton } from "@/components/ui/skeleton"

/** Skeleton header + calendar, never spinners, on page loads (spec §4) — P0-010. */
export default function CalendarLoading() {
  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <div className="space-y-2">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-7 w-56" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <CalendarSkeleton />
    </div>
  )
}
