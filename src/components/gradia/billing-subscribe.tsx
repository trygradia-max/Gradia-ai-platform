"use client"

import * as React from "react"
import { Loader2, Phone } from "lucide-react"
import { toast } from "sonner"

import { toggleVoiceAddon } from "@/app/actions/billing"
import { Button } from "@/components/ui/button"

/** Post-subscription voice add-on toggle (second item on the same
 *  subscription; webhook confirms before features unlock). */
export function VoiceAddonToggle({ active }: { active: boolean }) {
  const [loading, setLoading] = React.useState(false)

  async function handle() {
    if (loading || !active) return
    setLoading(true)
    const result = await toggleVoiceAddon(false)
    setLoading(false)
    if (!result.ok) {
      toast.error(result.error)
      return
    }
    toast.success(
      "Voice receptionist removed — it stops at the next call; your number stays reserved for 30 days."
    )
    window.location.reload()
  }

  return (
    <Button
      type="button"
      variant={active ? "outline" : "default"}
      onClick={handle}
      disabled={loading || !active}
      className="gap-2"
    >
      {loading ? (
        <Loader2 className="size-4 animate-spin" aria-hidden />
      ) : (
        <Phone className="size-4" aria-hidden />
      )}
      {active ? "Remove voice receptionist" : "Contact Gradia to add voice"}
    </Button>
  )
}
