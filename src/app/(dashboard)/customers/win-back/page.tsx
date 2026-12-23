import Link from "next/link"

import { packageHas } from "@/lib/packages"
import { UpgradeNote } from "@/components/gradia/upgrade-note"
import { SectionHeader } from "@/components/gradia/section-header"
import { WinBackPicker } from "@/components/gradia/win-back-picker"
import { PanelUnavailable } from "@/components/gradia/operating-panel"
import { buttonVariants } from "@/components/ui/button"
import { loadQuietCustomers, loadWinBackShop } from "@/lib/data/win-back"
import { requireShop } from "@/lib/shop"
import { resolveTimeZone } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"
import { createClient } from "@/lib/supabase/server"

export const dynamic = "force-dynamic"

const T = STRINGS.pages.winBack

/** Past customers who went quiet, and one message to invite them back. Reads only. */
export default async function WinBackPage() {
  const ctx = await requireShop()
  const db = await createClient()
  const shop = await loadWinBackShop(db, ctx.id)
  const people = shop && (await loadQuietCustomers(db, shop))
  const zone = resolveTimeZone(shop?.timezone).zone
  const when = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: zone })
  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      <SectionHeader
        level={1}
        eyebrow={T.eyebrow}
        title={T.title}
        subhead={T.subhead}
        action={<Link href="/customers?tab=customers" className={buttonVariants({ variant: "outline" })}>{T.back}</Link>}
      />
      {shop && !packageHas(shop, "campaigns") ? <UpgradeNote feature="campaigns" /> : null}
      {!people ? (
        <PanelUnavailable title={T.unreadTitle} body={T.unreadBody} />
      ) : (
        <WinBackPicker
          shopName={shop.name}
          people={people.map((p) => ({ id: p.id, name: p.name, lastVisit: when.format(new Date(p.lastVisit)), lastService: p.lastService, channel: p.route?.channel ?? null, why: p.why }))}
        />
      )}
    </div>
  )
}
