import { Skeleton } from "@/components/ui/skeleton"

/** Skeleton, never a spinner, while the lead loads. */
export default function NewBookingLoading() {
  return (
    <div className="mx-auto w-full max-w-2xl space-y-8">
      <div className="space-y-2">
        <Skeleton className="h-3 w-20" />
        <Skeleton className="h-7 w-56 max-w-full" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <Skeleton className="h-32 w-full rounded-md" />
      <div className="space-y-4">
        <Skeleton className="h-11 w-full rounded-sm" />
        <Skeleton className="h-11 w-full rounded-sm" />
        <Skeleton className="h-11 w-full rounded-sm" />
        <Skeleton className="h-11 w-36 rounded-sm" />
      </div>
    </div>
  )
}
