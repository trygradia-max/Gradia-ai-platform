"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

import { fileIntakeLead } from "@/app/actions/intake-pipeline"
import { Button } from "@/components/ui/button"
import { STRINGS } from "@/lib/strings"

const P = STRINGS.pages.inquiry.pipeline
const NEW = "new"

export type IntakeLeadChoice = { id: string; title: string; hint: string }

/**
 * One owner decision: a new lead, or one this customer already has. With open
 * leads on file nothing is preselected, so a duplicate is never the default.
 */
export function IntakeFileLeadForm({
  shopId,
  workflowId,
  revision,
  commandId,
  customerId,
  choices,
  ownLeadId,
}: {
  shopId: string
  workflowId: string
  revision: number
  commandId: string
  customerId: string
  choices: IntakeLeadChoice[]
  /** The lead already approved for this same text: the only possible answer. */
  ownLeadId: string | null
}) {
  const mustChoose = ownLeadId === null && choices.length > 0
  const [selected, setSelected] = useState(ownLeadId ?? (mustChoose ? "" : NEW))
  const [message, setMessage] = useState("")
  const [failed, setFailed] = useState(false)
  const [busy, start] = useTransition()
  const router = useRouter()
  const options = [{ id: NEW, title: P.chooseNew, hint: P.chooseNewHint }, ...choices]

  return (
    <form
      className="space-y-3 border-t border-border pt-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!selected || busy) return
        start(async () => {
          try {
            const result = await fileIntakeLead({
              shopId,
              workflowId,
              revision,
              commandId,
              customerId,
              leadId: selected === NEW ? null : selected,
              openLeadIds: choices.map((choice) => choice.id),
            })
            setMessage(result.message)
            setFailed(!result.ok)
            if (result.ok) {
              toast.success(result.message)
              router.refresh()
            }
          } catch {
            setFailed(true)
            setMessage(P.result.uncertain)
          }
        })
      }}
    >
      {mustChoose ? (
        <fieldset className="space-y-1" disabled={busy}>
          <legend className="text-sm font-medium text-foreground">{P.choose}</legend>
          {options.map((option) => (
            <label key={option.id} className="flex min-h-11 items-start gap-2 py-1 text-sm text-foreground">
              <input
                type="radio"
                name={`intake-lead-${workflowId}`}
                className="mt-1 size-4 shrink-0 accent-primary"
                value={option.id}
                checked={selected === option.id}
                onChange={() => {
                  setSelected(option.id)
                  setFailed(false)
                  setMessage("")
                }}
              />
              <span className="min-w-0">
                <span className="block break-words">{option.title}</span>
                <span className="block text-xs text-muted-foreground">{option.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}
      <p className="text-sm text-muted-foreground">{P.scope}</p>
      <Button type="submit" className="min-h-11" disabled={!selected || busy}>
        {busy ? P.saving : selected && selected !== NEW ? P.connect : P.add}
      </Button>
      {message ? (
        <p role={failed ? "alert" : "status"} className="text-sm">
          {message}
        </p>
      ) : null}
    </form>
  )
}
