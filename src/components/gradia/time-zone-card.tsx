"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { AlertTriangle, CheckCircle2, Clock } from "lucide-react"
import { toast } from "sonner"

import { saveShopTimeZone } from "@/app/actions/shop-time-zone"
import { TimeZoneField } from "@/components/gradia/time-zone-field"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { isAcceptedTimeZone, type ShopTimeZone } from "@/lib/shop-time-zone"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.timeZone

/** Owner Settings: view, confirm or change the shop's canonical time zone. */
export function TimeZoneCard({ initial }: { initial: ShopTimeZone }) {
  const router = useRouter()
  // Starts on the stored zone (what the field shows first) so the button is right before hydration.
  const [zone, setZone] = React.useState<string | null>(
    !initial.fallback && isAcceptedTimeZone(initial.stored) ? initial.stored : null
  )
  const [pending, setPending] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const busy = React.useRef(false)

  const sameAsStored = zone !== null && zone === initial.stored
  const label = sameAsStored && !initial.confirmed ? T.confirm : T.save

  async function save() {
    if (busy.current || !zone) return
    busy.current = true
    setPending(true)
    setError(null)
    try {
      const result = await saveShopTimeZone({ timezone: zone, expected: initial.stored })
      if (!result.ok) {
        setError(result.error)
        return
      }
      toast.success(result.unchanged ? T.unchanged : T.saved)
      router.refresh()
    } catch {
      setError(T.errors.notSaved)
    } finally {
      busy.current = false
      setPending(false)
    }
  }

  const state = initial.fallback
    ? { Icon: AlertTriangle, tone: "text-status-warning-fg", text: T.fallbackState }
    : initial.confirmed
      ? { Icon: CheckCircle2, tone: "text-status-success-fg", text: T.confirmedState(initial.label) }
      : { Icon: AlertTriangle, tone: "text-status-warning-fg", text: T.unconfirmedState(initial.label) }

  return (
    <Card className="border-border/60">
      <CardHeader className="space-y-1.5">
        <CardTitle className="flex items-center gap-2 font-display text-lg tracking-tight">
          <Clock className="size-4 text-muted-foreground" aria-hidden />
          {T.settingsTitle}
        </CardTitle>
        <p className="text-sm text-muted-foreground">{T.settingsBody}</p>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className={`flex items-start gap-2 text-sm ${state.tone}`} data-testid="time-zone-state">
          <state.Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>{state.text}</span>
        </p>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <TimeZoneField
            id="settings-timezone"
            initialZone={initial.fallback ? null : initial.stored}
            disabled={pending}
            onZoneChange={setZone}
          />
          <p className="text-xs text-muted-foreground">{T.appointmentsNote}</p>
          {error ? (
            <p className="text-sm text-status-danger-fg" role="alert">
              {error}
            </p>
          ) : null}
          <Button type="submit" disabled={pending || !zone || (sameAsStored && initial.confirmed)} className="min-h-11 w-full sm:w-auto">
            {pending ? T.saving : label}
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}
