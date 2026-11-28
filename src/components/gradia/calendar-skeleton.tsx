import { Skeleton } from "@/components/ui/skeleton"

/**
 * The calendar's loading shape — toolbar, then a time grid — shown on route
 * loads and while the browser takes over the local-time layout. Skeletons,
 * never spinners, on page loads (spec §4). No hooks: usable from server
 * and client components alike.
 */
export function CalendarSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true">
      <div className="flex flex-wrap items-center gap-3">
        <Skeleton className="h-8 w-16 rounded-sm" />
        <Skeleton className="h-8 w-8 rounded-sm" />
        <Skeleton className="h-8 w-8 rounded-sm" />
        <Skeleton className="h-4 w-32" />
        <div className="ml-auto flex gap-2">
          <Skeleton className="h-8 w-28 rounded-sm" />
          <Skeleton className="h-8 w-24 rounded-sm" />
        </div>
      </div>
      <div className="rounded-md border border-border/60 p-3">
        <div className="grid grid-cols-[3rem_repeat(7,minmax(0,1fr))] gap-2">
          <div className="space-y-6 pt-8">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-3 w-8" />
            ))}
          </div>
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className="space-y-2">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-24 w-full rounded-sm" />
              <Skeleton className="h-14 w-full rounded-sm" />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
