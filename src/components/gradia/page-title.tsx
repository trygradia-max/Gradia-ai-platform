"use client"

import { usePathname } from "next/navigation"

/** Topbar page title (spec §3): the current destination's name, derived
 *  client-side so the server layout stays static across navigations. */
const TITLES: [prefix: string, title: string][] = [
  ["/dashboard", "Home"],
  ["/approvals", "Approvals"],
  ["/activity", "Activity"],
  ["/calls/copilot", "Call review"],
  ["/calls", "Call record"],
  ["/conversations", "Conversations"],
  ["/customers/recovery", "Customers · Import"],
  ["/customers", "Customers"],
  ["/receptionist/build", "Receptionist · Build"],
  ["/receptionist", "Receptionist"],
  ["/agents/build", "Gradia Agents · Build"],
  ["/agents", "Gradia Agents"],
  ["/calendar", "Calendar"],
  ["/settings", "Settings"],
  ["/setup", "Setup"],
  ["/starting-point", "Starting point"],
]

export function PageTitle() {
  const pathname = usePathname()
  const match = TITLES.find(([prefix]) => pathname.startsWith(prefix))
  return (
    <span className="block truncate text-sm font-medium text-foreground">
      {match ? match[1] : "Gradia"}
    </span>
  )
}
