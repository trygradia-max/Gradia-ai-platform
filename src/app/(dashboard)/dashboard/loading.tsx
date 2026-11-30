import { Skeleton } from "@/components/ui/skeleton"

/** Skeletons, never spinners, on page loads (spec §4). Same silhouette as Home. */
export default function HomeLoading() {
  return (
    <div className="mx-auto w-full max-w-6xl space-y-6" aria-busy="true">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="space-y-2">
          <Skeleton className="h-8 w-28" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <Skeleton className="h-9 w-56 max-w-full" />
      </div>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="space-y-2 rounded-md border border-border bg-card p-4">
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-7 w-16" />
            <Skeleton className="h-3 w-28 max-w-full" />
          </div>
        ))}
      </div>
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-6">
          {[4, 3].map((rows) => (
            <div key={rows} className="rounded-md border border-border bg-card">
              <div className="space-y-2 p-4">
                <Skeleton className="h-4 w-44" />
                <Skeleton className="h-3 w-64 max-w-full" />
              </div>
              {Array.from({ length: rows }).map((_, i) => (
                <div key={i} className="space-y-2 border-t border-border px-4 py-3">
                  <Skeleton className="h-4 w-56 max-w-full" />
                  <Skeleton className="h-3 w-72 max-w-full" />
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className="space-y-6">
          <Skeleton className="h-64 w-full rounded-md" />
          <Skeleton className="h-52 w-full rounded-md" />
        </div>
      </div>
    </div>
  )
}
