import type { ReactNode } from "react"
import Link from "next/link"

import { buttonVariants } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/**
 * The Operating screens' shared pieces (Figma: Metric card, Work item, Setup row,
 * Detail row, Button). Server-safe and presentational: hairline cards on the
 * canvas, 16px padding, 12/14/16/24 type, semantic tokens only.
 */

/** Figma's 34px control, at a 44px touch target below the md breakpoint. */
export function panelButton(variant: "default" | "outline" = "outline", className?: string) {
  return cn(buttonVariants({ variant }), "min-h-11 px-3 text-xs md:min-h-[34px]", className)
}

export function PageHeading({ title, summary, actions }: { title: string; summary: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
      <div className="min-w-0 space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">{title}</h1>
        <p className="text-base text-muted-foreground">{summary}</p>
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  )
}

export function Panel({
  id,
  title,
  subtitle,
  children,
  className,
}: {
  id: string
  title: string
  subtitle?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section
      aria-labelledby={`${id}-title`}
      className={cn("overflow-hidden rounded-md border border-border bg-card", className)}
    >
      <div className="space-y-0.5 p-4">
        <h2 id={`${id}-title`} className="text-lg font-semibold text-foreground">
          {title}
        </h2>
        {subtitle ? <p className="text-xs text-muted-foreground">{subtitle}</p> : null}
      </div>
      {children}
    </section>
  )
}

export function PanelBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex flex-col items-start gap-2 px-4 pb-4", className)}>{children}</div>
}

export function DetailRows({ rows }: { rows: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="w-full">
      {rows.map((row) => (
        <div key={row.label} className="flex gap-3 py-2 text-xs">
          <dt className="w-24 shrink-0 text-muted-foreground">{row.label}</dt>
          <dd className="min-w-0 flex-1 break-words text-foreground">{row.value}</dd>
        </div>
      ))}
    </dl>
  )
}

export function PanelNote({ children }: { children: ReactNode }) {
  return <p className="text-xs text-muted-foreground">{children}</p>
}

/** A read that failed. Announced, and never drawn as an empty or zero panel. */
export function PanelUnavailable({ title, body, action }: { title: string; body: string; action?: { label: string; href: string } }) {
  return (
    <div role="alert" className="space-y-2 border-t border-border bg-status-warning-bg px-4 py-3 text-status-warning-fg">
      <p className="text-base font-medium">{title}</p>
      <p className="text-xs">{body}</p>
      {action ? (
        <Link href={action.href} className={panelButton()}>
          {action.label}
        </Link>
      ) : null}
    </div>
  )
}

export function MetricCard({ label, value, detail, href }: { label: string; value: string; detail: string; href?: string }) {
  const card = "block min-w-0 space-y-1 rounded-md border border-border bg-card p-4"
  const body = (
    <>
      <span className="block text-xs font-medium text-muted-foreground">{label}</span>
      <span className="font-data block text-xl font-medium break-words text-foreground">{value}</span>
      <span className="block text-xs text-muted-foreground">{detail}</span>
    </>
  )
  return href ? (
    <Link
      href={href}
      className={cn(card, "outline-none transition-colors duration-(--duration-fast) hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50")}
    >
      {body}
    </Link>
  ) : (
    <div className={card}>{body}</div>
  )
}

/** One decision waiting on the owner: copy, why it matters, what is proposed, status, one action. */
export function WorkRow({
  title,
  detail,
  facts,
  badge,
  children,
}: {
  title: string
  detail: ReactNode
  /** Short labelled lines under the detail ("Why", "Gradia proposes"). */
  facts?: { label: string; text: string }[]
  badge: ReactNode
  children: ReactNode
}) {
  return (
    <li className="flex flex-col gap-3 border-t border-border px-4 py-3 sm:flex-row sm:items-center sm:gap-4">
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="text-base font-medium break-words text-foreground">{title}</p>
        <p className="text-xs break-words text-muted-foreground">{detail}</p>
        {facts?.length ? (
          <dl className="space-y-0.5 pt-1 text-xs">
            {facts.map((fact) => (
              <div key={fact.label}>
                <dt className="inline font-medium text-foreground">{fact.label}: </dt>
                <dd className="inline break-words text-muted-foreground">{fact.text}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 sm:gap-4">
        {badge}
        {children}
      </div>
    </li>
  )
}
