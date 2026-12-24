import { Skeleton } from "@/components/ui/skeleton"

/** Same silhouette as the page: heading, the checklist, then one card per section. */
export default function PlaybookLoading() {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6" aria-busy="true">
      <div className="space-y-2"><Skeleton className="h-8 w-40" /><Skeleton className="h-4 w-80 max-w-full" /></div>
      {[40, 28, 56, 48].map((h, i) => <Skeleton key={i} className="w-full rounded-md" style={{ height: `${h * 4}px` }} />)}
    </div>
  )
}
