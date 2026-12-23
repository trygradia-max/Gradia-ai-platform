"use client"

import * as React from "react"

import { Button } from "@/components/ui/button"
import type { MarketingOptIn } from "@/lib/marketing-opt-in"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.pages.leadPage
const field = "block min-h-11 w-full rounded-sm border border-border-control bg-background px-3 py-2 text-base text-foreground"
const TIMEOUT_MS = 20_000
/** Statuses where nothing was saved, so the visitor may change the form and send it as a new one. */
const REFUSED = [400, 403, 409, 413, 415]

/**
 * Same submission contract as the install code: one id per inquiry, kept until the outcome is known,
 * so tapping Send twice on a bad connection never creates two leads.
 */
export function LeadPageForm({ formId, shopName, services, optIn = null }: {
  formId: string
  shopName: string
  services: string[]
  optIn?: MarketingOptIn | null
}) {
  const pending = React.useRef<string | null>(null)
  const [state, setState] = React.useState<"open" | "sending" | "done">("open")
  const [note, setNote] = React.useState<string | null>(null)

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (state === "sending") return
    if (!pending.current) {
      const inquiry: Record<string, string> = { submission_id: crypto.randomUUID() }
      new FormData(event.currentTarget).forEach((value, key) => {
        if (typeof value === "string" && value.trim()) inquiry[key] = value.trim()
      })
      if (!inquiry.phone && !inquiry.email) return setNote(T.need)
      pending.current = JSON.stringify(inquiry)
    }
    setState("sending")
    setNote(null)
    const status = await fetch(`/api/intake/public-form/${formId}`, {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: pending.current,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).then((r) => r.status).catch(() => 0)
    if (status === 202) {
      pending.current = null
      return setState("done")
    }
    if (REFUSED.includes(status)) pending.current = null
    setNote(REFUSED.includes(status) ? T.refused : status === 429 ? T.busy : T.unsure)
    setState("open")
  }

  if (state === "done") {
    return (
      <div role="status" className="space-y-2">
        <h1 className="text-xl font-semibold">{T.done}</h1>
        <p className="text-base text-muted-foreground">{T.doneBody(shopName)}</p>
      </div>
    )
  }
  const text = (name: string, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="block space-y-1 text-sm">
      {label}
      <input name={name} maxLength={200} className={field} {...props} />
    </label>
  )
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">{T.heading(shopName)}</h1>
        <p className="text-base text-muted-foreground">{T.intro}</p>
      </div>
      {/* While an unconfirmed send is waiting to be retried, its answers stay exactly as they were. */}
      <fieldset disabled={state === "sending"} className="space-y-4">
        {text("display_name", T.name, { autoComplete: "name" })}
        {text("phone", T.phone, { type: "tel", minLength: 5, maxLength: 40, autoComplete: "tel" })}
        {text("email", T.email, { type: "email", autoComplete: "email" })}
        {text("vehicle_text", T.vehicle, { placeholder: T.vehicleHint, autoComplete: "off" })}
        {services.length > 0 ? (
          <label className="block space-y-1 text-sm">
            {T.service}
            <select name="service_text" className={field} defaultValue="">
              <option value="">{T.serviceAny}</option>
              {services.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>
        ) : text("service_text", T.service, { autoComplete: "off" })}
        <label className="block space-y-1 text-sm">
          {T.message}
          <textarea name="message" rows={3} maxLength={4000} className={field} />
        </label>
        {optIn ? (
          <label className="flex items-start gap-2 text-xs text-muted-foreground">
            <input type="checkbox" name="marketing_opt_in" value={optIn.version} className="mt-0.5 size-4 shrink-0 accent-primary" />
            <span>{optIn.text}</span>
          </label>
        ) : null}
        {/* People never see this. A bot that fills every box is refused by the server. */}
        <div aria-hidden className="absolute -left-[9999px] h-0 overflow-hidden">
          <input name="gradia_check" tabIndex={-1} autoComplete="off" />
        </div>
      </fieldset>
      <Button type="submit" className="min-h-11 w-full" disabled={state === "sending"}>{state === "sending" ? T.sending : T.send}</Button>
      {note ? <p role="alert" className="text-sm text-status-danger-fg">{note}</p> : null}
    </form>
  )
}
