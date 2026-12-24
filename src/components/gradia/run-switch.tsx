"use client"

import * as React from "react"
import { Loader2, Pause, Play } from "lucide-react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

import { setRunMode } from "@/app/actions/run-mode"
import { Button } from "@/components/ui/button"
import { STRINGS } from "@/lib/strings"

const T = STRINGS.runs

/** The one button. It says what pressing it does, and the page redraws from what was saved. */
export function RunSwitch({ running }: { running: boolean }) {
  const router = useRouter()
  const [pending, start] = React.useTransition()
  const press = () =>
    start(async () => {
      const result = await setRunMode(running ? "paused" : "run").catch(() => ({ ok: false as const, error: T.failed }))
      if (!result.ok) return void toast.error(result.error)
      toast.success(running ? T.pausedToast : T.startedToast)
      router.refresh()
    })
  const Icon = pending ? Loader2 : running ? Pause : Play
  return (
    <Button type="button" variant={running ? "outline" : "default"} className="min-h-11 gap-2" disabled={pending} onClick={press}>
      <Icon className={pending ? "size-4 animate-spin" : "size-4"} aria-hidden />
      {running ? T.pause : T.start}
    </Button>
  )
}
