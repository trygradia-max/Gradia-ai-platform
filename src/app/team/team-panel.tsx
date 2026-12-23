"use client"

import * as React from "react"
import { useActionState, useState } from "react"
import { useRouter } from "next/navigation"
import { Copy, Phone } from "lucide-react"
import { toast } from "sonner"

import { runTeamCommand, type TeamResult } from "@/app/actions/team"
import { AssignChips } from "@/components/gradia/assign-chips"
import { StatusPill, type StatusPillTone } from "@/components/ui/status-pill"
import { formatDateTime, formatShortDate } from "@/lib/shop-day"
import { STRINGS } from "@/lib/strings"
import { groupTeamJobs } from "@/lib/team-jobs"
import {
  CAPABILITY_LABELS,
  ROLE_PRESETS,
  TEAM_CAPABILITIES,
  nextJobStatuses,
  presetFor,
  type RolePresetKey,
  type TeamCapability,
  type TeamMember,
  type TeamWorkspace,
} from "@/lib/team-permissions"
import { cn } from "@/lib/utils"

const T = STRINGS.pages.team

export type TeamJob = {
  id: string
  customer_id: string | null
  customer: { name: string | null; phone: string | null } | null
  service_name: string | null
  scheduled_at: string
  status: string
  vehicle: string | null
}
export type TeamData = {
  /** People the package allows. Null when it could not be read, or for anyone but the owner. */
  seats: number | null
  zone: string
  members: TeamMember[]
  customers: { id: string; name: string | null }[]
  jobs: TeamJob[]
  assignments: { id: string; member_id: string; customer_id: string | null; appointment_id: string | null }[]
  invitations: { id: string; email: string; role: string; status: string; expires_at: string }[]
  audit: { id: string; actor_id: string; event: string; created_at: string }[]
  notes: { id: string; customer_id: string; content: string; created_at: string }[]
}
const field = "block min-h-11 w-full rounded-sm border border-border-control bg-background px-3 py-2 text-sm"
const box = "space-y-4 rounded-md bg-card p-5 ring-1 ring-border"
const summary = "min-h-11 cursor-pointer content-center text-sm font-medium text-foreground"
const value = (data: FormData, name: string) => String(data.get(name) ?? "")

function ActionForm({
  build,
  children,
  label,
  quiet = false,
  onResult,
}: {
  build: (data: FormData) => unknown
  children?: React.ReactNode
  label: string
  /** Secondary look, for anything that isn't the one main action nearby. */
  quiet?: boolean
  onResult?: (result: TeamResult) => void
}) {
  const router = useRouter()
  const [state, action, pending] = useActionState(
    async (_previous: TeamResult, data: FormData): Promise<TeamResult> => {
      try {
        const result = await runTeamCommand(build(data))
        if (result.ok) router.refresh()
        onResult?.(result)
        return result
      } catch {
        return { ok: false, message: T.failed }
      }
    },
    { ok: true, message: "" }
  )
  return (
    <form action={action} className="space-y-3">
      <fieldset disabled={pending} className="space-y-3">
        {children}
        <button
          className={cn(
            "inline-flex min-h-11 items-center rounded-sm px-4 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50",
            quiet ? "border border-border-control text-foreground hover:bg-muted" : "bg-primary text-primary-foreground"
          )}
          type="submit"
        >
          {pending ? "…" : label}
        </button>
      </fieldset>
      {state.message && !onResult ? (
        <p role={state.ok ? "status" : "alert"} className={state.ok ? "text-sm text-muted-foreground" : "text-sm text-status-danger-fg"}>
          {state.message}
        </p>
      ) : null}
    </form>
  )
}

// ---------- Jobs ----------

const JOB_TONE: Record<string, StatusPillTone> = {
  checked_in: "accent", in_progress: "accent", on_hold: "warn", completed: "good", paid: "good", closed: "muted",
}

