import Link from "next/link"
import { ArrowUpRight, ContactRound, FileSpreadsheet, House, CarFront } from "lucide-react"
import { SHOP_SOFTWARE, SHOP_SOURCES } from "@/lib/shop-software"

const icons = { jobber: ContactRound, housecall: House, urable: CarFront }

export function ShopSoftwarePanel({ urableEnabled, canImport }: { urableEnabled: boolean; canImport: boolean }) {
  if (!canImport) {
    return (
      <section id="imports" className="space-y-2 rounded-xl bg-card px-5 py-4 ring-1 ring-border">
        <h2 className="text-base font-semibold">Start with new inquiries</h2>
        <p className="text-sm text-muted-foreground">You can add customers individually. Importing a list from Jobber, Housecall Pro or Urable requires an active plan.</p>
        <Link href="/billing" className="inline-flex min-h-11 items-center text-sm text-accent-text underline">See your plan</Link>
      </section>
    )
  }
  return (
    <section id="imports" aria-labelledby="shop-software-heading" className="scroll-mt-24 overflow-hidden rounded-xl bg-card ring-1 ring-border">
      <div className="px-5 py-4">
        <h2 id="shop-software-heading" className="text-base font-semibold">Bring your customers into Gradia</h2>
        <p className="mt-1 text-sm text-muted-foreground">Choose the software you use today. Review matches before adding anyone. These are one-time imports.</p>
      </div>
      <ul className="divide-y divide-border border-t border-border">
        {SHOP_SOURCES.map((id) => {
          const Icon = icons[id]
          const provider = SHOP_SOFTWARE[id]
          const keyAvailable = id === "urable" && urableEnabled
          return (
            <li key={id}>
              <Link href={`/customers/recovery?from=${id}`} className="group flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-4 transition-colors hover:bg-raised focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted"><Icon className="size-4" aria-hidden /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{provider.label}</span>
                  <span className="block text-xs leading-5 text-muted-foreground">{keyAvailable ? "Preview recent contacts with read-only access or use a CSV." : provider.short}</span>
                </span>
                <span className="flex w-full items-center gap-1 pl-12 text-xs font-medium text-accent-text sm:w-auto sm:pl-0">
                  {keyAvailable ? "Preview customers" : "Import CSV"}<ArrowUpRight className="size-3.5" aria-hidden />
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
      <Link className="flex min-h-11 items-center gap-2 border-t border-border px-5 py-3 text-sm text-accent-text hover:underline" href="/customers/recovery?from=spreadsheet">
        <FileSpreadsheet className="size-4" aria-hidden /> Use another spreadsheet
      </Link>
    </section>
  )
}
