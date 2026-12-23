"use client"

import * as React from "react"
import { useRouter } from "next/navigation"
import { Check } from "lucide-react"
import { toast } from "sonner"

import { runTeamCommand } from "@/app/actions/team"
import { STRINGS } from "@/lib/strings"
import { cn } from "@/lib/utils"

const T = STRINGS.pages.team
export type AssignPerson = { id: string; name: string; assigned: boolean }

/** Who is on this job. One tap adds or removes a person; the database checks who may do it. */
export function AssignChips({ shopId, jobId, people }: { shopId: string; jobId: string; people: AssignPerson[] }) {
  const router = useRouter()
  const [on, setOn] = React.useState(() => new Set(people.filter((p) => p.assigned).map((p) => p.id)))
  const [busy, setBusy] = React.useState<string | null>(null)

  async function toggle(person: AssignPerson) {
    if (busy) return
    const remove = on.has(person.id)
    setBusy(person.id)
    const result = await runTeamCommand({ operation: "assign", shopId, memberId: person.id, customerId: null, appointmentId: jobId, remove })
      .catch(() => ({ ok: false as const, message: T.failed }))
    setBusy(null)
    if (!result.ok) return void toast.error(result.message)
    setOn((prev) => {
      const next = new Set(prev)
      if (remove) next.delete(person.id)
      else next.add(person.id)
      return next
    })
    router.refresh()
  }

  return (
    <div className="space-y-1.5" role="group" aria-label={T.assigned}>
      <p className="text-xs text-muted-foreground">{T.assigned}{on.size === 0 ? `: ${T.nobody}` : ""}</p>
      <div className="flex flex-wrap gap-2">
        {people.map((p) => {
          const active = on.has(p.id)
          return (
            <button
              key={p.id}
              type="button"
              aria-pressed={active}
              disabled={busy !== null}
              title={T.assignHint}
              onClick={() => void toggle(p)}
              className={cn(
                "inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-sm outline-none transition-colors duration-150 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60",
                active ? "border-border-strong bg-muted font-medium text-foreground" : "border-border-control text-muted-foreground hover:text-foreground"
              )}
            >
              {active ? <Check className="size-3.5" aria-hidden /> : null}
              {p.name}
            </button>
          )
        })}
      </div>
    </div>
  )
}
