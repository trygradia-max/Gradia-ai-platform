import { Skeleton } from "@/components/ui/skeleton"

/** Skeleton, never a spinner, while quiet customers load (UX-001; state matrix). */
export default function WinBackLoading() {
  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      <div className="space-y-2">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-7 w-64 max-w-full" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <Skeleton className="h-64 w-full rounded-md" />
      <Skeleton className="h-48 w-full rounded-md" />
    </div>
  )
}
