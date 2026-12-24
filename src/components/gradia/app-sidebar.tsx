"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import {
  CalendarDays,
  Activity,
  Contact,
  CreditCard,
  Bot,
  Inbox,
  LayoutDashboard,
  MessagesSquare,
  Settings,
  ListChecks,
  Users,
  Sparkles,
} from "lucide-react"

import {
  Sidebar,
  SidebarContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarFooter,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar"
import { ShopSwitcher } from "@/components/gradia/shop-switcher"
import type { ShopContext } from "@/lib/shop"
import { STRINGS } from "@/lib/strings"
import { cn } from "@/lib/utils"

type NavItem = {
  href: string
  label: string
  icon: typeof LayoutDashboard
}

// The final IA — exactly these seven, in this order, plus the pinned controls.
// Calm rail (Agentic OS): words only. Icons appear when the rail is collapsed,
// where they carry the destination and the tooltip carries the name.
// Old routes (/agent, /chat,
// /leads, /recovery, /schedule) live on as redirects, never as nav items.
// The ⌘K / Whisper command bar stays the primary composer — a verb, not a
// place.
const nav: NavItem[] = [
  { href: "/dashboard", label: "Home", icon: LayoutDashboard },
  { href: "/approvals", label: "Approvals", icon: Inbox },
  { href: "/activity", label: "Activity", icon: Activity },
  { href: "/conversations", label: "Conversations", icon: MessagesSquare },
  { href: "/customers", label: "Customers", icon: Contact },
  { href: "/calendar", label: "Calendar", icon: CalendarDays },
  { href: "/agents", label: STRINGS.crew.nav, icon: Bot },
]

const pinnedNav: NavItem[] = [
  // Setup details are one link further in, from the Playbook.
  { href: "/playbook", label: STRINGS.playbook.title, icon: ListChecks },
  { href: "/team", label: "Team & assigned work", icon: Users },
  { href: "/billing", label: "Numbers & Billing", icon: CreditCard },
  { href: "/settings", label: "Settings", icon: Settings },
]

function isActivePath(pathname: string, href: string): boolean {
  return pathname === href || (href !== "/dashboard" && pathname.startsWith(`${href}/`))
}

export function AppSidebar({
  shops = [],
  activeShopId,
  approvalsCount = 0,
}: {
  shops?: ShopContext[]
  activeShopId?: string
  approvalsCount?: number
} = {}) {
  const pathname = usePathname()
  const activeShop = shops.find((shop) => shop.id === activeShopId)

  return (
    <Sidebar
      collapsible="icon"
      className="border-r border-sidebar-border transition-[width] duration-200 ease-out"
    >
      <SidebarHeader className="gap-3 px-4 pt-6 pb-4 group-data-[collapsible=icon]:px-2">
        <div className="px-3 group-data-[collapsible=icon]:hidden">
          <span className="block text-lg leading-6 font-semibold text-sidebar-foreground">
            Gradia
          </span>
          {activeShop ? (
            <span className="block truncate text-xs text-muted-foreground" title={activeShop.name}>
              {activeShop.name}
            </span>
          ) : null}
        </div>
        <span className="hidden size-8 items-center justify-center text-accent-text group-data-[collapsible=icon]:flex">
          <Sparkles className="size-4" aria-hidden />
        </span>
        {shops.length > 1 && activeShopId ? (
          <ShopSwitcher shops={shops} activeShopId={activeShopId} />
        ) : null}
      </SidebarHeader>

      <SidebarContent className="px-4 group-data-[collapsible=icon]:px-2">
        <nav aria-label="Shop">
          <SidebarMenu className="gap-1">
            {nav.map((item) => (
              <NavRow
                key={item.href}
                item={item}
                isActive={isActivePath(pathname, item.href)}
                badge={item.href === "/approvals" ? approvalsCount : 0}
              />
            ))}
          </SidebarMenu>
        </nav>
      </SidebarContent>

      {/* Pinned bottom (spec §8-A4): Playbook · Team · Numbers & Billing · Settings. */}
      <SidebarFooter className="px-4 pt-2 pb-6 group-data-[collapsible=icon]:px-2">
        <nav aria-label="Shop controls">
          <SidebarMenu className="gap-1">
            {pinnedNav
              // The Playbook belongs to an owned shop; a teammate without one has none to read.
              .filter((item) => item.href !== "/playbook" || Boolean(activeShopId))
              .map((item) => (
                <NavRow key={item.href} item={item} isActive={isActivePath(pathname, item.href)} />
              ))}
          </SidebarMenu>
        </nav>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}

function NavRow({
  item,
  isActive,
  badge = 0,
}: {
  item: NavItem
  isActive: boolean
  badge?: number
}) {
  const Icon = item.icon
  const { setOpenMobile } = useSidebar()
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={isActive}
        tooltip={item.label}
        className={cn(
          "h-11 rounded-sm px-3 text-base font-medium transition-colors duration-(--duration-fast) md:h-9",
          isActive
            ? "bg-(--accent-subtle)! text-accent-text!"
            : "text-muted-foreground hover:text-sidebar-accent-foreground"
        )}
        render={
          <Link
            href={item.href}
            aria-current={isActive ? "page" : undefined}
            // The shell outlives the navigation, so the phone sheet must close itself.
            onClick={() => setOpenMobile(false)}
          />
        }
      >
        <Icon className="hidden group-data-[collapsible=icon]:block" aria-hidden />
        <span className="group-data-[collapsible=icon]:sr-only">{item.label}</span>
        {badge > 0 ? (
          <span
            className="font-data ml-auto text-xs font-normal text-muted-foreground group-data-[collapsible=icon]:hidden"
            aria-label={`${badge} awaiting approval`}
          >
            {badge > 99 ? "99+" : badge}
          </span>
        ) : null}
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}