function JobCard({ job, workspace, data }: { job: TeamJob; workspace: TeamWorkspace; data: TeamData }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const can = (cap: TeamCapability) => workspace.role === "owner" || workspace.capabilities.includes(cap)
  const steps = workspace.role === "staff" || can("jobs.progress") ? (nextJobStatuses[job.status] ?? []) : []
  // The same people the database accepts: an owner assigns anyone, a manager assigns technicians.
  const people = data.members
    .filter((m) => m.active && (workspace.role === "owner" || m.role === "staff"))
    .map((m) => ({ id: m.id, name: m.display_name, assigned: data.assignments.some((a) => a.member_id === m.id && a.appointment_id === job.id) }))
  const phone = job.customer?.phone

  async function move(status: string) {
    setBusy(true)
    const result = await runTeamCommand({ operation: "progress", shopId: workspace.id, appointmentId: job.id, expected: job.status, status })
      .catch(() => ({ ok: false, message: T.failed }))
    setBusy(false)
    if (!result.ok) return void toast.error(result.message)
    toast.success(T.status[status] ?? T.saved)
    router.refresh()
  }

  return (
    <article className="space-y-3 rounded-md border border-border bg-background p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-data text-xs text-muted-foreground">
            <time dateTime={job.scheduled_at}>{formatDateTime(job.scheduled_at, data.zone)}</time>
          </p>
          <h3 className="text-base font-medium text-foreground">
            {[job.customer?.name ?? T.noCustomer, job.vehicle].filter(Boolean).join(" · ")}
          </h3>
          <p className="text-sm text-muted-foreground">{job.service_name ?? T.noService}</p>
        </div>
        <StatusPill tone={JOB_TONE[job.status] ?? "muted"}>{T.status[job.status] ?? job.status}</StatusPill>
      </div>
      {steps.length > 0 || phone ? (
        <div className="flex flex-wrap gap-2">
          {steps.map((status) => (
            <button
              key={status}
              type="button"
              disabled={busy}
              onClick={() => void move(status)}
              className={cn(
                "inline-flex min-h-11 items-center rounded-sm px-4 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50",
                status === "on_hold" ? "border border-border-control text-foreground hover:bg-muted" : "bg-primary text-primary-foreground"
              )}
            >
              {T.step[status]}
            </button>
          ))}
          {phone ? (
            <a href={`tel:${phone}`} className="inline-flex min-h-11 items-center gap-1.5 rounded-sm border border-border-control px-4 text-sm text-foreground hover:bg-muted">
              <Phone className="size-3.5" aria-hidden />
              {T.call}
            </a>
          ) : null}
        </div>
      ) : null}
      {can("assignments.manage") && people.length > 0 ? (
        // Server state wins after a refresh: a new set of people remounts the chips.
        <AssignChips key={people.map((p) => `${p.id}${p.assigned}`).join()} shopId={workspace.id} jobId={job.id} people={people} />
      ) : null}
    </article>
  )
}

function Jobs({ workspace, data }: { workspace: TeamWorkspace; data: TeamData }) {
  const groups = groupTeamJobs(data.jobs, data.zone)
  const list = (jobs: TeamJob[]) => <div className="space-y-3">{jobs.map((j) => <JobCard key={j.id} job={j} workspace={workspace} data={data} />)}</div>
  return (
    <section className={box} aria-labelledby="team-today">
      <h2 id="team-today" className="text-base font-semibold text-foreground">{T.today}</h2>
      {groups.today.length > 0 ? list(groups.today) : <p className="text-sm text-muted-foreground">{T.noneToday[workspace.role]}</p>}
      {groups.earlier.length > 0 ? (
        <details open className="space-y-3 border-t border-border pt-3">
          <summary className={summary}>{T.earlier} ({groups.earlier.length})</summary>
          {list(groups.earlier)}
        </details>
      ) : null}
      {groups.upcoming.length > 0 ? (
        <details open={groups.today.length === 0} className="space-y-3 border-t border-border pt-3">
          <summary className={summary}>{T.upcoming} ({groups.upcoming.length})</summary>
          {list(groups.upcoming)}
        </details>
      ) : null}
    </section>
  )
}

// ---------- People ----------

type Choice = RolePresetKey | "custom"

