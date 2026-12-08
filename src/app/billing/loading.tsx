import { Skeleton } from "@/components/ui/skeleton"

/** Skeleton cards, never spinners, while the billing record is read (spec §4). */
export default function BillingLoading() {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-10" aria-hidden>
      <div className="flex items-center justify-between">
        <Skeleton className="h-4 w-14" />
        <Skeleton className="h-4 w-32" />
      </div>
      <div className="space-y-2">
        <Skeleton className="h-3 w-16" />
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-full max-w-md" />
      </div>
      {Array.from({ length: 3 }).map((_, i) => (
        <div key={i} className="grid gap-3 rounded-md border border-border/60 p-4 sm:p-5">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-5 w-56 max-w-full" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-11 w-full rounded-sm sm:w-56" />
        </div>
      ))}
    </div>
  )
}
