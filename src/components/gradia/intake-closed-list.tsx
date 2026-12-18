import Link from "next/link"

import { ErrorState } from "@/components/gradia/error-state"
import type { ClosedIntakeResult } from "@/lib/intake-pipeline"
import { STRINGS } from "@/lib/strings"

const C = STRINGS.pages.inquiry.closed
const REASONS = STRINGS.pages.inquiry.settle.reasons

/** Where a wrongly closed inquiry is found again. Nothing to show draws nothing. */
export function IntakeClosedList({ result, shopId }: { result: ClosedIntakeResult; shopId: string }) {
  if (!result.ok) return <ErrorState compact title={C.unread} />
  if (result.items.length === 0) return null
  return (
    <details className="rounded-md bg-card px-5 py-2 ring-1 ring-border sm:px-6">
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm text-accent-text underline-offset-4 hover:underline">
        {C.title}
      </summary>
      <p className="text-sm text-muted-foreground">{C.body}</p>
      <ul className="mt-2 divide-y divide-border">
        {result.items.map((item) => (
          <li key={item.id}>
            <Link
              href={`/intake/${item.id}?shop=${encodeURIComponent(shopId)}`}
              className="block min-h-11 space-y-0.5 py-3 text-sm text-foreground underline-offset-4 hover:underline"
            >
              <span className="block break-words">{item.sender ?? C.unnamed}</span>
              <span className="block text-xs text-muted-foreground">
                {C.channels[item.channel]} · {REASONS[item.reason]} ·{" "}
                <time dateTime={item.closed_at}>
                  {new Date(item.closed_at).toLocaleString("en-US", { timeZone: "UTC" })} UTC
                </time>
              </span>
              {item.message ? (
                <span className="block break-words text-xs text-muted-foreground">{item.message}</span>
              ) : null}
            </Link>
          </li>
        ))}
      </ul>
    </details>
  )
}
