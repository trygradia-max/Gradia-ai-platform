"use client"

import * as React from "react"

import { Input } from "@/components/ui/input"
import { formatTime } from "@/lib/shop-day"
import {
  COMMON_TIME_ZONES,
  deviceTimeZone,
  isAcceptedTimeZone,
  timeZoneLabel,
} from "@/lib/shop-time-zone"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.timeZone
const OTHER = "__other__"
const noop = () => () => {}

const isCommon = (zone: string | null) => COMMON_TIME_ZONES.some((z) => z.zone === zone)

/**
 * Short, labelled time-zone choice. The device zone is offered as a
 * suggestion (and preselected only when `preferDevice`), never saved on its
 * own: the owner submits the form to confirm it, and the server validates it.
 * "Another time zone" opens a typed search instead of a 400-row list.
 */
export function TimeZoneField({
  id,
  name,
  initialZone,
  preferDevice = false,
  disabled = false,
  onZoneChange,
}: {
  id: string
  name?: string
  /** The stored zone, or null for a shop that does not exist yet. */
  initialZone: string | null
  preferDevice?: boolean
  disabled?: boolean
  /** The current choice, or null while a typed zone is not valid. */
  onZoneChange?: (zone: string | null) => void
}) {
  // Server render has no device; the client reads it after hydration.
  const device = React.useSyncExternalStore(noop, deviceTimeZone, () => null)
  const mounted = React.useSyncExternalStore(noop, () => true, () => false)
  const [picked, setPicked] = React.useState<string | null>(null)
  const [typed, setTyped] = React.useState("")

  const fallback = initialZone && isAcceptedTimeZone(initialZone) ? initialZone : COMMON_TIME_ZONES[0].zone
  const selected = picked ?? (preferDevice && device ? device : fallback)
  const zone = selected === OTHER ? (isAcceptedTimeZone(typed.trim()) ? typed.trim() : null) : selected

  const lastReported = React.useRef<string | null | undefined>(undefined)
  React.useEffect(() => {
    if (lastReported.current === zone) return
    lastReported.current = zone
    onZoneChange?.(zone)
  }, [zone, onZoneChange])

  const extra: ({ group: string; zone: string } | null)[] = [
    device && !isCommon(device) ? { group: T.suggestedGroup, zone: device } : null,
    initialZone && isAcceptedTimeZone(initialZone) && !isCommon(initialZone) && initialZone !== device
      ? { group: T.savedGroup, zone: initialZone }
      : null,
  ]
  const extras = extra.filter((x): x is { group: string; zone: string } => x !== null)

  const allZones = React.useMemo(() => {
    if (selected !== OTHER) return []
    try {
      return Intl.supportedValuesOf("timeZone").filter((z) => isAcceptedTimeZone(z))
    } catch {
      return []
    }
  }, [selected])

  const hintId = `${id}-hint`
  return (
    <div className="grid gap-2">
      <label htmlFor={id} className="text-sm font-medium text-foreground">
        {T.fieldLabel}
      </label>
      <select
        id={id}
        value={selected}
        disabled={disabled}
        aria-describedby={hintId}
        onChange={(e) => setPicked(e.target.value)}
        className="h-11 w-full min-w-0 rounded-sm border border-input bg-transparent px-3 text-base text-foreground outline-none transition-colors md:text-sm dark:bg-input/30 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
      >
        {extras.map((x) => (
          <optgroup key={x.group} label={x.group}>
            <option value={x.zone}>{timeZoneLabel(x.zone)}</option>
          </optgroup>
        ))}
        <optgroup label={T.commonGroup}>
          {COMMON_TIME_ZONES.map((z) => (
            <option key={z.zone} value={z.zone}>
              {z.label} ({z.places})
            </option>
          ))}
        </optgroup>
        <option value={OTHER}>{T.other}</option>
      </select>
      {selected === OTHER ? (
        <div className="grid gap-1.5">
          <label htmlFor={`${id}-other`} className="text-xs text-muted-foreground">
            {T.otherLabel}
          </label>
          <Input
            id={`${id}-other`}
            list={`${id}-zones`}
            value={typed}
            disabled={disabled}
            onChange={(e) => setTyped(e.target.value)}
            placeholder="Europe/London"
            autoComplete="off"
            spellCheck={false}
            className="h-11"
            aria-invalid={typed.trim().length > 0 && zone === null}
          />
          <datalist id={`${id}-zones`}>
            {allZones.map((z) => (
              <option key={z} value={z} />
            ))}
          </datalist>
        </div>
      ) : null}
      {name ? <input type="hidden" name={name} value={zone ?? ""} /> : null}
      <p id={hintId} className="text-xs text-muted-foreground">
        {selected === OTHER && zone === null ? T.otherHint : T.fieldHint}
        {mounted && zone ? ` ${T.nowThere(formatTime(new Date(), zone))}` : null}
      </p>
      {mounted && device && preferDevice && picked === null && device === selected ? (
        <p className="text-xs text-muted-foreground">{T.suggested(timeZoneLabel(device))}</p>
      ) : null}
    </div>
  )
}