function AccessFields({ member }: { member?: TeamMember }) {
  const [choice, setChoice] = useState<Choice>(member ? (presetFor(member) ?? "custom") : "technician")
  const options: Choice[] = [...ROLE_PRESETS.map((p) => p.key), "custom"]
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-sm font-medium text-foreground">{T.access}</legend>
      {options.map((key) => (
        <label
          key={key}
          className={cn(
            "flex min-h-11 cursor-pointer items-start gap-3 rounded-sm border px-3 py-2.5 text-sm",
            choice === key ? "border-foreground/50 bg-muted" : "border-border-control"
          )}
        >
          <input type="radio" name="preset" value={key} checked={choice === key} onChange={() => setChoice(key)} className="mt-0.5 size-4 accent-primary" />
          <span>
            <span className="block font-medium text-foreground">{T.preset[key]}</span>
            <span className="block text-muted-foreground">{T.presetHelp[key]}</span>
          </span>
        </label>
      ))}
      {choice === "custom" ? (
        <div className="space-y-2 rounded-sm border border-border p-3">
          {TEAM_CAPABILITIES.map((cap) => (
            <label key={cap} className="flex gap-2 text-sm text-foreground">
              <input type="checkbox" name="capabilities" value={cap} defaultChecked={member?.capabilities.includes(cap)} className="size-4 accent-primary" />
              {CAPABILITY_LABELS[cap]}
            </label>
          ))}
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">{T.ownerOnly}</p>
    </fieldset>
  )
}

/** A preset sends exactly its own grants. Approving anything needs the customer view, so custom adds it. */
export function accessFrom(form: FormData): { role: "manager" | "staff"; capabilities: TeamCapability[] } {
  const preset = ROLE_PRESETS.find((p) => p.key === value(form, "preset"))
  if (preset) return { role: preset.role, capabilities: [...preset.capabilities] }
  const picked = TEAM_CAPABILITIES.filter((c) => form.getAll("capabilities").includes(c))
  const needsRead = picked.some((c) => c.startsWith("approvals.") || c === "delivery.reconcile" || c === "leads.qualify")
  return { role: "manager", capabilities: needsRead && !picked.includes("crm.read") ? ["crm.read", ...picked] : picked }
}

function InviteLink({ name, email, token, emailed }: { name: string; email: string; token: string; emailed: boolean }) {
  // The part after # never reaches a server, so the code stays out of every log.
  const [link] = useState(() => `${window.location.origin}/join#${token}`)
  async function copy() {
    try {
      await navigator.clipboard.writeText(link)
      toast.success(T.copied)
    } catch {
      toast.error(T.copyFailed)
    }
  }
  return (
    <div role="status" className="space-y-3 rounded-sm border border-border p-3">
      <p className="text-sm font-medium text-foreground">{T.ready(name)}</p>
      <p className="text-sm text-muted-foreground">{emailed ? T.emailed(email) : T.copyHelp}</p>
      <input readOnly aria-label={T.copy} className={cn(field, "font-data text-xs")} value={link} onFocus={(e) => e.currentTarget.select()} autoComplete="off" />
      <button type="button" onClick={() => void copy()} className="inline-flex min-h-11 items-center gap-2 rounded-sm bg-primary px-4 text-sm text-primary-foreground">
        <Copy className="size-4" aria-hidden />
        {T.copy}
      </button>
    </div>
  )
}

function Invite({ workspace }: { workspace: TeamWorkspace }) {
  const [draft, setDraft] = useState({ name: "", email: "" })
  const [made, setMade] = useState<{ name: string; email: string; token: string; emailed: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const sent = React.useRef(draft)
  return (
    <details id="invite" className="space-y-4 border-t border-border pt-3">
      <summary className={summary}>{T.invite}</summary>
      {made ? <InviteLink key={made.token} {...made} /> : null}
      <ActionForm
        label={T.send}
        build={(f) => {
          sent.current = { name: value(f, "name").trim(), email: value(f, "email").trim() }
          return { operation: "invite", shopId: workspace.id, ...sent.current, ...accessFrom(f) }
        }}
        onResult={(result) => {
          setError(result.ok ? null : result.message)
          if (!result.ok || !result.token) return
          setMade({ ...sent.current, token: result.token, emailed: result.emailed === true })
          setDraft({ name: "", email: "" })
        }}
      >
        <label className="block space-y-1 text-sm">
          {T.name}
          <input name="name" required maxLength={100} className={field} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </label>
        <label className="block space-y-1 text-sm">
          {T.email}
          <input name="email" type="email" required maxLength={254} className={field} value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} />
          <span className="block text-xs text-muted-foreground">{T.emailHelp}</span>
        </label>
        <AccessFields />
      </ActionForm>
      {error ? <p role="alert" className="text-sm text-status-danger-fg">{error}</p> : null}
    </details>
  )
}

function People({ workspace, data }: { workspace: TeamWorkspace; data: TeamData }) {
  const waiting = data.invitations.filter((i) => i.status === "pending")
  const tag = (m: TeamMember) => (m.role === "owner" ? T.ownerTag : T.preset[presetFor(m) ?? "custom"])
  return (
    <section className={box} aria-labelledby="team-people">
      <h2 id="team-people" className="text-base font-semibold text-foreground">{T.people}</h2>
      {data.seats !== null ? <p className="text-sm text-muted-foreground">{STRINGS.packages.seatsUsed(data.members.filter((m) => m.active).length, data.seats)}</p> : null}
      {data.members.length <= 1 ? <p className="text-sm text-muted-foreground">{T.solo}</p> : null}
      <ul className="divide-y divide-border">
        {data.members.map((m) => (
          <li key={m.id} className="space-y-3 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium text-foreground">{m.display_name}</p>
              <StatusPill tone="muted">{m.active ? tag(m) : `${tag(m)} · ${T.offTag}`}</StatusPill>
            </div>
            {m.role !== "owner" ? (
              <details className="space-y-3">
                <summary className="min-h-11 cursor-pointer content-center text-sm text-accent-text">{T.change}</summary>
                <ActionForm
                  key={`${m.role}${m.active}${m.capabilities.join()}`}
                  label={T.save}
                  build={(f) => ({ operation: "member", shopId: workspace.id, memberId: m.id, ...accessFrom(f), active: f.get("active") === "on" })}
                >
                  <AccessFields member={m} />
                  <label className="flex gap-2 text-sm text-foreground">
                    <input name="active" type="checkbox" defaultChecked={m.active} className="size-4 accent-primary" />
                    <span>
                      {T.active}
                      <span className="block text-xs text-muted-foreground">{T.activeHelp}</span>
                    </span>
                  </label>
                </ActionForm>
              </details>
            ) : null}
          </li>
        ))}
      </ul>
      <Invite workspace={workspace} />
      {waiting.length > 0 ? (
        <div className="space-y-3 border-t border-border pt-3">
          <h3 className="text-sm font-medium text-foreground">{T.waiting}</h3>
          {waiting.map((i) => (
            <div key={i.id} className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-foreground">
                {i.email}
                <span className="block text-xs text-muted-foreground">{T.expires(formatShortDate(i.expires_at, data.zone))}</span>
              </p>
              <ActionForm quiet label={T.cancelInvite} build={() => ({ operation: "cancel", shopId: workspace.id, invitationId: i.id })} />
            </div>
          ))}
        </div>
      ) : null}
    </section>
  )
}

// ---------- Customers ----------

function Customers({ workspace, data }: { workspace: TeamWorkspace; data: TeamData }) {
  const owner = workspace.role === "owner"
  const can = (cap: TeamCapability) => owner || workspace.capabilities.includes(cap)
  const name = (id: string | null) => data.customers.find((c) => c.id === id)?.name ?? T.noCustomer
  const people = data.members.filter((m) => m.active && (owner || m.role === "staff"))
  const assigned = data.assignments.filter((a) => a.customer_id)
  return (
    <section className={box}>
      <details className="space-y-3">
        <summary className={summary}>{T.customers} ({data.customers.length})</summary>
        <p className="text-xs text-muted-foreground">{T.customersHelp}</p>
        {data.customers.length === 0 ? <p className="text-sm text-muted-foreground">{T.noCustomers}</p> : null}
        {can("assignments.manage") && people.length > 0 && data.customers.length > 0 ? (
          <details className="space-y-3 border-t border-border pt-3">
            <summary className={summary}>{T.assignCustomer}</summary>
            <ActionForm
              label={T.assign}
              build={(f) => ({ operation: "assign", shopId: workspace.id, memberId: value(f, "member"), customerId: value(f, "customer"), appointmentId: null, remove: false })}
            >
              {([["member", T.person, people.map((m) => [m.id, m.display_name])], ["customer", T.customer, data.customers.map((c) => [c.id, c.name ?? T.noCustomer])]] as const).map(([key, label, options]) => (
                <label key={key} className="block space-y-1 text-sm">
                  {label}
                  <select required name={key} className={field} defaultValue="">
                    <option value="" disabled>{T.pickOne}</option>
                    {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
                  </select>
                </label>
              ))}
            </ActionForm>
            {assigned.map((a) => (
              <div key={a.id} className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-foreground">{data.members.find((m) => m.id === a.member_id)?.display_name ?? T.former} · {name(a.customer_id)}</p>
                {owner || data.members.find((m) => m.id === a.member_id)?.role === "staff" ? (
                  <ActionForm quiet label={T.remove} build={() => ({ operation: "assign", shopId: workspace.id, memberId: a.member_id, customerId: a.customer_id, appointmentId: null, remove: true })} />
                ) : null}
              </div>
            ))}
          </details>
        ) : null}
        {data.customers.map((c) => (
          <details className="border-t border-border pt-2" key={c.id}>
            <summary className={summary}>{c.name ?? T.noCustomer}</summary>
            <div className="space-y-3 py-2">
              {data.notes.filter((n) => n.customer_id === c.id).map((n) => (
                <p key={n.id} className="whitespace-pre-wrap text-sm text-muted-foreground">{n.content}</p>
              ))}
              {workspace.role === "staff" || can("notes.write") ? (
                <ActionForm quiet label={T.addNote} build={(f) => ({ operation: "note", shopId: workspace.id, customerId: c.id, content: value(f, "content") })}>
                  <label className="block space-y-1 text-sm">
                    {T.note}
                    <textarea name="content" required maxLength={4000} className={field} />
                  </label>
                </ActionForm>
              ) : null}
            </div>
          </details>
        ))}
      </details>
    </section>
  )
}

export function TeamPanel({ workspace, data }: { workspace: TeamWorkspace; data: TeamData }) {
  const owner = workspace.role === "owner"
  return (
    <div className="space-y-6">
      <Jobs workspace={workspace} data={data} />
      {owner ? <People workspace={workspace} data={data} /> : null}
      <Customers workspace={workspace} data={data} />
      {owner ? (
        <section className={box}>
          <details className="space-y-2">
            <summary className={summary}>{T.history}</summary>
            {data.audit.length === 0 ? <p className="text-sm text-muted-foreground">{T.noHistory}</p> : null}
            {data.audit.map((a) => (
              <p key={a.id} className="text-sm text-muted-foreground">
                {data.members.find((m) => m.user_id === a.actor_id)?.display_name ?? T.former} · {a.event.replaceAll("_", " ")} ·{" "}
                <time dateTime={a.created_at}>{formatDateTime(a.created_at, data.zone)}</time>
              </p>
            ))}
          </details>
        </section>
      ) : null}
    </div>
  )
}

/** The invite link does this on its own. The code box stays for anyone who was given only a code. */
export function AcceptInvitation() {
  return (
    <details className={box}>
      <summary className={summary}>{T.code}</summary>
      <ActionForm quiet label={T.join} build={(f) => ({ operation: "accept", token: value(f, "token").trim() })}>
        <label className="block space-y-1 text-sm">
          {T.codeLabel}
          <input name="token" required pattern="[a-f0-9]{64}" autoComplete="off" className={field} />
        </label>
      </ActionForm>
    </details>
  )
}
