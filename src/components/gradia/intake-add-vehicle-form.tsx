"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

import { addIntakeVehicle } from "@/app/actions/intake-vehicle"
import { FormField } from "@/components/gradia/form-field"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { STRINGS } from "@/lib/strings"
import type { ParsedVehicle } from "@/lib/vehicle"
import { cn } from "@/lib/utils"

const V = STRINGS.pages.inquiry.vehicle

/** A year the database accepts, null when left blank, undefined when it is wrong. */
function readYear(value: string): number | null | undefined {
  const text = value.trim()
  if (!text) return null
  const year = /^\d{4}$/.test(text) ? Number(text) : NaN
  return year >= 1886 && year <= 2100 ? year : undefined
}

/**
 * For a car that is not on file. The submitted words only fill the fields in; the
 * owner corrects them and confirms before anything is saved.
 */
export function IntakeAddVehicleForm({
  shopId,
  workflowId,
  revision,
  commandId,
  customerId,
  customerUpdatedAt,
  submitted,
  suggestion,
  nested = false,
}: {
  shopId: string
  workflowId: string
  revision: number
  commandId: string
  customerId: string
  customerUpdatedAt: string
  submitted: string | null
  suggestion: ParsedVehicle
  /** Inside "Vehicle not listed?", which already draws the card and its title. */
  nested?: boolean
}) {
  const [fields, setFields] = useState({
    year: suggestion.year ? String(suggestion.year) : "",
    make: suggestion.make ?? "",
    model: suggestion.model ?? "",
    color: suggestion.color ?? "",
    plate: "",
  })
  const [confirmed, setConfirmed] = useState(false)
  const [message, setMessage] = useState("")
  const [failed, setFailed] = useState(false)
  const [busy, start] = useTransition()
  const router = useRouter()
  const year = readYear(fields.year)
  const ready = year !== undefined && fields.make.trim().length > 0 && confirmed
  const field = (key: keyof typeof fields) => ({
    value: fields[key],
    disabled: busy,
    maxLength: key === "year" ? 4 : 100,
    autoComplete: "off",
    className: "h-11",
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      setFields((current) => ({ ...current, [key]: event.target.value }))
      // A changed vehicle has not been confirmed yet.
      setConfirmed(false)
      setFailed(false)
      setMessage("")
    },
  })
  const id = (key: string) => `intake-add-vehicle-${key}-${workflowId}`

  return (
    <form
      className={cn("space-y-3", !nested && "rounded-md bg-card p-5 ring-1 ring-border sm:p-6")}
      onSubmit={(event) => {
        event.preventDefault()
        if (!ready || busy) return
        start(async () => {
          try {
            const result = await addIntakeVehicle({
              shopId,
              workflowId,
              revision,
              commandId,
              customerId,
              customerUpdatedAt,
              confirmed,
              vehicle: { ...fields, year },
            })
            setMessage(result.message)
            setFailed(!result.ok)
            if (result.ok) {
              toast.success(result.message)
              router.refresh()
            }
          } catch {
            setFailed(true)
            setMessage(V.result.uncertain)
          }
        })
      }}
    >
      {nested ? null : <h2 className="font-display text-xl text-foreground">{V.addTitle}</h2>}
      <p className="text-sm text-muted-foreground">{V.addBody}</p>
      {submitted ? <p className="break-words text-sm text-foreground">{V.submitted(submitted)}</p> : null}
      <div className="grid items-start gap-3 sm:grid-cols-2">
        <FormField id={id("make")} label={V.make} hint={V.makeHint}>
          <Input {...field("make")} required />
        </FormField>
        <FormField id={id("model")} label={V.model}>
          <Input {...field("model")} />
        </FormField>
        <FormField id={id("year")} label={V.year} error={year === undefined ? V.yearInvalid : undefined}>
          <Input {...field("year")} inputMode="numeric" />
        </FormField>
        <FormField id={id("color")} label={V.color}>
          <Input {...field("color")} />
        </FormField>
        <FormField id={id("plate")} label={V.plate}>
          <Input {...field("plate")} />
        </FormField>
      </div>
      <label className="flex min-h-11 items-start gap-2 text-sm text-foreground">
        <input
          type="checkbox"
          className="mt-1 size-4 shrink-0 accent-primary"
          checked={confirmed}
          disabled={busy}
          onChange={(event) => setConfirmed(event.target.checked)}
        />
        {V.confirm}
      </label>
      <Button type="submit" variant="outline" className="min-h-11" disabled={!ready || busy}>
        {busy ? V.saving : V.add}
      </Button>
      {message ? (
        <p role={failed ? "alert" : "status"} className="text-sm">
          {message}
        </p>
      ) : null}
    </form>
  )
}
