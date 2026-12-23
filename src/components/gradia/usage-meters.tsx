import { MessageSquareText, PhoneCall } from "lucide-react"

import type { UsageState } from "@/app/actions/billing"
import { buttonVariants } from "@/components/ui/button"
import { nextTier, PACKAGES, type Tier } from "@/lib/packages"
import { STRINGS } from "@/lib/strings"
import { cn } from "@/lib/utils"

function Bar({ used, total, warn }: { used: number; total: number; warn: boolean }) {
  const pct = total > 0 ? Math.min(100, Math.round((used / total) * 100)) : 0
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted/40">
      <div
        className={cn(
          "h-full rounded-full transition-all",
          warn ? "bg-status-warning-fg" : "bg-primary"
        )}
        style={{ width: `${pct}%` }}
      />
    </div>
  )
}

/** At 80% the next package is one tap away; on the biggest one, extra credits and minutes are. */
function NextStep({ tier }: { tier: Tier }) {
  const next = nextTier(tier)
  return (
    <a href={next ? `#${next}` : "#packages-heading"} className={buttonVariants({ variant: "outline", size: "sm" })}>
      {next ? STRINGS.packages.moveTo(PACKAGES[next].name) : STRINGS.packages.packs}
    </a>
  )
}

/**
 * The two meters, in human units (copy rule: "~200 texts", never bare
 * credit numbers as the headline). They never cross — voice can't drain
 * message credits. At 80% the pack offer appears with ROI framing.
 */
export function UsageMeters({ usage }: { usage: UsageState }) {
  return (
    <div className="space-y-4">
      {/* Messages meter */}
      <div className="space-y-2">
        <div className="flex items-baseline justify-between gap-3">
          <p className="flex items-center gap-2 text-sm font-medium">
            <MessageSquareText className="size-4 text-muted-foreground" aria-hidden />
            Messages
          </p>
          <p className="text-sm text-foreground">
            ~{usage.human.texts} texts left
            <span className="ml-1.5 text-xs text-muted-foreground">
              ({usage.credits.remaining.toLocaleString("en-US")} of {usage.credits.allowance.toLocaleString("en-US")} credits)
            </span>
          </p>
        </div>
        <Bar
          used={usage.credits.used}
          total={usage.credits.allowance}
          warn={usage.credits.warn}
        />
        {usage.credits.warn ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-status-warning/25 bg-status-warning-bg px-3 py-2">
            <p className="text-xs text-foreground">
              {usage.credits.over
                ? "Out of credits. Gradia has stopped until you add more or the month resets."
                : "Running low — keep the follow-ups going?"}
            </p>
            <NextStep tier={usage.tier} />
          </div>
        ) : null}
      </div>

      {/* Minutes meter — only with the voice add-on */}
      {usage.voiceAddon ? (
        <div className="space-y-2">
          <div className="flex items-baseline justify-between gap-3">
            <p className="flex items-center gap-2 text-sm font-medium">
              <PhoneCall className="size-4 text-muted-foreground" aria-hidden />
              Call minutes
            </p>
            <p className="text-sm text-foreground">
              ~{usage.human.calls ?? 0} answered calls left
              <span className="ml-1.5 text-xs text-muted-foreground">
                ({usage.minutes.remaining} of {usage.minutes.allowance} min)
              </span>
            </p>
          </div>
          <Bar
            used={usage.minutes.used}
            total={usage.minutes.allowance}
            warn={usage.minutes.warn}
          />
          {usage.minutes.warn ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-status-warning/25 bg-status-warning-bg px-3 py-2">
              <p className="text-xs text-foreground">
                {usage.minutes.over
                  ? "Out of call minutes. Calls ring your transfer number until you add more or the month resets."
                  : "Call volume's up — keep Front Desk answering."}
              </p>
              <NextStep tier={usage.tier} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
