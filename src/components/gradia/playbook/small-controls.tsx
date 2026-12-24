"use client"

import * as React from "react"
import { Loader2 } from "lucide-react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

import { confirmMenu, setWeeklyNote, type Done } from "@/app/actions/playbook"
import { Button } from "@/components/ui/button"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.playbook

function useSave() {
  const router = useRouter()
  const [busy, setBusy] = React.useState(false)
  const save = async (run: () => Promise<Done>) => {
    if (busy) return false
    setBusy(true)
    const result = await run().catch(() => ({ ok: false as const, error: T.failed }))
    setBusy(false)
    if (!result.ok) toast.error(result.error)
    else toast.success(T.saved)
    router.refresh()
    return result.ok
  }
  return { busy, save }
}

export function ConfirmMenu({ ready, onSaved }: { ready: boolean; onSaved?: () => void }) {
  const { busy, save } = useSave()
  return (
    <Button type="button" className="min-h-11 gap-2" disabled={busy || !ready} onClick={() => void save(confirmMenu).then((ok) => ok && onSaved?.())}>
      {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}{T.looksRight}
    </Button>
  )
}

export function WeeklyToggle({ on, sending }: { on: boolean; sending: boolean }) {
  const { busy, save } = useSave()
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium text-foreground">
        <input type="checkbox" className="size-4 accent-primary" checked={on} disabled={busy} onChange={(e) => { const next = e.target.checked; void save(() => setWeeklyNote(next)) }} />
        {T.weekly.on}
      </label>
      {sending ? null : <p className="text-sm text-muted-foreground">{T.weekly.notYet}</p>}
    </>
  )
}
